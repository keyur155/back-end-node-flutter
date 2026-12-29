import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OTP_EXPIRY_MS,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  RELEASE_LOCK_LUA,
  STORE_OTP_LUA,
  VERIFY_OTP_LUA,
  computeOtpDigest,
} from '../reward_app/Services/otpStore.js';
import { createAuthController } from '../reward_app/controllers/AuthController.js';

const TEST_JWT_SECRET = 'otp-test-jwt-secret-that-is-over-32-chars-long';
const TEST_OTP_SECRET = 'otp-test-hmac-secret-that-is-distinct-32-chars';
const VALID_ID = '507f1f77bcf86cd799439022';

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

// Faithful in-memory mock of Redis executing the same atomic semantics as our Lua scripts.
const createInMemoryRedis = (nowFn) => {
  const strings = new Map();
  const hashes = new Map();

  const prune = (key) => {
    const s = strings.get(key);
    if (s && s.expiresAt <= nowFn()) {
      strings.delete(key);
    }
    const h = hashes.get(key);
    if (h && h.ttlAt <= nowFn()) {
      hashes.delete(key);
    }
  };

  return {
    strings,
    hashes,
    isReady: true,
    async get(key) {
      prune(key);
      return strings.get(key)?.value ?? null;
    },
    async set(key, value, opts = {}) {
      prune(key);
      if (opts.NX && (strings.has(key) || hashes.has(key))) {
        return null;
      }
      strings.set(key, {
        value,
        expiresAt: opts.PX ? nowFn() + opts.PX : Infinity,
      });
      return 'OK';
    },
    async del(key) {
      strings.delete(key);
      hashes.delete(key);
      return 1;
    },
    async eval(script, { keys, arguments: args }) {
      if (script === STORE_OTP_LUA) {
        const [sessionKey, cooldownKey] = keys;
        const [digest, expiresAt, maxAttempts, ttlMs, cooldownMs] = args;
        hashes.set(sessionKey, {
          digest,
          expiresAt: Number(expiresAt),
          attempts: 0,
          maxAttempts: Number(maxAttempts),
          backend: 'redis',
          ttlAt: nowFn() + Number(ttlMs),
        });
        strings.set(cooldownKey, {
          value: '1',
          expiresAt: nowFn() + Number(cooldownMs),
        });
        return 'OK';
      }
      if (script === RELEASE_LOCK_LUA) {
        const [lockKey] = keys;
        const [token] = args;
        prune(lockKey);
        if (strings.get(lockKey)?.value === token) {
          strings.delete(lockKey);
          return 1;
        }
        return 0;
      }
      if (script === VERIFY_OTP_LUA) {
        const [sessionKey] = keys;
        const [expectedDigest, nowStr, maxAttemptsStr] = args;
        prune(sessionKey);
        const h = hashes.get(sessionKey);
        if (!h) return 'NOT_FOUND';
        if (Number(nowStr) > h.expiresAt) {
          hashes.delete(sessionKey);
          return 'EXPIRED';
        }
        if (h.attempts >= Number(maxAttemptsStr)) {
          return 'LOCKED';
        }
        if (h.digest === expectedDigest) {
          hashes.delete(sessionKey);
          return 'OK';
        }
        h.attempts += 1;
        if (h.attempts >= Number(maxAttemptsStr)) {
          return 'LOCKED';
        }
        return 'INVALID';
      }
      throw new Error('Unknown Lua script');
    },
  };
};

// In-memory mock of Mongoose User model supporting the atomic queries used in otpStore.
const createInMemoryUserModel = (initialUsers = []) => {
  const users = new Map(initialUsers.map((u) => [String(u._id), { ...u }]));

  const matchOr = (doc, clauses) =>
    clauses.some((clause) => {
      for (const [field, cond] of Object.entries(clause)) {
        const val = doc[field];
        if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
          if ('$exists' in cond && (val !== undefined) !== cond.$exists) return false;
          if ('$lte' in cond && !(val !== undefined && val !== null && new Date(val).getTime() <= cond.$lte.getTime())) return false;
          if ('$lt' in cond && !(typeof val === 'number' && val < cond.$lt)) return false;
        } else if (val !== cond) {
          return false;
        }
      }
      return true;
    });

  const matchesFilter = (doc, filter) => {
    for (const [key, value] of Object.entries(filter)) {
      if (key === '$and') {
        if (!value.every((sub) => matchesFilter(doc, sub))) return false;
      } else if (key === '$or') {
        if (!matchOr(doc, value)) return false;
      } else if (value && typeof value === 'object' && !(value instanceof Date)) {
        if ('$gt' in value && !(doc[key] && new Date(doc[key]).getTime() > value.$gt.getTime())) return false;
      } else if (doc[key] !== value) {
        return false;
      }
    }
    return true;
  };

  const applyUpdate = (doc, update) => {
    if (update.$setOnInsert && doc.__isNew) {
      Object.assign(doc, update.$setOnInsert);
    }
    if (update.$set) {
      Object.assign(doc, update.$set);
    }
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        doc[k] = (doc[k] ?? 0) + v;
      }
    }
    if (update.$unset) {
      for (const k of Object.keys(update.$unset)) {
        delete doc[k];
      }
    }
  };

  return {
    users,
    async findOne(query) {
      for (const doc of users.values()) {
        if (matchesFilter(doc, query)) return { ...doc };
      }
      return null;
    },
    async findOneAndUpdate(filter, update, opts = {}) {
      for (const doc of users.values()) {
        if (matchesFilter(doc, filter)) {
          applyUpdate(doc, update);
          return { ...doc };
        }
      }
      if (opts.upsert) {
        const created = { _id: VALID_ID, __isNew: true };
        applyUpdate(created, update);
        delete created.__isNew;
        users.set(created._id, created);
        return { ...created };
      }
      return null;
    },
  };
};

const makeEnv = () => ({
  jwt: { secret: TEST_JWT_SECRET },
  otp: { hmacSecret: TEST_OTP_SECRET },
  googlePlayReview: { enabled: false, phone: '', otp: '' },
});

test('Redis-first OTP storage saves HMAC digest (never plaintext) and verifies atomically', async () => {
  let now = 1_700_000_000_000;
  const redis = createInMemoryRedis(() => now);
  const userModel = createInMemoryUserModel([
    { _id: VALID_ID, phoneNumber: '9123456789', countryCode: '+91', echoCoins: 0, isGhost: true },
  ]);

  const controller = createAuthController({
    userModel,
    getEnv: makeEnv,
    sendOtp: async () => ({ type: 'success', otp: 2468 }),
    storeDeps: { getClient: () => redis, checkRedisReady: () => true, now: () => now },
  });

  const loginRes = createMockRes();
  await controller.login({ body: { phoneNumber: '9123456789', countryCode: '+91' } }, loginRes);
  assert.equal(loginRes.statusCode, 200);

  const storedUser = userModel.users.get(VALID_ID);
  assert.equal(storedUser.otpBackend, 'redis');
  assert.equal(storedUser.otp, undefined);

  const [session] = [...redis.hashes.values()];
  assert.equal(session.digest, computeOtpDigest('9123456789', '2468', TEST_OTP_SECRET));
  assert.notEqual(session.digest, '2468');
  assert.equal(session.expiresAt, now + OTP_EXPIRY_MS);

  // Concurrent verification: exactly ONE succeeds!
  const [r1, r2] = await Promise.all([
    (async () => {
      const r = createMockRes();
      await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '2468' } }, r);
      return r;
    })(),
    (async () => {
      const r = createMockRes();
      await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '2468' } }, r);
      return r;
    })(),
  ]);

  const statuses = [r1.statusCode, r2.statusCode].sort();
  assert.deepEqual(statuses, [200, 400]);
});

test('Redis-issued OTP refuses silent fallback to MongoDB if Redis later goes down', async () => {
  let now = 1_700_000_000_000;
  let redisUp = true;
  const redis = createInMemoryRedis(() => now);
  const userModel = createInMemoryUserModel([
    { _id: VALID_ID, phoneNumber: '9123456789', countryCode: '+91', echoCoins: 0 },
  ]);

  const controller = createAuthController({
    userModel,
    getEnv: makeEnv,
    sendOtp: async () => ({ type: 'success', otp: 1357 }),
    storeDeps: {
      getClient: () => (redisUp ? redis : null),
      checkRedisReady: () => redisUp,
      now: () => now,
    },
  });

  await controller.login({ body: { phoneNumber: '9123456789', countryCode: '+91' } }, createMockRes());
  assert.equal(userModel.users.get(VALID_ID).otpBackend, 'redis');

  // Redis drops before verification.
  redisUp = false;
  const verifyRes = createMockRes();
  await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '1357' } }, verifyRes);
  assert.equal(verifyRes.statusCode, 503);
  assert.equal(verifyRes.body.token, undefined);
});

test('Redis unavailable at issuance falls back to MongoDB with HMAC digest, expiry, and 5-attempt lockout', async () => {
  let now = 1_700_000_000_000;
  const userModel = createInMemoryUserModel([
    { _id: VALID_ID, phoneNumber: '9123456789', countryCode: '+91', echoCoins: 0 },
  ]);

  const controller = createAuthController({
    userModel,
    getEnv: makeEnv,
    sendOtp: async () => ({ type: 'success', otp: 9753 }),
    storeDeps: { getClient: () => null, checkRedisReady: () => false, now: () => now },
  });

  const loginRes = createMockRes();
  await controller.login({ body: { phoneNumber: '9123456789', countryCode: '+91' } }, loginRes);
  assert.equal(loginRes.statusCode, 200);

  const user = userModel.users.get(VALID_ID);
  assert.equal(user.otpBackend, 'mongodb');
  assert.equal(user.otp, computeOtpDigest('9123456789', '9753', TEST_OTP_SECRET));

  // 4 wrong attempts -> 400, 5th -> 429 locked
  for (let i = 1; i < OTP_MAX_ATTEMPTS; i += 1) {
    const r = createMockRes();
    await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '0001' } }, r);
    assert.equal(r.statusCode, 400);
  }
  const lockedRes = createMockRes();
  await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '0001' } }, lockedRes);
  assert.equal(lockedRes.statusCode, 429);

  // Even the correct OTP fails while locked.
  const afterLockRes = createMockRes();
  await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '9753' } }, afterLockRes);
  assert.equal(afterLockRes.statusCode, 429);

  // Wait past cooldown, issue fresh OTP, advance past 5-minute expiry -> EXPIRED.
  now += OTP_RESEND_COOLDOWN_MS + 1000;
  const resendRes = createMockRes();
  await controller.resendOTP({ body: { phoneNumber: '9123456789' } }, resendRes);
  assert.equal(resendRes.statusCode, 200);

  now += OTP_EXPIRY_MS + 1000;
  const expiredRes = createMockRes();
  await controller.verifyOTP({ body: { phoneNumber: '9123456789', otp: '9753' } }, expiredRes);
  assert.equal(expiredRes.statusCode, 400);
  assert.equal(expiredRes.body.message, 'OTP has expired');
});

test('Both Redis and MongoDB unavailable fails safely with 503', async () => {
  const controller = createAuthController({
    getEnv: makeEnv,
    sendOtp: async () => ({ type: 'success', otp: 1234 }),
    storeDeps: { getClient: () => null, checkRedisReady: () => false, now: () => Date.now() },
    userModel: {
      findOne: async () => ({ _id: VALID_ID, phoneNumber: '9123456789' }),
      findOneAndUpdate: async () => {
        throw new Error('Mongo down');
      },
    },
  });

  const res = createMockRes();
  await controller.resendOTP({ body: { phoneNumber: '9123456789' } }, res);
  assert.equal(res.statusCode, 503);
});

test('60-second resend cooldown and SMS failure rollback work cleanly', async () => {
  let now = 1_700_000_000_000;
  const redis = createInMemoryRedis(() => now);
  const userModel = createInMemoryUserModel([
    { _id: VALID_ID, phoneNumber: '9123456789', countryCode: '+91', echoCoins: 0 },
  ]);

  let shouldFailSms = false;
  let sendCount = 0;
  const controller = createAuthController({
    userModel,
    getEnv: makeEnv,
    sendOtp: async () => {
      sendCount += 1;
      if (shouldFailSms) throw new Error('MSG91 outage');
      return { type: 'success', otp: 4455 };
    },
    storeDeps: { getClient: () => redis, checkRedisReady: () => true, now: () => now },
  });

  // First login succeeds -> cooldown active for 60s
  const r1 = createMockRes();
  await controller.login({ body: { phoneNumber: '9123456789', countryCode: '+91' } }, r1);
  assert.equal(r1.statusCode, 200);
  assert.equal(sendCount, 1);

  // Immediate resend blocked by 60s cooldown (SMS not sent again)
  const r2 = createMockRes();
  await controller.resendOTP({ body: { phoneNumber: '9123456789' } }, r2);
  assert.equal(r2.statusCode, 429);
  assert.equal(sendCount, 1);

  // Advance past cooldown; simulate SMS failure -> returns 502 and leaves no active OTP
  now += OTP_RESEND_COOLDOWN_MS + 1000;
  shouldFailSms = true;
  const r3 = createMockRes();
  await controller.resendOTP({ body: { phoneNumber: '9123456789' } }, r3);
  assert.equal(r3.statusCode, 502);
  assert.equal(redis.hashes.size, 0);
  assert.equal(userModel.users.get(VALID_ID).otpBackend, undefined);
});

test('Email-only login does not upsert undefined phoneNumber and works for existing user', async () => {
  let now = 1_700_000_000_000;
  const redis = createInMemoryRedis(() => now);
  const userModel = createInMemoryUserModel([
    {
      _id: VALID_ID,
      phoneNumber: '9123456789',
      email: 'existing@example.com',
      countryCode: '+1',
      echoCoins: 5,
    },
  ]);

  const controller = createAuthController({
    userModel,
    getEnv: makeEnv,
    sendOtp: async () => ({ type: 'success', otp: 8080 }),
    storeDeps: { getClient: () => redis, checkRedisReady: () => true, now: () => now },
  });

  // Unknown email-only account -> 400, no bogus user created
  const unknownRes = createMockRes();
  await controller.login({ body: { email: 'newuser@example.com' } }, unknownRes);
  assert.equal(unknownRes.statusCode, 400);
  assert.equal(userModel.users.size, 1);

  // Existing email-only account -> 200
  const knownRes = createMockRes();
  await controller.login({ body: { email: 'EXISTING@example.com' } }, knownRes);
  assert.equal(knownRes.statusCode, 200);
});
