const MAX_MEMORY_ENTRIES = 10000;

const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 10,
  keyPrefix = 'rl',
  message = 'Too many requests. Please try again later.',
} = {}) => {
  const buckets = new Map();

  const cleanupExpired = (now) => {
    if (buckets.size < MAX_MEMORY_ENTRIES) {
      return;
    }
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  };

  return (req, res, next) => {
    const now = Date.now();
    cleanupExpired(now);

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (existing.count >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        success: false,
        message,
      });
    }

    existing.count += 1;
    return next();
  };
};

const otpSendRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'otp-send',
  message: 'Too many OTP requests. Please try again later.',
});

const otpVerifyRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyPrefix: 'otp-verify',
  message: 'Too many verification attempts. Please try again later.',
});

const adminLoginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'admin-login',
  message: 'Too many login attempts. Please try again later.',
});

const generalApiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  keyPrefix: 'api-general',
  message: 'Too many requests. Please slow down.',
});

export {
  adminLoginRateLimiter,
  createRateLimiter,
  generalApiRateLimiter,
  otpSendRateLimiter,
  otpVerifyRateLimiter,
};
