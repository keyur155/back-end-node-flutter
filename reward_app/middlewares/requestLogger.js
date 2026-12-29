import { randomUUID } from 'node:crypto';
import { logger as defaultLogger, redactUrl } from '../utils/logger.js';

const REQUEST_ID_HEADER = 'x-request-id';
const VALID_REQUEST_ID_REGEX = /^[A-Za-z0-9._-]{8,128}$/;

const resolveRequestId = (req) => {
  const incoming = req.headers?.[REQUEST_ID_HEADER];
  if (typeof incoming === 'string') {
    const trimmed = incoming.trim();
    if (VALID_REQUEST_ID_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
};

const createRequestLogger = ({ logger = defaultLogger } = {}) => (req, res, next) => {
  const requestId = resolveRequestId(req);
  const startedAt = process.hrtime.bigint();

  req.requestId = requestId;
  req.log = logger.child({ requestId });
  res.setHeader('X-Request-Id', requestId);

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const statusCode = res.statusCode;
    const level = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info';

    // Never log request bodies, Authorization headers, cookies, or sensitive query parameters.
    logger[level]('http_request', {
      requestId,
      method: req.method,
      path: redactUrl(req.originalUrl || req.url),
      statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      ip: req.ip || req.socket?.remoteAddress,
      userAgent: typeof req.headers?.['user-agent'] === 'string'
        ? req.headers['user-agent'].slice(0, 200)
        : undefined,
    });
  });

  return next();
};

export { REQUEST_ID_HEADER, createRequestLogger, resolveRequestId };
export default createRequestLogger;
