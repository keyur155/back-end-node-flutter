import assert from 'node:assert/strict';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import { resetEnvCache } from '../config/env.js';
import authMiddleware, { extractBearerToken } from '../reward_app/middlewares/authMiddleware.js';
import AuthController, {
  createAuthController,
  isGooglePlayReviewerMatch,
} from '../reward_app/controllers/AuthController.js';
import { computeOtpDigest } from '../reward_app/Services/otpStore.js';
import { generateOTP } from '../reward_app/Services/otpService.js';
import User from '../reward_app/models/user_model.js';

const TEST_JWT_SECRET = 'unit-test-jwt-secret-that-is-over-32-chars-long';
const TEST_OTP_SECRET = 'unit-test-otp-hmac-secret-over-32-chars-distinct';
const VALID_OBJECT_ID = '507f1f77bcf86cd799439011';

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
  const keys = Object.keys(overrides);
  const previous = {};
  for (const key of keys) {
    previous[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  resetEnvCache();
  try {
    await fn();
  } finally {
    resetEnvCache();
    for (const key of keys) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
};

const baseTestEnv = (extra = {}) => ({
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/testdb',
  JWT_SECRET: TEST_JWT_SECRET,
  OTP_HMAC_SECRET: TEST_OTP_SECRET,
  GOOGLE_PLAY_REVIEW_LOGIN_ENABLED: 'false',
  GOOGLE_PLAY_REVIEW_PHONE: undefined,
  GOOGLE_PLAY_REVIEW_OTP: undefined,
  ...extra,
});

// --- authMiddleware tests ----------------------------------------------------

test('extractBearerToken enforces Bearer scheme and single token', () => {
  assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(extractBearerToken('bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(extractBearerToken('Basic abc123'), null);
  assert.equal(extractBearerToken('abc.def.ghi'), null);
  assert.equal(extractBearerToken('Bearer'), null);
  assert.equal(extractBearerToken('Bearer a b'), null);
});

test('authMiddleware rejects missing, non-Bearer, HS512, expired, and invalid-userId tokens', async () => {
  await withEnv(baseTestEnv(), () => {
    const r1 = createMockRes();
    authMiddleware({ headers: {} }, r1, () => assert.fail('should not call next'));
    assert.equal(r1.statusCode, 401);

    const validToken = jwt.sign({ userId: VALID_OBJECT_ID }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
    });
    const r2 = createMockRes();
    authMiddleware({ headers: { authorization: `Token ${validToken}` } }, r2, () =>
      assert.fail('should not call next')
    );
    assert.equal(r2.statusCode, 401);

    const hs512Token = jwt.sign({ userId: VALID_OBJECT_ID }, TEST_JWT_SECRET, {
      algorithm: 'HS512',
    });
    const r3 = createMockRes();
    authMiddleware({ headers: { authorization: `Bearer ${hs512Token}` } }, r3, () =>
      assert.fail('should not call next')
    );
    assert.equal(r3.statusCode, 401);

    const expiredToken = jwt.sign({ userId: VALID_OBJECT_ID }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: -10,
    });
    const r4 = createMockRes();
    authMiddleware({ headers: { authorization: `Bearer ${expiredToken}` } }, r4, () =>
      assert.fail('should not call next')
    );
    assert.equal(r4.statusCode, 401);

    const badClaimToken = jwt.sign({ userId: 'not-an-objectid' }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
    });
    const r5 = createMockRes();
    authMiddleware({ headers: { authorization: `Bearer ${badClaimToken}` } }, r5, () =>
      assert.fail('should not call next')
    );
    assert.equal(r5.statusCode, 401);

    const noClaimToken = jwt.sign({ phoneNumber: '9876543210' }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
    });
    const r6 = createMockRes();
    authMiddleware({ headers: { authorization: `Bearer ${noClaimToken}` } }, r6, () =>
      assert.fail('should not call next')
    );
    assert.equal(r6.statusCode, 401);
  });
});

test('authMiddleware accepts legacy user JWT and rejects admin JWT', async () => {
  await withEnv(baseTestEnv(), () => {
    // Legacy user token (no tokenType/role claim) remains valid.
    const legacyToken = jwt.sign(
      { userId: VALID_OBJECT_ID, phoneNumber: '9876543210' },
      TEST_JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '24h' }
    );
    const req = { headers: { authorization: `Bearer ${legacyToken}` } };
    const res = createMockRes();
    let called = false;
    authMiddleware(req, res, () => {
      called = true;
    });
    assert.equal(called, true);
    assert.equal(req.user.userId, VALID_OBJECT_ID);

    // Admin token rejected on user routes.
    const adminToken = jwt.sign(
      { adminId: VALID_OBJECT_ID, userId: VALID_OBJECT_ID, role: 'admin', tokenType: 'admin' },
      TEST_JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '8h' }
    );
    const adminRes = createMockRes();
    authMiddleware({ headers: { authorization: `Bearer ${adminToken}` } }, adminRes, () =>
      assert.fail('admin token must not pass user authMiddleware')
    );
    assert.equal(adminRes.statusCode, 403);
  });
});

// --- Google Play reviewer login tests ----------------------------------------

test('isGooglePlayReviewerMatch fails closed when disabled or incomplete', () => {
  assert.equal(
    isGooglePlayReviewerMatch({ enabled: false, phone: '9990001111', otp: '4321' }, '9990001111', '4321', TEST_OTP_SECRET),
    false
  );
  assert.equal(
    isGooglePlayReviewerMatch({ enabled: true, phone: '', otp: '4321' }, '', '4321', TEST_OTP_SECRET),
    false
  );
  assert.equal(
    isGooglePlayReviewerMatch({ enabled: true, phone: '9990001111', otp: '' }, '9990001111', '', TEST_OTP_SECRET),
    false
  );
});

test('verifyOTP allows Google Play reviewer login ONLY when enabled and phone+OTP match', async () => {
  const originalFindOne = User.findOne;
  const reviewUser = {
    _id: VALID_OBJECT_ID,
    phoneNumber: '9990001111',
    email: 'review@demo.com',
    echoCoins: 10,
  };
  User.findOne = async (query) => (query.phoneNumber === '9990001111' ? reviewUser : null);

  try {
    await withEnv(
      baseTestEnv({
        GOOGLE_PLAY_REVIEW_LOGIN_ENABLED: 'true',
        GOOGLE_PLAY_REVIEW_PHONE: '9990001111',
        GOOGLE_PLAY_REVIEW_OTP: '4321',
      }),
      async () => {
        const res = createMockRes();
        await AuthController.verifyOTP(
          { body: { phoneNumber: '9990001111', countryCode: '+91', otp: '4321' } },
          res
        );
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, 'true');
        const decoded = jwt.verify(res.body.token, TEST_JWT_SECRET, { algorithms: ['HS256'] });
        assert.equal(decoded.userId, VALID_OBJECT_ID);
        assert.equal(decoded.tokenType, 'user');
        assert.equal(decoded.role, 'user');

        const wrongPhoneRes = createMockRes();
        await AuthController.verifyOTP(
          { body: { phoneNumber: '8888888888', countryCode: '+91', otp: '4321' } },
          wrongPhoneRes
        );
        assert.equal(wrongPhoneRes.statusCode, 400);
        assert.equal(wrongPhoneRes.body.token, undefined);

        const wrongOtpRes = createMockRes();
        await AuthController.verifyOTP(
          { body: { phoneNumber: '9990001111', countryCode: '+91', otp: '9999' } },
          wrongOtpRes
        );
        assert.equal(wrongOtpRes.statusCode, 400);
        assert.equal(wrongOtpRes.body.token, undefined);

        const arrayOtpRes = createMockRes();
        await AuthController.verifyOTP(
          { body: { phoneNumber: '9990001111', countryCode: '+91', otp: ['4321'] } },
          arrayOtpRes
        );
        assert.equal(arrayOtpRes.statusCode, 400);
        assert.equal(arrayOtpRes.body.token, undefined);

        const isolationRes = createMockRes();
        await AuthController.verifyOTP(
          {
            body: {
              phoneNumber: '9990001111',
              email: 'victim@example.com',
              countryCode: '+91',
              otp: '4321',
            },
          },
          isolationRes
        );
        assert.equal(isolationRes.statusCode, 200);
        assert.equal(isolationRes.body.phoneNumber, '9990001111');
        assert.equal(isolationRes.body.email, 'review@demo.com');
      }
    );

    await withEnv(baseTestEnv({ GOOGLE_PLAY_REVIEW_LOGIN_ENABLED: 'false' }), async () => {
      const disabledRes = createMockRes();
      await AuthController.verifyOTP(
        { body: { phoneNumber: '9990001111', countryCode: '+91', otp: '4321' } },
        disabledRes
      );
      assert.equal(disabledRes.statusCode, 400);
      assert.equal(disabledRes.body.token, undefined);
    });
  } finally {
    User.findOne = originalFindOne;
  }
});

test('verifyOTP authenticates normal user via HMAC digest and issues user claims', async () => {
  const userState = {
    _id: VALID_OBJECT_ID,
    phoneNumber: '9123456789',
    email: 'user@example.com',
    countryCode: '+91',
    echoCoins: 50,
    otp: computeOtpDigest('9123456789', '5678', TEST_OTP_SECRET),
    otpBackend: 'mongodb',
    otpExpiry: new Date(Date.now() + 5 * 60 * 1000),
    otpAttempts: 0,
    isGhost: true,
  };

  const controller = createAuthController({
    getEnv: () => ({
      jwt: { secret: TEST_JWT_SECRET },
      otp: { hmacSecret: TEST_OTP_SECRET },
      googlePlayReview: { enabled: false, phone: '', otp: '' },
    }),
    storeDeps: { getClient: () => null, checkRedisReady: () => false, now: () => Date.now() },
    userModel: {
      findOne: async () => ({ ...userState }),
      findOneAndUpdate: async (filter, update) => {
        if (filter.otp && filter.otp === userState.otp && userState.otpAttempts < 5) {
          userState.otp = undefined;
          userState.otpBackend = undefined;
          userState.isGhost = false;
          return { ...userState };
        }
        if (update?.$inc?.otpAttempts) {
          userState.otpAttempts += update.$inc.otpAttempts;
          return { ...userState };
        }
        return null;
      },
    },
  });

  const badRes = createMockRes();
  await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '1111' } }, badRes);
  assert.equal(badRes.statusCode, 400);
  assert.equal(badRes.body.message, 'Invalid OTP');
  assert.equal(userState.otpAttempts, 1);

  const okRes = createMockRes();
  await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '5678' } }, okRes);
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.success, 'true');
  assert.equal(okRes.body.echoCoins, 50);
  const decoded = jwt.verify(okRes.body.token, TEST_JWT_SECRET, { algorithms: ['HS256'] });
  assert.equal(decoded.tokenType, 'user');
  assert.equal(decoded.role, 'user');
  assert.equal(userState.otp, undefined);
});

test('generateOTP produces 4-digit integers using CSPRNG range', () => {
  for (let i = 0; i < 200; i += 1) {
    const value = generateOTP();
    assert.equal(Number.isInteger(value), true);
    assert.ok(value >= 1000 && value <= 9999, `Out of range OTP: ${value}`);
  }
});
