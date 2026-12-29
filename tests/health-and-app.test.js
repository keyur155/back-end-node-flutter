import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { createApp } from '../app.js';

// Dispatches a request through the full Express middleware and routing stack
// using real Node IncomingMessage/ServerResponse objects without binding a TCP port.
const dispatchRequest = (app, { method = 'GET', url = '/', headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;

    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;

    const normalizedHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }

    let payload = null;
    if (body !== undefined) {
      payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      normalizedHeaders['content-length'] = String(payload.length);
      if (!normalizedHeaders['content-type']) {
        normalizedHeaders['content-type'] = 'application/json';
      }
    }
    req.headers = normalizedHeaders;

    const res = new ServerResponse(req);
    const chunks = [];
    const originalWrite = res.write.bind(res);
    const originalEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return originalWrite(chunk, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        json = null;
      }
      resolve({
        status: res.statusCode,
        headers: {
          get: (name) => {
            const val = res.getHeader(name);
            return val === undefined ? null : String(val);
          },
        },
        text: rawBody,
        json,
      });
      return originalEnd(chunk, encoding, cb);
    };

    res.on('error', reject);
    app.handle(req, res, (err) => {
      if (err) {
        reject(err);
        return;
      }
      if (!res.headersSent) {
        res.statusCode = 404;
        res.end();
      }
    });

    setImmediate(() => {
      if (payload) {
        req.push(payload);
      }
      req.push(null);
    });
  });

test('GET /health/live returns 200 without x-powered-by or sensitive details', async () => {
  const app = createApp({
    health: {
      getDatabaseStatus: () => ({ state: 'disconnected', ready: false }),
      getRedisStatus: () => ({ enabled: false, state: 'disabled', ready: false }),
    },
  });

  const res = await dispatchRequest(app, { url: '/health/live' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.json.status, 'ok');
  assert.equal(typeof res.json.uptimeSeconds, 'number');
  assert.deepEqual(Object.keys(res.json).sort(), ['status', 'uptimeSeconds']);
});

test('GET /health/ready reflects MongoDB readiness and optional vs required Redis state', async () => {
  // 1. DB ready, Redis disabled -> 200 ready
  const r1 = await dispatchRequest(
    createApp({
      health: {
        getDatabaseStatus: () => ({ state: 'connected', ready: true }),
        getRedisStatus: () => ({ enabled: false, state: 'disabled', ready: false }),
      },
    }),
    { url: '/health/ready' }
  );
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.json, {
    status: 'ready',
    checks: { database: 'ok', cache: 'disabled' },
  });

  // 2. DB ready, Redis degraded (optional) -> 200 ready with degraded cache indicator
  const r2 = await dispatchRequest(
    createApp({
      health: {
        getDatabaseStatus: () => ({ state: 'connected', ready: true }),
        getRedisStatus: () => ({ enabled: true, state: 'degraded', ready: false }),
        isRedisRequired: false,
      },
    }),
    { url: '/health/ready' }
  );
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.json, {
    status: 'ready',
    checks: { database: 'ok', cache: 'degraded' },
  });

  // 3. DB ready, Redis degraded (required) -> 503 not_ready
  const r3 = await dispatchRequest(
    createApp({
      health: {
        getDatabaseStatus: () => ({ state: 'connected', ready: true }),
        getRedisStatus: () => ({ enabled: true, state: 'degraded', ready: false }),
        isRedisRequired: true,
      },
    }),
    { url: '/health/ready' }
  );
  assert.equal(r3.status, 503);
  assert.deepEqual(r3.json, {
    status: 'not_ready',
    checks: { database: 'ok', cache: 'degraded' },
  });

  // 4. DB disconnected -> 503 not_ready with no sensitive strings
  const r4 = await dispatchRequest(
    createApp({
      health: {
        getDatabaseStatus: () => ({ state: 'disconnected', ready: false }),
        getRedisStatus: () => ({ enabled: true, state: 'ready', ready: true }),
      },
    }),
    { url: '/health/ready' }
  );
  assert.equal(r4.status, 503);
  assert.deepEqual(r4.json, {
    status: 'not_ready',
    checks: { database: 'unavailable', cache: 'ok' },
  });
  assert.equal(r4.text.includes('mongodb'), false);
});

test('Express stack verifies CORS allowlist, admin auth gate, and /api/v1/auth/resendOTP route', async () => {
  const app = createApp({
    corsOrigins: ['https://admin.example.com'],
    health: {
      getDatabaseStatus: () => ({ state: 'connected', ready: true }),
      getRedisStatus: () => ({ enabled: false, state: 'disabled', ready: false }),
    },
  });

  // Allowed CORS origin
  const allowed = await dispatchRequest(app, {
    url: '/health/live',
    headers: { Origin: 'https://admin.example.com' },
  });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://admin.example.com');
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

  // Disallowed CORS origin does not receive wildcard or echo header
  const blocked = await dispatchRequest(app, {
    url: '/health/live',
    headers: { Origin: 'https://evil.example.net' },
  });
  assert.equal(blocked.headers.get('access-control-allow-origin'), null);

  // Unauthenticated admin endpoint rejected with 401
  const adminRes = await dispatchRequest(app, { url: '/admin/get-order-admin' });
  assert.equal(adminRes.status, 401);

  // /api/v1/auth/resendOTP route is mounted with leading slash and validates input
  const resendRes = await dispatchRequest(app, {
    method: 'POST',
    url: '/api/v1/auth/resendOTP',
    body: {},
  });
  assert.equal(resendRes.status, 400);
});

test('server.js exits non-zero on invalid production configuration without leaking secrets', async () => {
  const secretSentinel = 'SENTINEL_SECRET_VALUE_MUST_NOT_LEAK';
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js'], {
      cwd: process.cwd(),
      env: {
        NODE_ENV: 'production',
        JWT_SECRET: secretSentinel,
        DOTENV_CONFIG_PATH: '__nonexistent_env_file__',
        PATH: process.env.PATH,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('server.js did not fail fast within 10000ms'));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /MONGODB_URI/);
  assert.equal(result.stderr.includes(secretSentinel), false);
  assert.equal(result.stdout.includes(secretSentinel), false);
});
