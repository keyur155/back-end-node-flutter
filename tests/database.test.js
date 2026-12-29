import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseStatus,
  isDatabaseReady,
} from '../reward_app/config/database.js';

const createFakeMongoose = ({ connectImpl, closeImpl, initialState = 0 } = {}) => {
  const connection = new EventEmitter();
  connection.readyState = initialState;
  connection.close = async () => {
    closeCalls += 1;
    if (closeImpl) {
      await closeImpl();
    }
    connection.readyState = 0;
  };

  let connectCalls = 0;
  let closeCalls = 0;
  let lastOptions = null;

  const mongooseInstance = {
    connection,
    connect: async (uri, options) => {
      connectCalls += 1;
      lastOptions = options;
      connection.readyState = 2;
      if (connectImpl) {
        await connectImpl(uri, options);
      }
      connection.readyState = 1;
      connection.emit('connected');
    },
    get connectCalls() {
      return connectCalls;
    },
    get closeCalls() {
      return closeCalls;
    },
    get lastOptions() {
      return lastOptions;
    },
  };

  return mongooseInstance;
};

test('connectDatabase rejects missing or invalid URI without leaking credentials', async () => {
  const fake = createFakeMongoose();

  await assert.rejects(
    () => connectDatabase({ uri: '' }, { mongooseInstance: fake }),
    /MONGODB_URI is required/
  );

  await assert.rejects(
    () => connectDatabase({ uri: 'https://secret:pass@example.com' }, { mongooseInstance: fake }),
    (error) => {
      assert.match(error.message, /must start with mongodb/);
      assert.equal(error.message.includes('secret:pass'), false);
      return true;
    }
  );
});

test('connectDatabase applies pool, timeout, and IPv4 options and shares concurrent attempts', async () => {
  let resolveConnect;
  const fake = createFakeMongoose({
    connectImpl: () =>
      new Promise((resolve) => {
        resolveConnect = resolve;
      }),
  });

  const p1 = connectDatabase(
    {
      uri: 'mongodb+srv://u:p@cluster.example.net/db',
      maxPoolSize: 12,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 6000,
      socketTimeoutMS: 30000,
      connectTimeoutMS: 8000,
    },
    { mongooseInstance: fake }
  );
  const p2 = connectDatabase(
    { uri: 'mongodb+srv://u:p@cluster.example.net/db' },
    { mongooseInstance: fake }
  );

  resolveConnect();
  await Promise.all([p1, p2]);

  assert.equal(fake.connectCalls, 1);
  assert.deepEqual(fake.lastOptions, {
    family: 4,
    maxPoolSize: 12,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 6000,
    socketTimeoutMS: 30000,
    connectTimeoutMS: 8000,
  });
  assert.equal(isDatabaseReady(fake), true);
  assert.deepEqual(getDatabaseStatus(fake), { state: 'connected', ready: true });

  // Second call when already connected does not reconnect.
  await connectDatabase(
    { uri: 'mongodb+srv://u:p@cluster.example.net/db' },
    { mongooseInstance: fake }
  );
  assert.equal(fake.connectCalls, 1);

  // Listeners registered only once across multiple calls.
  assert.equal(fake.connection.listenerCount('error'), 1);
  assert.equal(fake.connection.listenerCount('disconnected'), 1);
});

test('connectDatabase failure clears in-flight promise and redacts connection URI', async () => {
  const secretUri = 'mongodb+srv://admin:supersecret@cluster.example.net/db';
  let attempt = 0;
  const fake = createFakeMongoose({
    connectImpl: async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error(`Failed connecting to ${secretUri}`);
      }
    },
  });

  await assert.rejects(
    () => connectDatabase({ uri: secretUri }, { mongooseInstance: fake }),
    (error) => {
      assert.equal(error.message.includes('supersecret'), false);
      assert.match(error.message, /Failed to connect to MongoDB/);
      return true;
    }
  );

  // Next retry succeeds because failed connectPromise was cleared.
  fake.connection.readyState = 0;
  await connectDatabase({ uri: secretUri }, { mongooseInstance: fake });
  assert.equal(fake.connectCalls, 2);
  assert.equal(isDatabaseReady(fake), true);
});

test('disconnectDatabase closes connection and is idempotent', async () => {
  const fake = createFakeMongoose({ initialState: 1 });
  assert.equal(isDatabaseReady(fake), true);

  await disconnectDatabase({ mongooseInstance: fake });
  assert.equal(fake.closeCalls, 1);
  assert.deepEqual(getDatabaseStatus(fake), { state: 'disconnected', ready: false });

  await disconnectDatabase({ mongooseInstance: fake });
  assert.equal(fake.closeCalls, 1);
});
