import assert from 'node:assert/strict';
import test from 'node:test';
import { resetEnvCache } from '../config/env.js';
import adminController, {
  PHP_API_TIMEOUT_MS,
  validateProductFields,
  validateProductIdentifier,
} from '../reward_app/controllers/admin.controller.js';
import Category from '../reward_app/models/category_model.js';
import Product from '../reward_app/models/product_model.js';
import OrderGenerated from '../reward_app/models/user_order.js';
import VoucherCategory from '../reward_app/models/voucher_category.js';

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

const withEnv = async (overrides, fn) => {
  const keys = ['NODE_ENV', 'MONGODB_URI', 'JWT_SECRET', 'PHP_API_BASE_URL', ...Object.keys(overrides)];
  const uniqueKeys = [...new Set(keys)];
  const prev = {};
  for (const k of uniqueKeys) {
    prev[k] = process.env[k];
  }
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/testdb';
  process.env.JWT_SECRET = 'unit-test-jwt-secret-that-is-over-32-chars-long';
  delete process.env.PHP_API_BASE_URL;
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
  try {
    await fn();
  } finally {
    resetEnvCache();
    for (const k of uniqueKeys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
};

// --- Category validation tests -----------------------------------------------

test('addCategory rejects unknown fields and non-strings, trims valid name', async () => {
  const origSave = Category.prototype.save;
  let savedName = null;
  Category.prototype.save = async function () {
    savedName = this.name;
    return this;
  };

  try {
    const extraRes = createMockRes();
    await adminController.addCategory({ body: { name: 'Books', _id: 'evil' } }, extraRes);
    assert.equal(extraRes.statusCode, 400);

    const objRes = createMockRes();
    await adminController.addCategory({ body: { name: { $ne: null } } }, objRes);
    assert.equal(objRes.statusCode, 400);

    const emptyRes = createMockRes();
    await adminController.addCategory({ body: { name: '   ' } }, emptyRes);
    assert.equal(emptyRes.statusCode, 400);

    const okRes = createMockRes();
    await adminController.addCategory({ body: { name: '  Books  ' } }, okRes);
    assert.equal(okRes.statusCode, 200);
    assert.equal(savedName, 'Books');
  } finally {
    Category.prototype.save = origSave;
  }
});

test('updateCategory validates strings, rejects unknown fields, and handles E11000', async () => {
  const origUpdate = Category.findOneAndUpdate;
  Category.findOneAndUpdate = async () => {
    const err = new Error('Duplicate');
    err.code = 11000;
    throw err;
  };

  try {
    const badRes = createMockRes();
    await adminController.updateCategory({ body: { oldName: { $ne: '' }, newName: 'B' } }, badRes);
    assert.equal(badRes.statusCode, 400);

    const extraRes = createMockRes();
    await adminController.updateCategory({ body: { oldName: 'A', newName: 'B', admin: true } }, extraRes);
    assert.equal(extraRes.statusCode, 400);

    const dupRes = createMockRes();
    await adminController.updateCategory({ body: { oldName: 'A', newName: 'B' } }, dupRes);
    assert.equal(dupRes.statusCode, 400);
    assert.match(dupRes.body.message, /already exists/i);
  } finally {
    Category.findOneAndUpdate = origUpdate;
  }
});

// --- Product validation & lookup tests ---------------------------------------

test('validateProductFields rejects unknown/protected fields and invalid values without coercion', () => {
  assert.equal(
    validateProductFields(
      { _id: '507f1f77bcf86cd799439011', name: 'X', description: 'D', price: 10, category: 'C' },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { productId: 'PROD-99999', name: 'X', description: 'D', price: 10, category: 'C' },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { name: 'X', description: 'D', price: -5, category: 'C' },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { name: 'X', description: 'D', price: '10', category: 'C' },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { name: 'X', description: 'D', price: 10, category: 'C', size: ['INVALID'] },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { name: 'X', description: 'D', price: 10, category: 'C', stock: [{ quantity: -1 }] },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { name: 'X', description: 'D', price: 10, category: 'C', stock: [{ quantity: 5, extra: true }] },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { name: 'X', description: 'D', price: 10, category: 'C', imageUrl: 'javascript:alert(1)' },
      { isCreate: true }
    ).ok,
    false
  );
  assert.equal(
    validateProductFields(
      { name: 'X', description: 'D', price: 10, category: 'C', specifications: { '$gt': '1' } },
      { isCreate: true }
    ).ok,
    false
  );

  const valid = validateProductFields(
    {
      name: '  Eco Tee  ',
      description: 'Organic cotton',
      price: 250,
      category: 'Apparel',
      size: ['M', 'L'],
      color: ['Green'],
      stock: [{ quantity: 10 }],
      specifications: { material: 'cotton' },
      imageUrl: 'https://cdn.example.com/tee.png',
    },
    { isCreate: true }
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.value.name, 'Eco Tee');
  assert.deepEqual(valid.value.stock, [{ quantity: 10 }]);
});

test('editProduct and deleteProduct support both 24-hex ObjectId and PROD- string without updating immutable ids', async () => {
  assert.equal(validateProductIdentifier('507f1f77bcf86cd799439011').isObjectId, true);
  assert.equal(validateProductIdentifier('PROD-00001').isObjectId, false);
  assert.equal(validateProductIdentifier({ $ne: null }).ok, false);

  const origByIdUpdate = Product.findByIdAndUpdate;
  const origOneUpdate = Product.findOneAndUpdate;
  const origByIdDelete = Product.findByIdAndDelete;
  const origOneDelete = Product.findOneAndDelete;

  let byIdUpdateCalled = false;
  let oneUpdateCalled = false;
  let byIdDeleteCalled = false;
  let oneDeleteCalled = false;

  Product.findByIdAndUpdate = async (id, update) => {
    byIdUpdateCalled = true;
    assert.equal(id, '507f1f77bcf86cd799439011');
    assert.equal(update.$set.productId, undefined);
    assert.equal(update.$set._id, undefined);
    assert.deepEqual(update.$set, { price: 99 });
    return { _id: id, price: 99 };
  };
  Product.findOneAndUpdate = async (filter, update) => {
    oneUpdateCalled = true;
    assert.deepEqual(filter, { productId: 'PROD-00001' });
    assert.equal(update.$set.productId, undefined);
    return { productId: 'PROD-00001', price: 88 };
  };
  Product.findByIdAndDelete = async (id) => {
    byIdDeleteCalled = true;
    return { _id: id };
  };
  Product.findOneAndDelete = async (filter) => {
    oneDeleteCalled = true;
    assert.deepEqual(filter, { productId: 'PROD-00001' });
    return { productId: 'PROD-00001' };
  };

  try {
    const r1 = createMockRes();
    await adminController.editProduct({ body: { productId: '507f1f77bcf86cd799439011', price: 99 } }, r1);
    assert.equal(r1.statusCode, 200);
    assert.equal(byIdUpdateCalled, true);

    const r2 = createMockRes();
    await adminController.editProduct({ body: { productId: 'PROD-00001', price: 88 } }, r2);
    assert.equal(r2.statusCode, 200);
    assert.equal(oneUpdateCalled, true);

    // Reject edit with no updatable fields
    const emptyEdit = createMockRes();
    await adminController.editProduct({ body: { productId: 'PROD-00001' } }, emptyEdit);
    assert.equal(emptyEdit.statusCode, 400);

    // Reject delete with object injection
    const badDel = createMockRes();
    await adminController.deleteProduct({ body: { productId: { $ne: '' } } }, badDel);
    assert.equal(badDel.statusCode, 400);

    const d1 = createMockRes();
    await adminController.deleteProduct({ body: { productId: '507f1f77bcf86cd799439011' } }, d1);
    assert.equal(d1.statusCode, 200);
    assert.equal(byIdDeleteCalled, true);

    const d2 = createMockRes();
    await adminController.deleteProduct({ body: { productId: 'PROD-00001' } }, d2);
    assert.equal(d2.statusCode, 200);
    assert.equal(oneDeleteCalled, true);
  } finally {
    Product.findByIdAndUpdate = origByIdUpdate;
    Product.findOneAndUpdate = origOneUpdate;
    Product.findByIdAndDelete = origByIdDelete;
    Product.findOneAndDelete = origOneDelete;
  }
});

// --- PHP API config, validation & timeout tests ------------------------------

test('all 4 machine endpoints return 503 when PHP_API_BASE_URL is missing', async () => {
  await withEnv({ PHP_API_BASE_URL: undefined }, async () => {
    for (const handler of [
      adminController.getMachineImages,
      adminController.getMachineData,
      adminController.getFilteredData,
      adminController.getTotalCounter,
    ]) {
      const res = createMockRes();
      await handler({ query: {} }, res);
      assert.equal(res.statusCode, 503);
    }
  });
});

test('machine endpoints use configured PHP_API_BASE_URL, 10s timeout, validate pagination, and return 504 on timeout', async () => {
  const origFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, init) => {
    calls.push({ url, signal: init?.signal });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    };
  };

  try {
    await withEnv({ PHP_API_BASE_URL: 'https://php.example.com/' }, async () => {
      // Invalid pagination rejected
      const badPage = createMockRes();
      await adminController.getMachineData({ query: { page: '-1', limit: '10' } }, badPage);
      assert.equal(badPage.statusCode, 400);

      const badLimit = createMockRes();
      await adminController.getMachineData({ query: { page: '1', limit: '500' } }, badLimit);
      assert.equal(badLimit.statusCode, 400);

      // Valid requests hit configured base URL with AbortSignal timeout
      await adminController.getMachineImages({ query: { mcid: 'M1' } }, createMockRes());
      await adminController.getMachineData({ query: { page: '2', limit: '20' } }, createMockRes());
      await adminController.getFilteredData({ query: { city: 'Pune', page: '1', limit: '5' } }, createMockRes());
      await adminController.getTotalCounter({ query: {} }, createMockRes());

      assert.equal(calls.length, 4);
      assert.equal(PHP_API_TIMEOUT_MS, 10000);
      for (const c of calls) {
        assert.ok(c.url.startsWith('https://php.example.com/adminApis/'));
        assert.ok(c.signal instanceof AbortSignal);
      }

      // Timeout returns 504
      globalThis.fetch = async () => {
        const err = new Error('timeout');
        err.name = 'TimeoutError';
        throw err;
      };
      const timeoutRes = createMockRes();
      await adminController.getTotalCounter({ query: {} }, timeoutRes);
      assert.equal(timeoutRes.statusCode, 504);
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

// --- Schema verification tests -----------------------------------------------

test('voucher_category.js loads cleanly with mongoose-sequence plugin', () => {
  assert.equal(typeof VoucherCategory, 'function');
  assert.ok(VoucherCategory.schema.path('voucher_id'));
  assert.ok(VoucherCategory.schema.path('vouchers_type'));
});

test('user_order.js has unambiguous numeric product_price path', () => {
  const pricePath = OrderGenerated.schema.path('product_price');
  assert.ok(pricePath);
  assert.equal(pricePath.instance, 'Number');
  assert.equal(OrderGenerated.schema.path('order_id').isRequired, true);
  assert.equal(OrderGenerated.schema.path('transaction_id').isRequired, true);
  // product_id remains Number pending Atlas inspection / migration approval
  assert.equal(OrderGenerated.schema.path('product_id').instance, 'Number');
});
