import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import {
  createReconnectStrategy,
  deleteKeysByPattern,
  disconnectRedis,
  generateKey,
  getRedisClient,
  getRedisStatus,
  initRedis,
  isRedisReady,
  resetRedisStateForTest,
  safeGet,
  safeSet,
} from '../reward_app/Services/redisService.js';

const createFakeRedisClient = ({
  connectImpl,
  quitImpl,
  getImpl,
  setImpl,
  scanKeys = [],
  delImpl,
} = {}) => {
  const client = new EventEmitter();
  client.isReady = false;
  client.isOpen = false;
  client.connectCalls = 0;
  client.quitCalls = 0;
  client.disconnectCalls = 0;
  client.delCalls = [];
  client.setCalls = [];

  client.connect = async () => {
    client.connectCalls += 1;
    client.isOpen = true;
    if (connectImpl) {
      await connectImpl(client);
    }
    client.isReady = true;
    client.emit('ready');
  };

  client.quit = async () => {
    client.quitCalls += 1;
    if (quitImpl) {
      await quitImpl(client);
    }
    client.isReady = false;
    client.isOpen = false;
    client.emit('end');
  };

  client.disconnect = async () => {
    client.disconnectCalls += 1;
    client.isReady = false;
    client.isOpen = false;
    client.emit('end');
  };

  client.get = async (key) => {
    if (getImpl) {
      return getImpl(key);
    }
    return `value:${key}`;
  };

  client.set = async (key, value, options) => {
    client.setCalls.push({ key, value, options });
    if (setImpl) {
      return setImpl(key, value, options);
    }
    return 'OK';
  };

  client.scanIterator = async function* () {
    for (const key of scanKeys) {
      yield key;
    }
  };

  client.del = async (keys) => {
    client.delCalls.push(keys);
    if (delImpl) {
      return delImpl(keys);
    }
    return keys.length;
  };

  return client;
};

test('redisService has no active connection upon import', () => {
  resetRedisStateForTest();
  assert.equal(getRedisClient(), null);
  assert.equal(isRedisReady(), false);
  assert.deepEqual(getRedisStatus(), { enabled: false, state: 'idle', ready: false });
});

test('initRedis skips client creation when disabled', async () => {
  resetRedisStateForTest();
  let factoryCalled = false;

  const result = await initRedis(
    { enabled: false },
    {
      clientFactory: () => {
        factoryCalled = true;
        return createFakeRedisClient();
      },
    }
  );

  assert.equal(result, null);
  assert.equal(factoryCalled, false);
  assert.deepEqual(getRedisStatus(), { enabled: false, state: 'disabled', ready: false });
});

test('createReconnectStrategy applies capped exponential backoff and stops after maxRetries', () => {
  const strategy = createReconnectStrategy(3);
  assert.equal(strategy(0), 100);
  assert.equal(strategy(1), 200);
  assert.equal(strategy(2), 400);
  const stopError = strategy(3);
  assert.ok(stopError instanceof Error);
  assert.match(stopError.message, /retry limit \(3\)/);
});

test('initRedis degrades cleanly on initial connect failure and forces disconnect to stop retries', async () => {
  resetRedisStateForTest();
  const fake = createFakeRedisClient({
    connectImpl: async () => {
      throw new Error('ECONNREFUSED redis://user:pass@secret-host:6379');
    },
  });

  const result = await initRedis(
    { enabled: true, host: '127.0.0.1', port: 6379, maxRetries: 2 },
    { clientFactory: () => fake }
  );

  assert.equal(result, null);
  assert.equal(fake.disconnectCalls, 1);
  assert.equal(getRedisClient(), null);
  assert.deepEqual(getRedisStatus(), { enabled: true, state: 'degraded', ready: false });
});

test('initRedis throws on initial connect failure when required=true', async () => {
  resetRedisStateForTest();
  const fake = createFakeRedisClient({
    connectImpl: async () => {
      throw new Error('ECONNREFUSED redis://user:secretpass@host:6379');
    },
  });

  await assert.rejects(
    () =>
      initRedis(
        { enabled: true, host: '127.0.0.1', port: 6379 },
        { required: true, clientFactory: () => fake }
      ),
    (error) => {
      assert.match(error.message, /Failed to connect to Redis/);
      assert.equal(error.message.includes('secretpass'), false);
      return true;
    }
  );
  assert.equal(fake.disconnectCalls, 1);
});

test('safeGet and safeSet degrade gracefully and preserve TTL options when ready', async () => {
  resetRedisStateForTest();
  assert.equal(await safeGet('esg:userid=1'), null);
  assert.equal(await safeSet('esg:userid=1', '{}', { EX: 600 }), false);

  const fake = createFakeRedisClient();
  await initRedis(
    { enabled: true, host: '127.0.0.1', port: 6379 },
    { clientFactory: () => fake }
  );

  assert.equal(await safeGet('k1'), 'value:k1');
  assert.equal(await safeSet('k1', 'v1', { EX: 600 }), true);
  assert.deepEqual(fake.setCalls[0], { key: 'k1', value: 'v1', options: { EX: 600 } });

  // Runtime errors return null / false without crashing.
  fake.get = async () => {
    throw new Error('Connection lost');
  };
  fake.set = async () => {
    throw new Error('Connection lost');
  };
  assert.equal(await safeGet('k1'), null);
  assert.equal(await safeSet('k1', 'v1'), false);

  await disconnectRedis();
});

test('generateKey matches legacy cache key format exactly', () => {
  assert.equal(generateKey({ path: '/esg', query: { userid: '123' } }), 'esg:userid=123');
  assert.equal(
    generateKey({ path: '/api/v1/items/', query: { b: '2', a: '1' } }),
    'api:v1:items:a=1&b=2'
  );
  assert.equal(generateKey({ path: '/get-categories', query: {} }), 'get-categories');
});

test('deleteKeysByPattern never reports skips or failures as successful', async () => {
  resetRedisStateForTest();
  const skipped = await deleteKeysByPattern('esg:userid=1*');
  assert.deepEqual(skipped, { success: false, deleted: 0, skipped: true, error: false });

  const fake = createFakeRedisClient({ scanKeys: ['esg:userid=1:a', 'esg:userid=1:b'] });
  await initRedis(
    { enabled: true, host: '127.0.0.1', port: 6379 },
    { clientFactory: () => fake }
  );

  const ok = await deleteKeysByPattern('esg:userid=1*');
  assert.deepEqual(ok, { success: true, deleted: 2, skipped: false, error: false });
  assert.deepEqual(fake.delCalls[0], ['esg:userid=1:a', 'esg:userid=1:b']);

  const failing = createFakeRedisClient({
    scanKeys: ['esg:userid=2'],
    delImpl: async () => {
      throw new Error('DEL failed');
    },
  });
  await disconnectRedis();
  await initRedis(
    { enabled: true, host: '127.0.0.1', port: 6379 },
    { clientFactory: () => failing }
  );

  const failed = await deleteKeysByPattern('esg:userid=2*');
  assert.deepEqual(failed, { success: false, deleted: 0, skipped: false, error: true });

  await disconnectRedis();
});

test('disconnectRedis falls back to disconnect if quit fails and is idempotent', async () => {
  resetRedisStateForTest();
  const fake = createFakeRedisClient({
    quitImpl: async () => {
      throw new Error('Quit failed');
    },
  });

  await initRedis(
    { enabled: true, host: '127.0.0.1', port: 6379 },
    { clientFactory: () => fake }
  );

  await disconnectRedis();
  assert.equal(fake.quitCalls, 1);
  assert.equal(fake.disconnectCalls, 1);
  assert.equal(isRedisReady(), false);

  await disconnectRedis();
  assert.equal(fake.quitCalls, 1);
});
