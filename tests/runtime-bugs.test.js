import assert from 'node:assert/strict';
import test from 'node:test';
import { resetEnvCache } from '../config/env.js';
import adminController from '../reward_app/controllers/admin.controller.js';
import { createCoinController } from '../reward_app/controllers/coin.controller.js';
import HomeController from '../reward_app/controllers/home.controller.js';
import { createOrderController } from '../reward_app/controllers/order.controller.js';
import AuthController from '../reward_app/controllers/AuthController.js';
import authRouter from '../reward_app/routes/AuthRouter.js';
import Category from '../reward_app/models/category_model.js';
import Product from '../reward_app/models/product_model.js';
import User from '../reward_app/models/user_model.js';
import User_Data from '../reward_app/models/user_data_model.js';
import ESG from '../reward_app/models/esg_model.js';
import PaymentSuccess from '../reward_app/models/payout.model.js';

const USER_ID = '507f1f77bcf86cd799439011';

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

const passthroughTx = async (fn) => fn({ id: 'mock-session' });

test('AuthRouter registers /resendOTP with a leading slash', () => {
  const routes = authRouter.stack
    .filter((layer) => layer.route)
    .map((layer) => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods),
    }));

  assert.ok(
    routes.some((r) => r.path === '/resendOTP' && r.methods.includes('post')),
    'Expected POST /resendOTP route to be registered'
  );
});

test('AuthController.resendOTP returns 400 when phoneNumber is missing', async () => {
  const res = createMockRes();
  await AuthController.resendOTP({ body: {} }, res);
  assert.equal(res.statusCode, 400);
});

test('home.controller returns 500 on DB error and 404 when user is missing', async () => {
  const origEsgFind = ESG.find;
  const origUserFindOne = User.findOne;

  ESG.find = async () => {
    throw new Error('DB down');
  };
  User.findOne = async () => null;

  try {
    const esgRes = createMockRes();
    await HomeController.getEsgData(
      { path: '/esg', user: { userId: USER_ID }, query: { userid: USER_ID } },
      esgRes
    );
    assert.equal(esgRes.statusCode, 500);
    assert.equal(esgRes.body.success, 'false');

    const coinsMissingRes = createMockRes();
    await HomeController.getCoins(
      { path: '/coins', user: { userId: USER_ID }, query: { userid: USER_ID } },
      coinsMissingRes
    );
    assert.equal(coinsMissingRes.statusCode, 404);

    User.findOne = async () => {
      throw new Error('DB down');
    };
    const coinsErrRes = createMockRes();
    await HomeController.getCoins(
      { path: '/coins', user: { userId: USER_ID }, query: { userid: USER_ID } },
      coinsErrRes
    );
    assert.equal(coinsErrRes.statusCode, 500);
  } finally {
    ESG.find = origEsgFind;
    User.findOne = origUserFindOne;
  }
});

test('coin.controller.getDebitHistory returns 500 on DB error instead of hanging', async () => {
  const origFind = User_Data.find;
  User_Data.find = async () => {
    throw new Error('DB failure');
  };

  try {
    const res = createMockRes();
    const controller = createCoinController();
    await controller.getDebitHistory(
      { path: '/coins-debit-records', user: { userId: USER_ID }, query: { userid: USER_ID } },
      res
    );
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.success, 'false');
  } finally {
    User_Data.find = origFind;
  }
});

test('coin.controller.getPaymentRecord sorts by createdAt and redacts errors', async () => {
  const origFind = PaymentSuccess.find;
  let capturedSort = null;

  PaymentSuccess.find = () => ({
    sort: async (arg) => {
      capturedSort = arg;
      return [];
    },
  });

  try {
    const res = createMockRes();
    const controller = createCoinController();
    await controller.getPaymentRecord(
      { path: '/payment-records', user: { userId: USER_ID }, query: { userid: USER_ID } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.deepEqual(capturedSort, { createdAt: -1 });

    PaymentSuccess.find = () => ({
      sort: async () => {
        throw new Error('Sensitive internal DB details');
      },
    });
    const errRes = createMockRes();
    await controller.getPaymentRecord(
      { path: '/payment-records', user: { userId: USER_ID }, query: { userid: USER_ID } },
      errRes
    );
    assert.equal(errRes.statusCode, 500);
    assert.equal(errRes.body.error, undefined);
    assert.equal(JSON.stringify(errRes.body).includes('Sensitive internal'), false);
  } finally {
    PaymentSuccess.find = origFind;
  }
});

test('coin.controller.redeemQr executes with User, ESG, and deleteKeysByPattern defined', async () => {
  let savedUserData = null;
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
        savedUserData = this;
        return this;
      }
    },
    User: {
      findOne() {
        return {
          session: async () => ({ _id: USER_ID, phoneNumber: '9123456789', echoCoins: 10 }),
        };
      },
      findOneAndUpdate: async () => ({ _id: USER_ID, echoCoins: 15 }),
    },
    ESG: {
      findOneAndUpdate: async () => ({ user: USER_ID, No_of_Recycled_items: 3 }),
    },
  });

  const res = createMockRes();
  await controller.redeemQr(
    {
      user: { userId: USER_ID },
      query: { userid: USER_ID },
      body: {
        transaction_id: 'txn-123',
        Phone_no: '9123456789',
        Coin_Earned: 5,
        Recycled_items: 2,
        Location: 'Test',
        Date: new Date().toISOString(),
      },
    },
    res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(savedUserData.user, USER_ID);
});

test('order.controller.orderGenerated uses atomic OrderCounter.findOneAndUpdate and mongoose ObjectId', async () => {
  let counterCalled = false;
  let savedOrderDoc = null;

  const controller = createOrderController({
    runInTransaction: passthroughTx,
    Product: {
      findOne: async () => ({
        _id: '507f1f77bcf86cd799439055',
        productId: 'PROD-00001',
        name: 'Bottle',
        price: 20,
        imageUrl: 'https://example.com/img.png',
      }),
    },
    User: {
      findOneAndUpdate: async () => ({ _id: USER_ID, echoCoins: 80 }),
      findById: () => ({ session: async () => ({ _id: USER_ID }) }),
    },
    OrderCounter: {
      findOneAndUpdate: async (_filter, update, opts) => {
        counterCalled = true;
        assert.deepEqual(update, { $inc: { count: 1 } });
        assert.equal(opts.upsert, true);
        return { count: 7 };
      },
    },
    OrderGenerated: class MockOrder {
      constructor(doc) {
        Object.assign(this, doc);
      }
      async save() {
        savedOrderDoc = this;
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

  const res = createMockRes();
  await controller.orderGenerated(
    {
      user: { userId: USER_ID },
      query: { userid: USER_ID },
      body: {
        product_id: 'PROD-00001',
        PhoneNumber: 9123456789,
        purchase_order_name: 'Test Order',
        product_price: 20,
        address: '123 Main St',
        imagePath: 'https://example.com/img.png',
        productName: 'Bottle',
        quantity: 1,
      },
    },
    res
  );
  assert.equal(res.statusCode, 201);
  assert.equal(counterCalled, true);
  assert.match(savedOrderDoc.order_id, /007$/);
  assert.match(savedOrderDoc.transaction_id, /^[0-9a-f]{24}$/);
});

test('admin.controller.deleteCategory passes filter object and validates name', async () => {
  const origDelete = Category.findOneAndDelete;
  let capturedFilter = null;
  Category.findOneAndDelete = async (filter) => {
    capturedFilter = filter;
    return { name: 'Fashion' };
  };

  try {
    const badRes = createMockRes();
    await adminController.deleteCategory({ body: { name: { $ne: null } } }, badRes);
    assert.equal(badRes.statusCode, 400);

    const okRes = createMockRes();
    await adminController.deleteCategory({ body: { name: 'Fashion' } }, okRes);
    assert.equal(okRes.statusCode, 200);
    assert.deepEqual(capturedFilter, { name: 'Fashion' });
  } finally {
    Category.findOneAndDelete = origDelete;
  }
});

test('admin.controller.product returns 500 when save fails instead of swallowing error', async () => {
  const origSave = Product.prototype.save;
  Product.prototype.save = async function () {
    throw new Error('Write failed');
  };

  try {
    const res = createMockRes();
    await adminController.product(
      { body: { name: 'Item', description: 'Desc', price: 10, category: 'Cat' } },
      res
    );
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.success, false);
  } finally {
    Product.prototype.save = origSave;
  }
});

test('admin.controller.addCategory does not leak raw error objects on 500', async () => {
  const origSave = Category.prototype.save;
  Category.prototype.save = async function () {
    const err = new Error('Internal Mongo error details');
    err.secret = 'do-not-leak';
    throw err;
  };

  try {
    const res = createMockRes();
    await adminController.addCategory({ body: { name: 'Food' } }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.error, undefined);
    assert.equal(JSON.stringify(res.body).includes('do-not-leak'), false);
  } finally {
    Category.prototype.save = origSave;
  }
});

test('admin.controller.getMachineImages returns 502 on upstream failure instead of hanging', async () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    MONGODB_URI: process.env.MONGODB_URI,
    JWT_SECRET: process.env.JWT_SECRET,
    PHP_API_BASE_URL: process.env.PHP_API_BASE_URL,
  };
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/testdb';
  process.env.JWT_SECRET = 'unit-test-jwt-secret-that-is-over-32-chars-long';
  process.env.PHP_API_BASE_URL = 'https://api.example.com';
  resetEnvCache();

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    assert.ok(init?.signal instanceof AbortSignal);
    return {
      ok: false,
      status: 500,
      json: async () => ({}),
    };
  };

  try {
    const res = createMockRes();
    await adminController.getMachineImages(
      { query: { mcid: 'M1', date: '2026-01-01', phoneNumber: '9123456789' } },
      res
    );
    assert.equal(res.statusCode, 502);

    globalThis.fetch = async () => ({
      ok: true,
      status: 204,
      json: async () => null,
    });
    const unexpectedRes = createMockRes();
    await adminController.getMachineImages({ query: { mcid: 'M1' } }, unexpectedRes);
    assert.equal(unexpectedRes.statusCode, 502);
  } finally {
    globalThis.fetch = origFetch;
    resetEnvCache();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
