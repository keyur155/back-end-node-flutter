import assert from 'node:assert/strict';
import test from 'node:test';
import { createShutdownHandler } from '../server.js';

test('shutdown attempts MongoDB close even when Redis close fails', async () => {
  const calls = [];
  let exitCode = null;

  const fakeServer = {
    close(cb) {
      calls.push('http');
      cb(null);
    },
  };

  const shutdown = createShutdownHandler({
    server: fakeServer,
    shutdownTimeoutMs: 5000,
    closeRedis: async () => {
      calls.push('redis');
      throw new Error('Redis disconnect boom');
    },
    closeDatabase: async () => {
      calls.push('mongo');
    },
    exit: (code) => {
      exitCode = code;
    },
  });

  await shutdown('SIGTERM');
  // Duplicate signal is ignored.
  await shutdown('SIGINT');

  assert.deepEqual(calls, ['http', 'redis', 'mongo']);
  assert.equal(exitCode, 1);
});

test('shutdown exits 0 when HTTP, Redis, and MongoDB close cleanly', async () => {
  const calls = [];
  let exitCode = null;

  const fakeServer = {
    close(cb) {
      calls.push('http');
      cb(null);
    },
  };

  const shutdown = createShutdownHandler({
    server: fakeServer,
    shutdownTimeoutMs: 5000,
    closeRedis: async () => {
      calls.push('redis');
    },
    closeDatabase: async () => {
      calls.push('mongo');
    },
    exit: (code) => {
      exitCode = code;
    },
  });

  await shutdown('SIGTERM');

  assert.deepEqual(calls, ['http', 'redis', 'mongo']);
  assert.equal(exitCode, 0);
});
