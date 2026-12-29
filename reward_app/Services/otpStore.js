import { createHmac, randomUUID } from 'node:crypto';
import { getRedisClient, isRedisReady } from './redisService.js';

const OTP_EXPIRY_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_RESEND_LOCK_MS = 30 * 1000;
const OTP_RATE_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_ISSUES_PER_WINDOW = 5;

const OTP_SESSION_PREFIX = 'otp:session:';
const OTP_LOCK_PREFIX = 'otp:lock:';
const OTP_COOLDOWN_PREFIX = 'otp:cooldown:';

// Atomic Redis Lua script: verifies OTP digest in constant time, enforces expiry
// and max attempts, increments failed attempts, and deletes the key on match.
const VERIFY_OTP_LUA = `
local key = KEYS[1]
local expectedDigest = ARGV[1]
local now = tonumber(ARGV[2])
local maxAttempts = tonumber(ARGV[3])

local exists = redis.call('EXISTS', key)
if exists == 0 then
  return 'NOT_FOUND'
end

local storedDigest = redis.call('HGET', key, 'digest')
local expiresAt = tonumber(redis.call('HGET', key, 'expiresAt') or '0')
local attempts = tonumber(redis.call('HGET', key, 'attempts') or '0')

if not storedDigest or now > expiresAt then
  redis.call('DEL', key)
  return 'EXPIRED'
end

if attempts >= maxAttempts then
  return 'LOCKED'
end

-- Constant-time byte-by-byte comparison over fixed-length hex digests
local diff = 0
if #storedDigest ~= #expectedDigest then
  diff = 1
else
  for i = 1, #storedDigest do
    if string.byte(storedDigest, i) ~= string.byte(expectedDigest, i) then
      diff = 1
    end
  end
end

if diff == 0 then
  redis.call('DEL', key)
  return 'OK'
end

local updatedAttempts = redis.call('HINCRBY', key, 'attempts', 1)
if updatedAttempts >= maxAttempts then
  return 'LOCKED'
end

return 'INVALID'
`;

// Atomic lock release: only deletes lock if token matches caller's token.
const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

// Atomic Redis OTP session storage: stores digest + metadata + TTL.
const STORE_OTP_LUA = `
local sessionKey = KEYS[1]
local cooldownKey = KEYS[2]
local digest = ARGV[1]
local expiresAt = ARGV[2]
local maxAttempts = ARGV[3]
local ttlMs = tonumber(ARGV[4])
local cooldownMs = tonumber(ARGV[5])

redis.call('HSET', sessionKey,
  'digest', digest,
  'expiresAt', expiresAt,
  'attempts', '0',
  'maxAttempts', maxAttempts,
  'backend', 'redis'
)
redis.call('PEXPIRE', sessionKey, ttlMs)
redis.call('SET', cooldownKey, '1', 'PX', cooldownMs)
return 'OK'
`;

const normalizeIdentifier = (identifier) =>
  typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';

const computeIdentifierHash = (identifier, hmacSecret) => {
  const normalized = normalizeIdentifier(identifier);
  if (!normalized || !hmacSecret) {
    throw new Error('OTP identifier and HMAC secret are required');
  }
  return createHmac('sha256', hmacSecret).update(`id:${normalized}`).digest('hex');
};

const computeOtpDigest = (identifier, otp, hmacSecret) => {
  const normalized = normalizeIdentifier(identifier);
  const normalizedOtp = typeof otp === 'string' ? otp.trim() : String(otp);
  if (!normalized || !normalizedOtp || !hmacSecret) {
    throw new Error('OTP identifier, value, and HMAC secret are required');
  }
  return createHmac('sha256', hmacSecret)
    .update(`otp:${normalized}:${normalizedOtp}`)
    .digest('hex');
};

const buildRedisKeys = (identifierHash) => ({
  sessionKey: `${OTP_SESSION_PREFIX}${identifierHash}`,
  lockKey: `${OTP_LOCK_PREFIX}${identifierHash}`,
  cooldownKey: `${OTP_COOLDOWN_PREFIX}${identifierHash}`,
});

const defaultDeps = {
  getClient: getRedisClient,
  checkRedisReady: isRedisReady,
  now: () => Date.now(),
};

const acquireOtpIssueSlot = async ({
  user,
  userModel,
  identifier,
  hmacSecret,
  deps = defaultDeps,
}) => {
  const nowMs = deps.now();
  const nowDate = new Date(nowMs);
  const lockToken = randomUUID();
  const lockUntil = new Date(nowMs + OTP_RESEND_LOCK_MS);
  const identifierHash = computeIdentifierHash(identifier, hmacSecret);
  const keys = buildRedisKeys(identifierHash);

  // Try Redis first when ready.
  if (deps.checkRedisReady()) {
    const redis = deps.getClient();
    if (redis) {
      try {
        const cooldownActive = await redis.get(keys.cooldownKey);
        if (cooldownActive) {
          return { ok: false, status: 'COOLDOWN', backend: 'redis' };
        }

        const lockResult = await redis.set(keys.lockKey, lockToken, {
          NX: true,
          PX: OTP_RESEND_LOCK_MS,
        });
        if (!lockResult) {
          return { ok: false, status: 'LOCKED_IN_FLIGHT', backend: 'redis' };
        }

        return { ok: true, backend: 'redis', lockToken, keys };
      } catch (error) {
        console.warn('Redis unavailable while reserving OTP slot:', error?.name || 'Error');
        // Fall through to MongoDB fallback only during issuance.
      }
    }
  }

  // MongoDB fallback when Redis is unavailable at issuance time.
  try {
    // Reject if user cooldown or resend lock is still active.
    const existingCooldown = user.otpCooldownUntil ? new Date(user.otpCooldownUntil).getTime() : 0;
    if (existingCooldown > nowMs) {
      return { ok: false, status: 'COOLDOWN', backend: 'mongodb' };
    }

    const reserved = await userModel.findOneAndUpdate(
      {
        _id: user._id,
        $and: [
          {
            $or: [
              { otpCooldownUntil: { $exists: false } },
              { otpCooldownUntil: null },
              { otpCooldownUntil: { $lte: nowDate } },
            ],
          },
          {
            $or: [
              { otpResendLockUntil: { $exists: false } },
              { otpResendLockUntil: null },
              { otpResendLockUntil: { $lte: nowDate } },
            ],
          },
        ],
      },
      {
        $set: {
          otpResendLockUntil: lockUntil,
        },
      },
      { new: true }
    );

    if (!reserved) {
      return { ok: false, status: 'LOCKED_IN_FLIGHT', backend: 'mongodb' };
    }

    return { ok: true, backend: 'mongodb', lockToken, keys };
  } catch (error) {
    console.error('MongoDB fallback unavailable while reserving OTP slot:', error?.name || 'Error');
    return { ok: false, status: 'UNAVAILABLE', backend: null };
  }
};

const releaseOtpIssueSlot = async ({
  user,
  userModel,
  slot,
  invalidateActiveOtp = false,
  deps = defaultDeps,
}) => {
  if (!slot) {
    return;
  }

  if (slot.backend === 'redis') {
    const redis = deps.getClient();
    if (redis && deps.checkRedisReady()) {
      try {
        if (invalidateActiveOtp) {
          await redis.del(slot.keys.sessionKey);
        }
        await redis.eval(RELEASE_LOCK_LUA, {
          keys: [slot.keys.lockKey],
          arguments: [slot.lockToken],
        });
      } catch (error) {
        console.warn('Failed releasing Redis OTP lock:', error?.name || 'Error');
      }
    }
    if (invalidateActiveOtp) {
      try {
        await userModel.findOneAndUpdate(
          { _id: user._id, otpBackend: 'redis' },
          { $unset: { otpBackend: 1, otp: 1, otpExpiry: 1 } }
        );
      } catch (error) {
        console.warn('Failed clearing Redis OTP backend marker:', error?.name || 'Error');
      }
    }
    return;
  }

  if (slot.backend === 'mongodb') {
    try {
      const update = invalidateActiveOtp
        ? {
            $unset: { otp: 1, otpExpiry: 1, otpBackend: 1, otpResendLockUntil: 1 },
            $set: { otpAttempts: 0 },
          }
        : {
            $unset: { otpResendLockUntil: 1 },
          };
      await userModel.findOneAndUpdate({ _id: user._id }, update);
    } catch (error) {
      console.warn('Failed releasing MongoDB OTP lock:', error?.name || 'Error');
    }
  }
};

const storeIssuedOtp = async ({
  user,
  userModel,
  identifier,
  otp,
  hmacSecret,
  slot,
  deps = defaultDeps,
}) => {
  const nowMs = deps.now();
  const expiresAtMs = nowMs + OTP_EXPIRY_MS;
  const expiresAtDate = new Date(expiresAtMs);
  const cooldownUntilDate = new Date(nowMs + OTP_RESEND_COOLDOWN_MS);
  const digest = computeOtpDigest(identifier, otp, hmacSecret);

  if (slot.backend === 'redis') {
    if (deps.checkRedisReady()) {
      const redis = deps.getClient();
      if (redis) {
        try {
          await redis.eval(STORE_OTP_LUA, {
            keys: [slot.keys.sessionKey, slot.keys.cooldownKey],
            arguments: [
              digest,
              String(expiresAtMs),
              String(OTP_MAX_ATTEMPTS),
              String(OTP_EXPIRY_MS),
              String(OTP_RESEND_COOLDOWN_MS),
            ],
          });
          await redis.eval(RELEASE_LOCK_LUA, {
            keys: [slot.keys.lockKey],
            arguments: [slot.lockToken],
          });

          // Record chosen backend and cooldown metadata on User (no OTP digest duplicated in MongoDB).
          await userModel.findOneAndUpdate(
            { _id: user._id },
            {
              $set: {
                otpBackend: 'redis',
                otpAttempts: 0,
                otpCooldownUntil: cooldownUntilDate,
              },
              $unset: { otp: 1, otpExpiry: 1, otpResendLockUntil: 1 },
            }
          );

          return { ok: true, backend: 'redis', expiresAt: expiresAtDate };
        } catch (error) {
          console.error('Failed persisting OTP in Redis:', error?.name || 'Error');
          // Do not leave a half-written Redis session active.
          try {
            await redis.del(slot.keys.sessionKey);
            await redis.eval(RELEASE_LOCK_LUA, {
              keys: [slot.keys.lockKey],
              arguments: [slot.lockToken],
            });
          } catch {
            // Best-effort cleanup.
          }
        }
      }
    }

    // Redis failed mid-issuance; fall back safely to MongoDB ONLY if MongoDB write succeeds.
    try {
      await userModel.findOneAndUpdate(
        { _id: user._id },
        {
          $set: {
            otp: digest,
            otpBackend: 'mongodb',
            otpExpiry: expiresAtDate,
            otpAttempts: 0,
            otpCooldownUntil: cooldownUntilDate,
          },
          $unset: { otpResendLockUntil: 1 },
        }
      );
      return { ok: true, backend: 'mongodb', expiresAt: expiresAtDate };
    } catch (error) {
      console.error('Both Redis and MongoDB failed storing OTP:', error?.name || 'Error');
      return { ok: false, status: 'UNAVAILABLE' };
    }
  }

  // Slot was reserved on MongoDB fallback.
  try {
    await userModel.findOneAndUpdate(
      { _id: user._id },
      {
        $set: {
          otp: digest,
          otpBackend: 'mongodb',
          otpExpiry: expiresAtDate,
          otpAttempts: 0,
          otpCooldownUntil: cooldownUntilDate,
        },
        $unset: { otpResendLockUntil: 1 },
      }
    );
    return { ok: true, backend: 'mongodb', expiresAt: expiresAtDate };
  } catch (error) {
    console.error('MongoDB failed storing fallback OTP:', error?.name || 'Error');
    return { ok: false, status: 'UNAVAILABLE' };
  }
};

const verifyAndConsumeOtp = async ({
  user,
  userModel,
  identifier,
  otp,
  hmacSecret,
  deps = defaultDeps,
}) => {
  const nowMs = deps.now();
  const nowDate = new Date(nowMs);
  const backend = user?.otpBackend;

  if (!backend) {
    return { ok: false, status: 'NOT_FOUND' };
  }

  const expectedDigest = computeOtpDigest(identifier, otp, hmacSecret);

  // Enforce backend consistency: Redis-issued OTPs MUST verify against Redis.
  if (backend === 'redis') {
    if (!deps.checkRedisReady()) {
      return { ok: false, status: 'UNAVAILABLE' };
    }
    const redis = deps.getClient();
    if (!redis) {
      return { ok: false, status: 'UNAVAILABLE' };
    }

    const identifierHash = computeIdentifierHash(identifier, hmacSecret);
    const { sessionKey } = buildRedisKeys(identifierHash);

    try {
      const outcome = await redis.eval(VERIFY_OTP_LUA, {
        keys: [sessionKey],
        arguments: [expectedDigest, String(nowMs), String(OTP_MAX_ATTEMPTS)],
      });

      if (outcome === 'OK') {
        await userModel.findOneAndUpdate(
          { _id: user._id },
          {
            $unset: { otpBackend: 1, otp: 1, otpExpiry: 1 },
            $set: { otpAttempts: 0, isGhost: false },
          }
        );
        return { ok: true, status: 'OK', backend: 'redis' };
      }

      if (outcome === 'EXPIRED' || outcome === 'NOT_FOUND') {
        await userModel.findOneAndUpdate(
          { _id: user._id, otpBackend: 'redis' },
          { $unset: { otpBackend: 1 } }
        );
      }

      return { ok: false, status: outcome, backend: 'redis' };
    } catch (error) {
      console.error('Redis error during OTP verification:', error?.name || 'Error');
      // Never silently switch a Redis-issued OTP to MongoDB.
      return { ok: false, status: 'UNAVAILABLE' };
    }
  }

  // MongoDB fallback backend verification (atomic consume + atomic attempt counter).
  if (backend === 'mongodb') {
    try {
      const consumed = await userModel.findOneAndUpdate(
        {
          _id: user._id,
          otpBackend: 'mongodb',
          otp: expectedDigest,
          otpExpiry: { $gt: nowDate },
          $or: [
            { otpAttempts: { $exists: false } },
            { otpAttempts: { $lt: OTP_MAX_ATTEMPTS } },
          ],
        },
        {
          $unset: { otp: 1, otpExpiry: 1, otpBackend: 1 },
          $set: { otpAttempts: 0, isGhost: false },
        },
        { new: true }
      );

      if (consumed) {
        return { ok: true, status: 'OK', backend: 'mongodb' };
      }

      // Check current MongoDB state and atomically increment failed attempts if valid window.
      const current = await userModel.findOne({ _id: user._id, otpBackend: 'mongodb' });
      if (!current || !current.otp) {
        return { ok: false, status: 'NOT_FOUND', backend: 'mongodb' };
      }
      if (!current.otpExpiry || new Date(current.otpExpiry).getTime() <= nowMs) {
        await userModel.findOneAndUpdate(
          { _id: user._id, otpBackend: 'mongodb' },
          { $unset: { otp: 1, otpExpiry: 1, otpBackend: 1 }, $set: { otpAttempts: 0 } }
        );
        return { ok: false, status: 'EXPIRED', backend: 'mongodb' };
      }
      if ((current.otpAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
        return { ok: false, status: 'LOCKED', backend: 'mongodb' };
      }

      const bumped = await userModel.findOneAndUpdate(
        {
          _id: user._id,
          otpBackend: 'mongodb',
          otpExpiry: { $gt: nowDate },
          $or: [
            { otpAttempts: { $exists: false } },
            { otpAttempts: { $lt: OTP_MAX_ATTEMPTS } },
          ],
        },
        { $inc: { otpAttempts: 1 } },
        { new: true }
      );

      if (bumped && (bumped.otpAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
        return { ok: false, status: 'LOCKED', backend: 'mongodb' };
      }

      return { ok: false, status: 'INVALID', backend: 'mongodb' };
    } catch (error) {
      console.error('MongoDB error during OTP verification:', error?.name || 'Error');
      return { ok: false, status: 'UNAVAILABLE' };
    }
  }

  return { ok: false, status: 'NOT_FOUND' };
};

export {
  OTP_EXPIRY_MS,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_ISSUES_PER_WINDOW,
  OTP_RATE_WINDOW_MS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_RESEND_LOCK_MS,
  RELEASE_LOCK_LUA,
  STORE_OTP_LUA,
  VERIFY_OTP_LUA,
  acquireOtpIssueSlot,
  buildRedisKeys,
  computeIdentifierHash,
  computeOtpDigest,
  releaseOtpIssueSlot,
  storeIssuedOtp,
  verifyAndConsumeOtp,
};
