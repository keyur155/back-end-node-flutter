import assert from 'node:assert/strict';
import test from 'node:test';
import {
  configureCloudinary,
  getCloudinary,
  isCloudinaryConfigured,
  resetCloudinaryForTest,
} from '../reward_app/config/cloudinary.js';

test('cloudinary fails safely when unconfigured and has no hardcoded fallback', () => {
  resetCloudinaryForTest();
  assert.equal(isCloudinaryConfigured({ cloudName: '', apiKey: '', apiSecret: '' }), false);
  assert.throws(
    () => getCloudinary({ cloudName: '', apiKey: '', apiSecret: '' }),
    /Cloudinary is not configured/
  );
});

test('cloudinary configures lazily from provided env values', () => {
  resetCloudinaryForTest();
  const instance = configureCloudinary({
    cloudName: 'test-cloud',
    apiKey: 'test-key',
    apiSecret: 'test-secret',
  });
  const cfg = instance.config();
  assert.equal(cfg.cloud_name, 'test-cloud');
  assert.equal(cfg.api_key, 'test-key');
  assert.equal(cfg.api_secret, 'test-secret');
  assert.equal(cfg.secure, true);
});
