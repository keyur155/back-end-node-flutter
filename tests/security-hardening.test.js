import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createApp } from '../app.js';
import { applyServerLimits } from '../server.js';
import { createRateLimiter } from '../reward_app/middlewares/otpRateLimiter.js';
import {
  getSafeUploadExtension,
  imageFileFilter,
  MAX_FILE_SIZE_BYTES,
} from '../reward_app/middlewares/multer.js';
import { errorHandler } from '../reward_app/middlewares/errorHandler.js';
import { hasUnsafeKey } from '../reward_app/middlewares/requestSanitizer.js';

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
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      return origWrite(chunk, encoding, cb);
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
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
        text,
        json,
      });
      return origEnd(chunk, encoding, cb);
    };

    res.on('error', reject);
    app.handle(req, res, (err) => (err ? reject(err) : undefined));
    setImmediate(() => {
      if (payload) req.push(payload);
      req.push(null);
    });
  });

test('security headers are applied and HSTS is enabled in production', async () => {
  const prodApp = createApp({ isProduction: true });
  const prodRes = await dispatchRequest(prodApp, { url: '/health/live' });
  assert.equal(prodRes.headers.get('x-powered-by'), null);
  assert.equal(prodRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(prodRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(prodRes.headers.get('referrer-policy'), 'no-referrer');
  assert.match(prodRes.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(prodRes.headers.get('strict-transport-security'), /max-age=31536000/);

  const devApp = createApp({ isProduction: false });
  const devRes = await dispatchRequest(devApp, { url: '/health/live' });
  assert.equal(devRes.headers.get('strict-transport-security'), null);
});

test('body size limit (100kb) and malformed JSON are handled cleanly', async () => {
  const app = createApp();

  const oversized = await dispatchRequest(app, {
    method: 'POST',
    url: '/api/v1/auth/resendOTP',
    body: JSON.stringify({ phoneNumber: '1'.repeat(120 * 1024) }),
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.json.success, false);

  const malformed = await dispatchRequest(app, {
    method: 'POST',
    url: '/api/v1/auth/resendOTP',
    headers: { 'Content-Type': 'application/json' },
    body: '{"bad":',
  });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.json.message, 'Malformed JSON payload');
});

test('rejects NoSQL operator injection and prototype-pollution keys', async () => {
  assert.equal(hasUnsafeKey({ user: { $ne: null } }), true);
  assert.equal(hasUnsafeKey({ 'a.b': 1 }), true);
  assert.equal(hasUnsafeKey(JSON.parse('{"__proto__":{"admin":true}}')), true);
  assert.equal(hasUnsafeKey({ phoneNumber: '9123456789' }), false);

  const app = createApp();
  const bodyInj = await dispatchRequest(app, {
    method: 'POST',
    url: '/api/v1/auth/resendOTP',
    body: { phoneNumber: { $ne: null } },
  });
  assert.equal(bodyInj.status, 400);

  const queryInj = await dispatchRequest(app, {
    url: '/api/v1/coins?userid[$gt]=0',
  });
  assert.equal(queryInj.status, 400);
});

test('general API rate limiter enforces 429 while /health/live stays exempt', async () => {
  const tightLimiter = createRateLimiter({
    windowMs: 60000,
    max: 2,
    keyPrefix: 'test-general',
  });
  const app = createApp({ generalRateLimiter: tightLimiter });

  const a1 = await dispatchRequest(app, { url: '/admin/get-order-admin' });
  const a2 = await dispatchRequest(app, { url: '/admin/get-order-admin' });
  const a3 = await dispatchRequest(app, { url: '/admin/get-order-admin' });
  assert.equal(a1.status, 401);
  assert.equal(a2.status, 401);
  assert.equal(a3.status, 429);
  assert.ok(Number(a3.headers.get('retry-after')) >= 1);

  const healthRes = await dispatchRequest(app, { url: '/health/live' });
  assert.equal(healthRes.status, 200);
});

test('notFound returns 404 JSON and errorHandler hides stack traces', async () => {
  const app = createApp();
  const nf = await dispatchRequest(app, { url: '/does-not-exist' });
  assert.equal(nf.status, 404);
  assert.deepEqual(nf.json, { success: false, message: 'Route not found' });

  const mockRes = {
    headersSent: false,
    statusCode: 200,
    body: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  errorHandler(new Error('SECRET_DB_STACK_TRACE'), {}, mockRes, () => {});
  assert.equal(mockRes.statusCode, 500);
  assert.deepEqual(mockRes.body, { success: false, message: 'Internal server error' });
});

test('multer upload filter restricts image MIME/extensions and enforces 5MB limit', () => {
  assert.equal(MAX_FILE_SIZE_BYTES, 5 * 1024 * 1024);
  assert.equal(getSafeUploadExtension({ mimetype: 'image/png', originalname: '../../evil.png' }), '.png');
  assert.equal(getSafeUploadExtension({ mimetype: 'image/jpeg', originalname: 'photo.exe' }), null);
  assert.equal(getSafeUploadExtension({ mimetype: 'application/x-sh', originalname: 'run.sh' }), null);

  let rejectedErr = null;
  imageFileFilter({}, { mimetype: 'text/html', originalname: 'x.html' }, (err, accepted) => {
    rejectedErr = err;
    assert.equal(accepted, false);
  });
  assert.equal(rejectedErr.status, 400);
});

test('applyServerLimits configures HTTP timeouts safely', () => {
  const fakeServer = {};
  applyServerLimits(fakeServer);
  assert.equal(fakeServer.requestTimeout, 30000);
  assert.equal(fakeServer.headersTimeout, 35000);
  assert.equal(fakeServer.keepAliveTimeout, 5000);
  assert.ok(fakeServer.headersTimeout > fakeServer.keepAliveTimeout);
  assert.equal(fakeServer.maxHeadersCount, 100);
});
