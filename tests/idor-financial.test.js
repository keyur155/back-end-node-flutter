import assert from 'node:assert/strict';
import test from 'node:test';
import HomeController from '../reward_app/controllers/home.controller.js';
import { createCoinController } from '../reward_app/controllers/coin.controller.js';
import { createOrderController } from '../reward_app/controllers/order.controller.js';
import { createVoucherController } from '../reward_app/controllers/voucher.controller.js';
import { generateNextOrderId } from '../reward_app/utils/orderCounter.js';
import {
  buildUserScopedRequest,
  resolveAuthorizedUserId,
} from '../reward_app/utils/authUser.js';

const USER_A = '507f1f77bcf86cd799439011';
const USER_B = '507f1f77bcf86cd799439022';

const createMockRes = () => ({
  statusCode: 200,
  body: undefined,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

const passthroughTx = async (fn) => fn({ id: 'tx-session' });

// --- IDOR tests --------------------------------------------------------------

test('resolveAuthorizedUserId enforces JWT identity and blocks cross-user query params', () => {
  assert.deepEqual(resolveAuthorizedUserId({ user: {}, query: {} }).status, 401);
  assert.deepEqual(
    resolveAuthorizedUserId({ user: { userId: USER_A }, query: { userid: USER_B } }).status,
    403
  );
  assert.deepEqual(
    resolveAuthorizedUserId({ user: { userId: USER_A }, query: { userid: { $ne: null } } }).status,
    403
  );
  assert.deepEqual(resolveAuthorizedUserId({ user: { userId: USER_A }, query: {} }), {
    ok: true,
    userId: USER_A,
  });
  assert.deepEqual(resolveAuthorizedUserId({ user: { userId: USER_A }, query: { userid: USER_A } }), {
    ok: true,
    userId: USER_A,
  });
  assert.equal(buildUserScopedRequest({ path: '/esg', query: {} }, USER_A).query.userid, USER_A);
});

test('all 4 user controllers reject cross-user IDOR requests with 403', async () => {
  const crossUserReq = {
    path: '/test',
    user: { userId: USER_A },
    query: { userid: USER_B },
    body: {},
  };

  const coinCtrl = createCoinController();
  const orderCtrl = createOrderController();
  const voucherCtrl = createVoucherController();

  for (const [label, handler] of [
    ['home.getEsgData', HomeController.getEsgData],
    ['home.getCoins', HomeController.getCoins],
    ['coin.getDebitHistory', coinCtrl.getDebitHistory],
    ['coin.getCreditHistory', coinCtrl.getCreditHistory],
    ['coin.getPaymentRecord', coinCtrl.getPaymentRecord],
    ['coin.redeemQr', coinCtrl.redeemQr],
    ['order.getOrders', orderCtrl.getOrders],
    ['order.orderGenerated', orderCtrl.orderGenerated],
    ['voucher.getVouchers', voucherCtrl.getVouchers],
    ['voucher.checkOutVoucher', voucherCtrl.checkOutVoucher],
  ]) {
    const res = createMockRes();
    await handler(crossUserReq, res);
    assert.equal(res.statusCode, 403, `Expected 403 IDOR block on ${label}`);
  }
});

// --- Server-side pricing & transaction tests ---------------------------------

test('orderGenerated ignores tampered client price and charges DB price * quantity', async () => {
  let capturedDebitFilter = null;
  let capturedDebitUpdate = null;
  let savedOrder = null;
  let savedPurchase = null;

  const controller = createOrderController({
    runInTransaction: passthroughTx,
    Product: {
      findOne: async () => ({
        _id: '507f1f77bcf86cd799439055',
        productId: 'PROD-00001',
        name: 'Eco Bottle',
        price: 100,
        imageUrl: 'https://cdn.example.com/bottle.png',
      }),
    },
    User: {
      findOneAndUpdate: async (filter, update) => {
        capturedDebitFilter = filter;
        capturedDebitUpdate = update;
        return { _id: USER_A, echoCoins: 200 };
      },
      findById: () => ({ session: async () => ({ _id: USER_A }) }),
    },
    OrderCounter: {
      findOneAndUpdate: async () => ({ count: 1 }),
    },
    OrderGenerated: class MockOrder {
      constructor(doc) {
        Object.assign(this, doc);
      }
      async save() {
        savedOrder = this;
        return this;
      }
    },
    UserPurchase: class MockPurchase {
      constructor(doc) {
        Object.assign(this, doc);
      }
      async save() {
        savedPurchase = this;
        return this;
      }
    },
  });

  // Negative quantity rejected
  const negQtyRes = createMockRes();
  await controller.orderGenerated(
    {
      user: { userId: USER_A },
      query: {},
      body: {
        product_id: 'PROD-00001',
        PhoneNumber: '9123456789',
        purchase_order_name: 'Buyer',
        address: 'Addr',
        product_price: -500,
        quantity: -2,
      },
    },
    negQtyRes
  );
  assert.equal(negQtyRes.statusCode, 400);

  // Tampered client price (-500 or 1) ignored; 3 * 100 = 300 charged
  const res = createMockRes();
  await controller.orderGenerated(
    {
      user: { userId: USER_A },
      query: {},
      body: {
        product_id: 'PROD-00001',
        PhoneNumber: '9123456789',
        purchase_order_name: 'Buyer',
        address: 'Addr',
        product_price: -500,
        productName: 'Fake Name',
        quantity: 3,
      },
    },
    res
  );
  assert.equal(res.statusCode, 201);
  assert.deepEqual(capturedDebitFilter, { _id: USER_A, echoCoins: { $gte: 300 } });
  assert.deepEqual(capturedDebitUpdate, { $inc: { echoCoins: -300 } });
  assert.equal(savedOrder.product_price, 300);
  assert.equal(savedOrder.productName, 'Eco Bottle');
  assert.equal(savedPurchase.ecoCoins, '300');
});

test('checkOutVoucher ignores tampered price and uses atomic debit + atomic OrderCounter', async () => {
  let debitCalls = 0;
  let counterCalls = 0;
  let savedVoucher = null;

  const controller = createVoucherController({
    runInTransaction: passthroughTx,
    Catalog: {
      findOne: async () => ({
        _id: '507f1f77bcf86cd799439066',
        productId: 'VCH-00001',
        name: 'BrandX',
        category: 'Food',
        price: 75,
        imageUrl: 'https://cdn.example.com/v.png',
      }),
    },
    User: {
      findOneAndUpdate: async (filter, update) => {
        debitCalls += 1;
        assert.deepEqual(filter, { _id: USER_A, echoCoins: { $gte: 75 } });
        assert.deepEqual(update, { $inc: { echoCoins: -75 } });
        if (debitCalls > 1) return null; // simulates concurrent double-spend failure
        return { _id: USER_A, echoCoins: 25 };
      },
      findOne: () => ({ session: async () => ({ _id: USER_A }) }),
    },
    OrderCounter: {
      findOneAndUpdate: async () => {
        counterCalls += 1;
        return { count: 9 };
      },
    },
    VoucherCredited: class MockVoucher {
      constructor(doc) {
        Object.assign(this, doc);
      }
      async save() {
        savedVoucher = this;
        return this;
      }
    },
    UserPurchase: class MockPurchase {
      constructor(doc) {
        Object.assign(this, doc);
      }
      async save() {
        return this;
      }
    },
  });

  const okRes = createMockRes();
  await controller.checkOutVoucher(
    {
      user: { userId: USER_A },
      query: {},
      body: { voucher_id: 'VCH-00001', product_price: 1, voucher_code: 'CODE1' },
    },
    okRes
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(counterCalls, 1);
  assert.equal(savedVoucher.product_price, 75);
  assert.match(okRes.body.orderId, /009$/);

  // Second concurrent attempt fails with 400 Insufficient funds
  const raceRes = createMockRes();
  await controller.checkOutVoucher(
    {
      user: { userId: USER_A },
      query: {},
      body: { voucher_id: 'VCH-00001', product_price: 1 },
    },
    raceRes
  );
  assert.equal(raceRes.statusCode, 400);
  assert.equal(raceRes.body.error, 'Insufficient funds');
});

test('generateNextOrderId retries once on E11000 concurrent first-of-day upsert', async () => {
  let attempts = 0;
  const orderId = await generateNextOrderId(
    {
      findOneAndUpdate: async () => {
        attempts += 1;
        if (attempts === 1) {
          const err = new Error('Duplicate key');
          err.code = 11000;
          throw err;
        }
        return { count: 2 };
      },
    },
    { date: new Date('2026-12-30T12:00:00Z') }
  );

  assert.equal(attempts, 2);
  assert.equal(orderId, '30122026002');
});

test('redeemQr validates positive integers and handles duplicate E11000 idempotently', async () => {
  let throwDup = false;
  const controller = createCoinController({
    runInTransaction: passthroughTx,
    deleteKeysByPattern: async () => ({ success: true, deleted: 1, skipped: false, error: false }),
    UserData: class MockUserData {
      static findOne() {
        return { session: async () => null };
      }
      constructor(doc) {
        Object.assign(this, doc);
      }
      async save() {
        if (throwDup) {
          const err = new Error('Duplicate key');
          err.code = 11000;
          throw err;
        }
        return this;
      }
    },
    User: {
      findOne() {
        return {
          session: async () => ({ _id: USER_A, phoneNumber: '9123456789', echoCoins: 10 }),
        };
      },
      findOneAndUpdate: async () => ({ _id: USER_A, echoCoins: 20 }),
    },
    ESG: {
      findOneAndUpdate: async () => ({ user: USER_A }),
    },
  });

  // Negative Coin_Earned rejected
  const badRes = createMockRes();
  await controller.redeemQr(
    {
      user: { userId: USER_A },
      query: {},
      body: {
        transaction_id: 'txn-neg',
        Phone_no: '9123456789',
        Coin_Earned: -10,
        Recycled_items: 1,
      },
    },
    badRes
  );
  assert.equal(badRes.statusCode, 400);

  // NoSQL object transaction_id rejected
  const objRes = createMockRes();
  await controller.redeemQr(
    {
      user: { userId: USER_A },
      query: {},
      body: {
        transaction_id: { $ne: null },
        Phone_no: '9123456789',
        Coin_Earned: 10,
        Recycled_items: 1,
      },
    },
    objRes
  );
  assert.equal(objRes.statusCode, 400);

  // Duplicate key race returns 202 Reward already claimed
  throwDup = true;
  const dupRes = createMockRes();
  await controller.redeemQr(
    {
      user: { userId: USER_A },
      query: {},
      body: {
        transaction_id: 'txn-dup',
        Phone_no: '9123456789',
        Coin_Earned: 10,
        Recycled_items: 1,
      },
    },
    dupRes
  );
  assert.equal(dupRes.statusCode, 202);
  assert.equal(dupRes.body.message, 'Reward already claimed');
});
