import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createApp } from '../app.js';
import {
  REDACTED,
  createLogger,
  redactUrl,
  redactValue,
  scrubString,
} from '../reward_app/utils/logger.js';
import { resolveRequestId } from '../reward_app/middlewares/requestLogger.js';

const dispatchRequest = (app, { method = 'GET', url = '/', headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;

    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );

    let payload = null;
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body));
      req.headers['content-length'] = String(payload.length);
      req.headers['content-type'] = 'application/json';
    }

    const res = new ServerResponse(req);
    res.assignSocket(socket);
    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = (c, e, cb) => {
      if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, e));
      return origWrite(c, e, cb);
    };
    res.once('finish', () => {
      resolve({
        status: res.statusCode,
        headers: {
          get: (name) => {
            const val = res.getHeader(name);
            return val === undefined ? null : String(val);
          },
        },
        text: Buffer.concat(chunks).toString('utf8'),
      });
    });
    res.end = (c, e, cb) => {
      if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, e));
      return origEnd(c, e, cb);
    };

    app.handle(req, res, (err) => (err ? reject(err) : undefined));
    setImmediate(() => {
      if (payload) req.push(payload);
      req.push(null);
    });
  });

test('redactValue and scrubString mask secrets, tokens, and DB/Redis URIs', () => {
  const scrubbed = scrubString(
    'Authorization: Bearer secret.jwt.token mongodb+srv://user:pass@cluster.net/db redis://:rp@host:6379'
  );
  assert.equal(scrubbed.includes('secret.jwt.token'), false);
  assert.equal(scrubbed.includes('user:pass'), false);
  assert.equal(scrubbed.includes(':rp@'), false);

  const redacted = redactValue({
    authorization: 'Bearer abc',
    cookie: 'sid=123',
    password: 'pw',
    otp: '1234',
    api_secret: 'sec',
    safeField: 'hello',
  });
  assert.equal(redacted.authorization, REDACTED);
  assert.equal(redacted.cookie, REDACTED);
  assert.equal(redacted.password, REDACTED);
  assert.equal(redacted.otp, REDACTED);
  assert.equal(redacted.api_secret, REDACTED);
  assert.equal(redacted.safeField, 'hello');
});

test('redactUrl masks sensitive query parameters', () => {
  const result = redactUrl('/api/v1/verify?otp=1234&token=abc&page=2&phoneNumber=9123456789');
  assert.equal(result.includes('1234'), false);
  assert.equal(result.includes('=abc'), false);
  assert.equal(result.includes('9123456789'), false);
  assert.equal(result.includes('page=2'), true);
});

test('createLogger supports JSON vs pretty format and respects log level', () => {
  const lines = [];
  const jsonLog = createLogger({
    level: 'warn',
    format: 'json',
    write: (line, isErr) => lines.push({ line, isErr }),
  });

  jsonLog.info('ignored_info');
  jsonLog.warn('visible_warn', { password: 'hidden' });
  jsonLog.error('visible_err', { code: 'E_TEST' });

  assert.equal(lines.length, 2);
  const parsedWarn = JSON.parse(lines[0].line);
  assert.equal(parsedWarn.level, 'warn');
  assert.equal(parsedWarn.password, REDACTED);
  assert.equal(lines[0].isErr, false);
  assert.equal(lines[1].isErr, true);
});

test('resolveRequestId accepts safe incoming IDs and regenerates invalid ones', () => {
  assert.equal(resolveRequestId({ headers: { 'x-request-id': 'req-12345678' } }), 'req-12345678');
  const generated = resolveRequestId({ headers: { 'x-request-id': 'bad\nid' } });
  assert.match(generated, /^[0-9a-f-]{36}$/);
});

test('requestLogger echoes X-Request-Id and logs without secrets or request bodies', async () => {
  const entries = [];
  const testLogger = createLogger({
    level: 'info',
    format: 'json',
    write: (line) => entries.push(JSON.parse(line)),
  });

  const app = createApp({ logger: testLogger });
  const res = await dispatchRequest(app, {
    method: 'POST',
    url: '/api/v1/auth/resendOTP?token=SENSITIVE_QUERY_TOKEN',
    headers: {
      'X-Request-Id': 'trace-test-001',
      Authorization: 'Bearer SUPER_SECRET_JWT',
      Cookie: 'session=SECRET_COOKIE',
    },
    body: { phoneNumber: '9876543210', password: 'SECRET_BODY_PASSWORD' },
  });

  assert.equal(res.headers.get('x-request-id'), 'trace-test-001');
  const reqLog = entries.find((e) => e.msg === 'http_request');
  assert.ok(reqLog);
  assert.equal(reqLog.requestId, 'trace-test-001');
  assert.equal(reqLog.statusCode, res.status);

  const serialized = JSON.stringify(entries);
  assert.equal(serialized.includes('SENSITIVE_QUERY_TOKEN'), false);
  assert.equal(serialized.includes('SUPER_SECRET_JWT'), false);
  assert.equal(serialized.includes('SECRET_COOKIE'), false);
  assert.equal(serialized.includes('SECRET_BODY_PASSWORD'), false);
});
