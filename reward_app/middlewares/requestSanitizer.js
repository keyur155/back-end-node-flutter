const PROTECTED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_INSPECT_DEPTH = 10;

const hasUnsafeKey = (value, depth = 0) => {
  if (depth > MAX_INSPECT_DEPTH) {
    return true;
  }
  if (!value || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeKey(item, depth + 1));
  }

  for (const key of Object.keys(value)) {
    if (
      PROTECTED_KEYS.has(key) ||
      key.includes('$') ||
      key.includes('.') ||
      key.includes('[') ||
      key.includes(']')
    ) {
      return true;
    }
    if (hasUnsafeKey(value[key], depth + 1)) {
      return true;
    }
  }
  return false;
};

// Rejects MongoDB operator injection ($ne, $gt, etc.), dotted keys, and prototype-pollution keys.
const rejectNoSqlInjection = (req, res, next) => {
  if (
    hasUnsafeKey(req.body) ||
    hasUnsafeKey(req.query) ||
    hasUnsafeKey(req.params)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Request contains disallowed characters or keys',
    });
  }
  return next();
};

// Basic HTTP Parameter Pollution (HPP) protection: collapses duplicate query params to last value.
const preventParameterPollution = (req, _res, next) => {
  if (req.query && typeof req.query === 'object') {
    for (const [key, value] of Object.entries(req.query)) {
      if (Array.isArray(value)) {
        req.query[key] = value[value.length - 1];
      }
    }
  }
  return next();
};

export {
  hasUnsafeKey,
  preventParameterPollution,
  rejectNoSqlInjection,
};
