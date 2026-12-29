import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DEV_CORS_ORIGINS,
  EnvValidationError,
  getEnv,
  loadEnv,
  resetEnvCache,
} from '../config/env.js';

const baseDevSource = () => ({
  NODE_ENV: 'development',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/testdb',
  JWT_SECRET: 'dev-secret-value-at-least-32-characters-long',
  OTP_HMAC_SECRET: 'dev-otp-hmac-secret-value-at-least-32-chars',
});

const baseProdSource = () => ({
  NODE_ENV: 'production',
  HOST: '127.0.0.1',
  PORT: '3000',
  TRUST_PROXY: '1',
  CORS_ORIGINS: 'https://admin.example.com, https://app.example.com/',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/proddb',
  JWT_SECRET: 'prod-secret-value-that-is-well-over-32-characters',
  OTP_HMAC_SECRET: 'prod-otp-hmac-secret-distinct-over-32-characters',
  REDIS_ENABLED: 'true',
  REDIS_HOST: 'redis.example.net',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: 'prod-redis-password',
  CLOUDINARY_CLOUD_NAME: 'demo-cloud',
  CLOUDINARY_API_KEY: 'demo-key',
  CLOUDINARY_API_SECRET: 'demo-secret',
  MSG91_AUTH_KEY: 'msg91-key',
  MSG91_SENDER_ID: 'msg91-sender',
  MSG91_URL: 'https://control.msg91.com/api/v5/otp',
  EMAIL_USER: 'noreply@example.com',
  EMAIL_PASSWORD: 'app-password',
  PHP_API_BASE_URL: 'https://www.example.com/',
});

test('loads valid development env with safe defaults', () => {
  const env = loadEnv(baseDevSource());

  assert.equal(env.nodeEnv, 'development');
  assert.equal(env.isDevelopment, true);
  assert.equal(env.host, '127.0.0.1');
  assert.equal(env.port, 3000);
  assert.equal(env.trustProxy, false);
  assert.deepEqual(env.corsOrigins, DEFAULT_DEV_CORS_ORIGINS);
  assert.equal(env.redis.enabled, false);
  assert.equal(env.mongo.maxPoolSize, 10);
  assert.equal(env.mongo.minPoolSize, 0);
  assert.equal(env.mongo.serverSelectionTimeoutMS, 5000);
  assert.equal(env.mongo.socketTimeoutMS, 45000);
  assert.equal(env.mongo.connectTimeoutMS, 10000);
  assert.equal(env.redis.connectTimeoutMs, 5000);
  assert.equal(env.redis.maxRetries, 5);
  assert.equal(env.googlePlayReview.enabled, false);
  assert.equal(env.googlePlayReview.phone, '');
  assert.equal(env.googlePlayReview.otp, '');
  assert.equal(Object.isFrozen(env), true);
  assert.equal(Object.isFrozen(env.mongo), true);
  assert.ok(env.warnings.length > 0);
});

test('loads valid production env and normalizes URLs', () => {
  const env = loadEnv(baseProdSource());

  assert.equal(env.nodeEnv, 'production');
  assert.equal(env.isProduction, true);
  assert.equal(env.host, '127.0.0.1');
  assert.equal(env.port, 3000);
  assert.equal(env.trustProxy, 1);
  assert.deepEqual(env.corsOrigins, [
    'https://admin.example.com',
    'https://app.example.com',
  ]);
  assert.equal(env.phpApi.baseUrl, 'https://www.example.com');
  assert.equal(env.warnings.length, 0);
});

test('fails fast when required variables are missing without leaking values', () => {
  const secretSentinel = 'TOP_SECRET_VALUE_SHOULD_NEVER_APPEAR';
  assert.throws(
    () =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: secretSentinel,
      }),
    (error) => {
      assert.ok(error instanceof EnvValidationError);
      assert.ok(error.errors.some((msg) => msg.includes('MONGODB_URI')));
      assert.ok(error.errors.some((msg) => msg.includes('REDIS_HOST')));
      assert.ok(error.errors.some((msg) => msg.includes('CLOUDINARY_CLOUD_NAME')));
      assert.equal(error.message.includes(secretSentinel), false);
      return true;
    }
  );
});

test('rejects wildcard CORS origin', () => {
  assert.throws(
    () =>
      loadEnv({
        ...baseDevSource(),
        CORS_ORIGINS: '*',
      }),
    (error) =>
      error instanceof EnvValidationError &&
      error.errors.some((msg) => msg.includes('CORS_ORIGINS'))
  );
});

test('rejects short JWT_SECRET in production', () => {
  assert.throws(
    () =>
      loadEnv({
        ...baseProdSource(),
        JWT_SECRET: 'too-short',
      }),
    (error) =>
      error instanceof EnvValidationError &&
      error.errors.some((msg) => msg.includes('JWT_SECRET'))
  );
});

test('rejects invalid PORT and incomplete feature groups', () => {
  assert.throws(
    () =>
      loadEnv({
        ...baseDevSource(),
        PORT: 'not-a-port',
        CLOUDINARY_CLOUD_NAME: 'only-one-field',
      }),
    (error) =>
      error instanceof EnvValidationError &&
      error.errors.some((msg) => msg.includes('PORT')) &&
      error.errors.some((msg) => msg.includes('Cloudinary'))
  );
});

test('rejects enabled Google Play reviewer login without phone and OTP', () => {
  assert.throws(
    () =>
      loadEnv({
        ...baseDevSource(),
        GOOGLE_PLAY_REVIEW_LOGIN_ENABLED: 'true',
      }),
    (error) =>
      error instanceof EnvValidationError &&
      error.errors.some((msg) => msg.includes('GOOGLE_PLAY_REVIEW_PHONE')) &&
      error.errors.some((msg) => msg.includes('GOOGLE_PLAY_REVIEW_OTP'))
  );
});

test('rejects missing OTP_HMAC_SECRET in production and reusing JWT_SECRET', () => {
  const prodWithoutOtp = baseProdSource();
  delete prodWithoutOtp.OTP_HMAC_SECRET;
  assert.throws(
    () => loadEnv(prodWithoutOtp),
    (error) =>
      error instanceof EnvValidationError &&
      error.errors.some((msg) => msg.includes('OTP_HMAC_SECRET'))
  );

  const reusedSecret = 'same-secret-value-that-is-over-32-characters-long';
  assert.throws(
    () =>
      loadEnv({
        ...baseDevSource(),
        JWT_SECRET: reusedSecret,
        OTP_HMAC_SECRET: reusedSecret,
      }),
    (error) =>
      error instanceof EnvValidationError &&
      error.errors.some((msg) => msg.includes('different from JWT_SECRET'))
  );
});

test('getEnv caches result and resetEnvCache clears it', () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    MONGODB_URI: process.env.MONGODB_URI,
    JWT_SECRET: process.env.JWT_SECRET,
  };

  try {
    resetEnvCache();
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/testdb';
    process.env.JWT_SECRET = 'test-secret-value-at-least-32-characters';

    const first = getEnv();
    const second = getEnv();
    assert.strictEqual(first, second);

    resetEnvCache();
    const third = getEnv();
    assert.notStrictEqual(first, third);
  } finally {
    resetEnvCache();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});
