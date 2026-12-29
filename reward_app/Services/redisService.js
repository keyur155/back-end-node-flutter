import { createClient } from 'redis';

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_QUIT_TIMEOUT_MS = 3000;
const MAX_RETRY_DELAY_MS = 3000;

let client = null;
let connectPromise = null;
let redisEnabled = false;
let state = 'idle';
let lastWarningAt = 0;

const WARN_THROTTLE_MS = 10000;

const logThrottledWarning = (message) => {
  const now = Date.now();
  if (now - lastWarningAt >= WARN_THROTTLE_MS) {
    lastWarningAt = now;
    console.warn(message);
  }
};

const formatSafeRedisError = (error) => {
  if (!error) {
    return 'Unknown Redis error';
  }
  const parts = [];
  if (error.name) {
    parts.push(error.name);
  }
  if (error.code) {
    parts.push(`code=${error.code}`);
  }
  if (error.message) {
    parts.push(error.message.replace(/redis(s)?:\/\/\S+/gi, '[redacted-redis-url]'));
  }
  return parts.length > 0 ? parts.join(' - ') : 'Redis operation failed';
};

const createReconnectStrategy = (maxRetries) => (retries) => {
  if (retries >= maxRetries) {
    return new Error(`Redis retry limit (${maxRetries}) reached`);
  }
  return Math.min(100 * 2 ** retries, MAX_RETRY_DELAY_MS);
};

const forceCloseClient = async (targetClient) => {
  if (!targetClient) {
    return;
  }
  try {
    if (typeof targetClient.destroy === 'function' && targetClient.isOpen) {
      targetClient.destroy();
    } else if (typeof targetClient.disconnect === 'function' && targetClient.isOpen) {
      await targetClient.disconnect();
    }
  } catch {
    // Ignore cleanup errors when tearing down a failed/half-open client.
  }
};

const isRedisReady = () => Boolean(client && client.isReady);

const getRedisClient = () => (isRedisReady() ? client : null);

const getRedisStatus = () =>
  Object.freeze({
    enabled: redisEnabled,
    state,
    ready: isRedisReady(),
  });

const initRedis = async (
  redisConfig = {},
  {
    required = false,
    clientFactory = createClient,
  } = {}
) => {
  redisEnabled = Boolean(redisConfig?.enabled);

  if (!redisEnabled) {
    state = 'disabled';
    console.info('Redis disabled by configuration');
    return null;
  }

  if (client && client.isReady) {
    state = 'ready';
    return client;
  }

  if (connectPromise) {
    return connectPromise;
  }

  const host = (redisConfig.host ?? '').trim();
  const port = redisConfig.port ?? 6379;
  const connectTimeoutMs = redisConfig.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const maxRetries = redisConfig.maxRetries ?? DEFAULT_MAX_RETRIES;

  if (!host) {
    state = 'degraded';
    const message = 'Redis is enabled but REDIS_HOST is missing';
    if (required) {
      throw new Error(message);
    }
    console.warn(`${message}; continuing without cache`);
    return null;
  }

  state = 'connecting';

  const newClient = clientFactory({
    username: redisConfig.username || 'default',
    ...(redisConfig.password ? { password: redisConfig.password } : {}),
    socket: {
      host,
      port,
      connectTimeout: connectTimeoutMs,
      reconnectStrategy: createReconnectStrategy(maxRetries),
    },
  });

  newClient.on('ready', () => {
    state = 'ready';
    console.info('Connected to Redis');
  });

  newClient.on('reconnecting', () => {
    state = 'reconnecting';
    logThrottledWarning('Redis reconnecting...');
  });

  newClient.on('end', () => {
    if (state !== 'disabled' && state !== 'degraded') {
      state = 'closed';
    }
  });

  newClient.on('error', (error) => {
    logThrottledWarning(`Redis client error: ${formatSafeRedisError(error)}`);
  });

  client = newClient;

  connectPromise = newClient
    .connect()
    .then(() => {
      state = 'ready';
      return newClient;
    })
    .catch(async (error) => {
      state = 'degraded';
      client = null;
      await forceCloseClient(newClient);

      const safeMessage = formatSafeRedisError(error);
      if (required) {
        throw new Error(`Failed to connect to Redis: ${safeMessage}`);
      }
      console.warn(`Redis unavailable at startup (${safeMessage}); continuing without cache`);
      return null;
    })
    .finally(() => {
      connectPromise = null;
    });

  return connectPromise;
};

const disconnectRedis = async ({ quitTimeoutMs = DEFAULT_QUIT_TIMEOUT_MS } = {}) => {
  connectPromise = null;
  const activeClient = client;
  client = null;

  if (!activeClient) {
    if (redisEnabled) {
      state = 'closed';
    }
    return;
  }

  if (!activeClient.isOpen) {
    state = 'closed';
    return;
  }

  let timeoutId;
  try {
    await Promise.race([
      activeClient.quit(),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('Redis quit timed out'));
        }, quitTimeoutMs);
        timeoutId.unref?.();
      }),
    ]);
  } catch (error) {
    console.warn(`Redis graceful quit failed (${formatSafeRedisError(error)}); forcing disconnect`);
    await forceCloseClient(activeClient);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    state = 'closed';
  }
};

// Optional cache read helper: never crashes caller when Redis is unavailable.
const safeGet = async (key) => {
  if (!isRedisReady()) {
    return null;
  }
  try {
    return await client.get(key);
  } catch (error) {
    logThrottledWarning(`Redis GET failed for cache read: ${formatSafeRedisError(error)}`);
    return null;
  }
};

// Optional cache write helper: never crashes caller when Redis is unavailable.
const safeSet = async (key, value, options) => {
  if (!isRedisReady()) {
    return false;
  }
  try {
    if (options) {
      await client.set(key, value, options);
    } else {
      await client.set(key, value);
    }
    return true;
  } catch (error) {
    logThrottledWarning(`Redis SET failed for cache write: ${formatSafeRedisError(error)}`);
    return false;
  }
};

// Preserved verbatim from legacy implementation to keep cache key format unchanged.
function generateKey(req) {
  const baseUrl = req.path.replace(/^\/+|\/+$/g, '').replace(/\//g, ':');
  const params = req.query;
  const sortedParams = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');

  return sortedParams ? `${baseUrl}:${sortedParams}` : baseUrl;
}

// Deletes Redis keys matching a pattern; never reports failures or skips as successful.
async function deleteKeysByPattern(pattern) {
  if (!isRedisReady()) {
    console.warn(`Redis unavailable; cache invalidation skipped for pattern: ${pattern}`);
    return { success: false, deleted: 0, skipped: true, error: false };
  }

  try {
    const keysToDelete = [];

    for await (const key of client.scanIterator({
      MATCH: pattern,
      COUNT: 100,
    })) {
      if (Array.isArray(key)) {
        keysToDelete.push(...key);
      } else if (key) {
        keysToDelete.push(key);
      }
    }

    if (keysToDelete.length > 0) {
      await client.del(keysToDelete);
    }

    return { success: true, deleted: keysToDelete.length, skipped: false, error: false };
  } catch (error) {
    console.error(
      `Redis cache invalidation failed for pattern "${pattern}": ${formatSafeRedisError(error)}`
    );
    return { success: false, deleted: 0, skipped: false, error: true };
  }
}

// Reset helper strictly for unit tests.
const resetRedisStateForTest = () => {
  client = null;
  connectPromise = null;
  redisEnabled = false;
  state = 'idle';
  lastWarningAt = 0;
};

const redisService = {
  get redisClient() {
    return client;
  },
  getRedisClient,
  initRedis,
  disconnectRedis,
  isRedisReady,
  getRedisStatus,
  safeGet,
  safeSet,
  generateKey,
  deleteKeysByPattern,
};

export {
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
};
export default redisService;
