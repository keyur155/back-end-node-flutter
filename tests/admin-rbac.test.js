import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { resetEnvCache } from '../config/env.js';
import Admin from '../reward_app/models/admin.model.js';
import adminController from '../reward_app/controllers/admin.controller.js';
import adminRouter from '../reward_app/routes/admin.route.js';
import requireAdmin from '../reward_app/middlewares/requireAdmin.js';

const TEST_JWT_SECRET = 'admin-rbac-test-jwt-secret-over-32-chars-long';
const TEST_OTP_SECRET = 'admin-rbac-test-otp-secret-over-32-chars-long';
const ADMIN_ID = '507f1f77bcf86cd799439099';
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

const withEnv = async (fn) => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    MONGODB_URI: process.env.MONGODB_URI,
    JWT_SECRET: process.env.JWT_SECRET,
    OTP_HMAC_SECRET: process.env.OTP_HMAC_SECRET,
  };
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/testdb';
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.OTP_HMAC_SECRET = TEST_OTP_SECRET;
  resetEnvCache();
  try {
    await fn();
  } finally {
    resetEnvCache();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test('all admin routes except POST /login are protected by requireAdmin', () => {
  const routes = adminRouter.stack.filter((layer) => layer.route);
  assert.ok(routes.length >= 16);

  for (const layer of routes) {
    const path = layer.route.path;
    const handlers = layer.route.stack.map((s) => s.handle);
    if (path === '/login') {
      assert.equal(handlers.includes(requireAdmin), false);
    } else {
      assert.equal(
        handlers.includes(requireAdmin),
        true,
        `Expected route ${path} to require admin middleware`
      );
    }
  }
});

test('requireAdmin rejects missing tokens, user tokens, and forged role claims', async () => {
  await withEnv(() => {
    const noTokenRes = createMockRes();
    requireAdmin({ headers: {} }, noTokenRes, () => assert.fail('must not call next'));
    assert.equal(noTokenRes.statusCode, 401);

    // Normal user JWT rejected with 403
    const userToken = jwt.sign(
      { userId: USER_ID, phoneNumber: '9123456789', tokenType: 'user', role: 'user' },
      TEST_JWT_SECRET,
      { algorithm: 'HS256' }
    );
    const userRes = createMockRes();
    requireAdmin(
      { headers: { authorization: `Bearer ${userToken}` }, body: { role: 'super admin' } },
      userRes,
      () => assert.fail('user token must be rejected')
    );
    assert.equal(userRes.statusCode, 403);

    // Admin role without tokenType='admin' rejected
    const partialClaim = jwt.sign(
      { adminId: ADMIN_ID, role: 'admin' },
      TEST_JWT_SECRET,
      { algorithm: 'HS256' }
    );
    const partialRes = createMockRes();
    requireAdmin(
      { headers: { authorization: `Bearer ${partialClaim}` } },
      partialRes,
      () => assert.fail('partial claim token must be rejected')
    );
    assert.equal(partialRes.statusCode, 403);

    // Valid admin token passes and attaches req.admin
    const adminToken = jwt.sign(
      { adminId: ADMIN_ID, username: 'ops', role: 'super admin', tokenType: 'admin' },
      TEST_JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '8h' }
    );
    const req = { headers: { authorization: `Bearer ${adminToken}` } };
    const okRes = createMockRes();
    let called = false;
    requireAdmin(req, okRes, () => {
      called = true;
    });
    assert.equal(called, true);
    assert.deepEqual(req.admin, { adminId: ADMIN_ID, username: 'ops', role: 'super admin' });
  });
});

test('adminLogin verifies bcrypt hashes, rejects plaintext stored passwords, and signs admin JWT', async () => {
  const originalFindOne = Admin.findOne;
  const hashedPassword = await bcrypt.hash('StrongAdminPass!1', 10);

  try {
    await withEnv(async () => {
      // Valid bcrypt admin login
      Admin.findOne = async () => ({
        _id: ADMIN_ID,
        username: 'opsadmin',
        password: hashedPassword,
        role: 'admin',
      });

      const okRes = createMockRes();
      await adminController.adminLogin(
        { body: { username: 'opsadmin', password: 'StrongAdminPass!1', role: 'super admin' } },
        okRes
      );
      assert.equal(okRes.statusCode, 200);
      assert.equal(okRes.body.success, true);
      assert.equal(okRes.body.role, 'admin'); // request-supplied role ignored!
      assert.equal(okRes.body.password, undefined);
      const decoded = jwt.verify(okRes.body.token, TEST_JWT_SECRET, { algorithms: ['HS256'] });
      assert.equal(decoded.tokenType, 'admin');
      assert.equal(decoded.role, 'admin');
      assert.equal(decoded.adminId, ADMIN_ID);
      assert.equal(decoded.userId, undefined);

      // Wrong password rejected
      const badRes = createMockRes();
      await adminController.adminLogin(
        { body: { username: 'opsadmin', password: 'WrongPassword' } },
        badRes
      );
      assert.equal(badRes.statusCode, 401);
      assert.equal(badRes.body.token, undefined);

      // Plaintext password in DB is NEVER accepted
      Admin.findOne = async () => ({
        _id: ADMIN_ID,
        username: 'legacyadmin',
        password: 'PlaintextPassword123',
        role: 'admin',
      });
      const legacyRes = createMockRes();
      await adminController.adminLogin(
        { body: { username: 'legacyadmin', password: 'PlaintextPassword123' } },
        legacyRes
      );
      assert.equal(legacyRes.statusCode, 401);
      assert.equal(legacyRes.body.token, undefined);
    });
  } finally {
    Admin.findOne = originalFindOne;
  }
});
