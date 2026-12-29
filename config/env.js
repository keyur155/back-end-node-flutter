const VALID_NODE_ENVS = Object.freeze(['development', 'staging', 'production', 'test']);
const VALID_LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error', 'silent']);
const VALID_LOG_FORMATS = Object.freeze(['pretty', 'json']);
const DEFAULT_DEV_CORS_ORIGINS = Object.freeze([
  'http://localhost:8200',
  'http://127.0.0.1:8200',
]);

class EnvValidationError extends Error {
  constructor(errors, warnings = []) {
    super(`Environment configuration error:\n- ${errors.join('\n- ')}`);
    this.name = 'EnvValidationError';
    this.errors = errors;
    this.warnings = warnings;
  }
}

const trimOrEmpty = (value) => (typeof value === 'string' ? value.trim() : '');

const parseBoolean = (rawValue, defaultValue, name, errors) => {
  const value = trimOrEmpty(rawValue).toLowerCase();
  if (!value) {
    return defaultValue;
  }
  if (['true', '1', 'yes'].includes(value)) {
    return true;
  }
  if (['false', '0', 'no'].includes(value)) {
    return false;
  }
  errors.push(`${name} must be a boolean value (true or false)`);
  return defaultValue;
};

const parseIntegerInRange = (rawValue, defaultValue, min, max, name, errors) => {
  const value = trimOrEmpty(rawValue);
  if (!value) {
    return defaultValue;
  }
  if (!/^\d+$/.test(value)) {
    errors.push(`${name} must be an integer between ${min} and ${max}`);
    return defaultValue;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    errors.push(`${name} must be an integer between ${min} and ${max}`);
    return defaultValue;
  }
  return parsed;
};

const parseTrustProxy = (rawValue, defaultValue, errors, warnings, isDeployedEnv) => {
  const value = trimOrEmpty(rawValue).toLowerCase();
  if (!value) {
    return defaultValue;
  }
  if (value === 'false' || value === '0') {
    return false;
  }
  if (value === 'true') {
    if (isDeployedEnv) {
      warnings.push('TRUST_PROXY is set to true; prefer an explicit hop count (e.g. 1) behind Nginx');
    }
    return true;
  }
  if (/^\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  errors.push('TRUST_PROXY must be false, true, or a non-negative integer hop count (e.g. 1)');
  return defaultValue;
};

const isValidHttpUrl = (value, { requireHttps = false } = {}) => {
  try {
    const parsed = new URL(value);
    if (requireHttps) {
      return parsed.protocol === 'https:';
    }
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

const parseCorsOrigins = (rawValue, isDeployedEnv, errors, warnings) => {
  const value = trimOrEmpty(rawValue);
  if (!value) {
    if (isDeployedEnv) {
      warnings.push('CORS_ORIGINS is not set; cross-origin browser requests will be blocked');
      return Object.freeze([]);
    }
    return DEFAULT_DEV_CORS_ORIGINS;
  }

  const origins = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  const validOrigins = [];
  for (const origin of origins) {
    if (origin === '*') {
      errors.push('CORS_ORIGINS must not contain wildcard "*" when credentials are enabled');
      continue;
    }
    if (!isValidHttpUrl(origin)) {
      errors.push('CORS_ORIGINS contains an invalid origin URL (must use http:// or https://)');
      continue;
    }
    const parsed = new URL(origin);
    validOrigins.push(parsed.origin);
  }

  return Object.freeze([...new Set(validOrigins)]);
};

const validateFeatureGroup = ({
  groupName,
  fields,
  required,
  errors,
  warnings,
}) => {
  const missing = fields.filter((field) => !field.value).map((field) => field.name);
  if (missing.length === 0) {
    return;
  }

  if (required) {
    for (const name of missing) {
      errors.push(`${name} is required in this environment (${groupName})`);
    }
    return;
  }

  const anyProvided = missing.length < fields.length;
  if (anyProvided) {
    errors.push(
      `${groupName} configuration is incomplete; missing: ${missing.join(', ')}`
    );
  } else {
    warnings.push(
      `${groupName} configuration is not set (${missing.join(', ')}); related features will not work`
    );
  }
};

const loadEnv = (source = process.env) => {
  const errors = [];
  const warnings = [];

  const nodeEnv = trimOrEmpty(source.NODE_ENV) || 'development';
  if (!VALID_NODE_ENVS.includes(nodeEnv)) {
    errors.push(`NODE_ENV must be one of: ${VALID_NODE_ENVS.join(', ')}`);
  }

  const isDeployedEnv = nodeEnv === 'production' || nodeEnv === 'staging';
  const logLevel = trimOrEmpty(source.LOG_LEVEL).toLowerCase() || (nodeEnv === 'test' ? 'error' : 'info');
  if (!VALID_LOG_LEVELS.includes(logLevel)) {
    errors.push(`LOG_LEVEL must be one of: ${VALID_LOG_LEVELS.join(', ')}`);
  }
  const logFormat =
    trimOrEmpty(source.LOG_FORMAT).toLowerCase() || (isDeployedEnv ? 'json' : 'pretty');
  if (!VALID_LOG_FORMATS.includes(logFormat)) {
    errors.push(`LOG_FORMAT must be one of: ${VALID_LOG_FORMATS.join(', ')}`);
  }
  const host = trimOrEmpty(source.HOST) || '127.0.0.1';
  const port = parseIntegerInRange(source.PORT, 3000, 1, 65535, 'PORT', errors);
  const shutdownTimeoutMs = parseIntegerInRange(
    source.SHUTDOWN_TIMEOUT_MS,
    10000,
    1000,
    60000,
    'SHUTDOWN_TIMEOUT_MS',
    errors
  );
  const trustProxy = parseTrustProxy(
    source.TRUST_PROXY,
    isDeployedEnv ? 1 : false,
    errors,
    warnings,
    isDeployedEnv
  );
  const corsOrigins = parseCorsOrigins(source.CORS_ORIGINS, isDeployedEnv, errors, warnings);

  // Database (always required)
  const mongoUri = trimOrEmpty(source.MONGODB_URI);
  if (!mongoUri) {
    errors.push('MONGODB_URI is required');
  } else if (!mongoUri.startsWith('mongodb://') && !mongoUri.startsWith('mongodb+srv://')) {
    errors.push('MONGODB_URI must start with mongodb:// or mongodb+srv://');
  }
  const mongoMaxPoolSize = parseIntegerInRange(
    source.MONGODB_MAX_POOL_SIZE,
    10,
    1,
    100,
    'MONGODB_MAX_POOL_SIZE',
    errors
  );
  const mongoMinPoolSize = parseIntegerInRange(
    source.MONGODB_MIN_POOL_SIZE,
    0,
    0,
    100,
    'MONGODB_MIN_POOL_SIZE',
    errors
  );
  if (mongoMinPoolSize > mongoMaxPoolSize) {
    errors.push('MONGODB_MIN_POOL_SIZE must be less than or equal to MONGODB_MAX_POOL_SIZE');
  }
  const mongoServerSelectionTimeoutMs = parseIntegerInRange(
    source.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    5000,
    1000,
    60000,
    'MONGODB_SERVER_SELECTION_TIMEOUT_MS',
    errors
  );
  const mongoSocketTimeoutMs = parseIntegerInRange(
    source.MONGODB_SOCKET_TIMEOUT_MS,
    45000,
    1000,
    120000,
    'MONGODB_SOCKET_TIMEOUT_MS',
    errors
  );
  const mongoConnectTimeoutMs = parseIntegerInRange(
    source.MONGODB_CONNECT_TIMEOUT_MS,
    10000,
    1000,
    60000,
    'MONGODB_CONNECT_TIMEOUT_MS',
    errors
  );

  // Authentication (always required)
  const jwtSecret = trimOrEmpty(source.JWT_SECRET);
  if (!jwtSecret) {
    errors.push('JWT_SECRET is required');
  } else if (isDeployedEnv && jwtSecret.length < 32) {
    errors.push('JWT_SECRET must be at least 32 characters long in staging/production');
  } else if (!isDeployedEnv && jwtSecret.length < 32) {
    warnings.push('JWT_SECRET is shorter than 32 characters; use a strong random secret in production');
  }

  // Dedicated OTP HMAC secret (must never reuse JWT_SECRET)
  const otpHmacSecret = trimOrEmpty(source.OTP_HMAC_SECRET);
  if (!otpHmacSecret) {
    if (isDeployedEnv) {
      errors.push('OTP_HMAC_SECRET is required in staging/production');
    } else {
      warnings.push('OTP_HMAC_SECRET is not set; OTP issuance and verification will fail closed');
    }
  } else {
    if (jwtSecret && otpHmacSecret === jwtSecret) {
      errors.push('OTP_HMAC_SECRET must be different from JWT_SECRET');
    }
    if (isDeployedEnv && otpHmacSecret.length < 32) {
      errors.push('OTP_HMAC_SECRET must be at least 32 characters long in staging/production');
    } else if (!isDeployedEnv && otpHmacSecret.length < 32) {
      warnings.push('OTP_HMAC_SECRET is shorter than 32 characters; use a strong random secret in production');
    }
  }

  // Redis (required in deployed environments unless explicitly disabled)
  const redisHost = trimOrEmpty(source.REDIS_HOST);
  const redisEnabled = parseBoolean(
    source.REDIS_ENABLED,
    isDeployedEnv ? true : Boolean(redisHost),
    'REDIS_ENABLED',
    errors
  );
  const redisPort = parseIntegerInRange(
    source.REDIS_PORT,
    6379,
    1,
    65535,
    'REDIS_PORT',
    errors
  );
  const redisPassword = trimOrEmpty(source.REDIS_PASSWORD);
  const redisUsername = trimOrEmpty(source.REDIS_USERNAME) || 'default';
  const redisConnectTimeoutMs = parseIntegerInRange(
    source.REDIS_CONNECT_TIMEOUT_MS,
    5000,
    1000,
    30000,
    'REDIS_CONNECT_TIMEOUT_MS',
    errors
  );
  const redisMaxRetries = parseIntegerInRange(
    source.REDIS_MAX_RETRIES,
    5,
    0,
    20,
    'REDIS_MAX_RETRIES',
    errors
  );

  if (redisEnabled) {
    if (!redisHost) {
      errors.push('REDIS_HOST is required when Redis is enabled');
    }
    if (isDeployedEnv && !redisPassword) {
      errors.push('REDIS_PASSWORD is required when Redis is enabled in staging/production');
    } else if (!isDeployedEnv && !redisPassword) {
      warnings.push('REDIS_PASSWORD is not set; ensure local Redis allows unauthenticated access');
    }
  }

  // Cloudinary (media upload feature)
  const cloudinaryCloudName = trimOrEmpty(source.CLOUDINARY_CLOUD_NAME);
  const cloudinaryApiKey = trimOrEmpty(source.CLOUDINARY_API_KEY);
  const cloudinaryApiSecret = trimOrEmpty(source.CLOUDINARY_API_SECRET);
  validateFeatureGroup({
    groupName: 'Cloudinary',
    required: isDeployedEnv,
    errors,
    warnings,
    fields: [
      { name: 'CLOUDINARY_CLOUD_NAME', value: cloudinaryCloudName },
      { name: 'CLOUDINARY_API_KEY', value: cloudinaryApiKey },
      { name: 'CLOUDINARY_API_SECRET', value: cloudinaryApiSecret },
    ],
  });

  // MSG91 (SMS OTP feature)
  const msg91AuthKey = trimOrEmpty(source.MSG91_AUTH_KEY);
  const msg91SenderId = trimOrEmpty(source.MSG91_SENDER_ID);
  const msg91Url = trimOrEmpty(source.MSG91_URL);
  validateFeatureGroup({
    groupName: 'MSG91',
    required: isDeployedEnv,
    errors,
    warnings,
    fields: [
      { name: 'MSG91_AUTH_KEY', value: msg91AuthKey },
      { name: 'MSG91_SENDER_ID', value: msg91SenderId },
      { name: 'MSG91_URL', value: msg91Url },
    ],
  });
  if (msg91Url && !isValidHttpUrl(msg91Url, { requireHttps: isDeployedEnv })) {
    errors.push(
      isDeployedEnv
        ? 'MSG91_URL must be a valid https:// URL in staging/production'
        : 'MSG91_URL must be a valid http:// or https:// URL'
    );
  }

  // Email OTP (Nodemailer feature)
  const emailUser = trimOrEmpty(source.EMAIL_USER);
  const emailPassword = trimOrEmpty(source.EMAIL_PASSWORD);
  validateFeatureGroup({
    groupName: 'Email',
    required: isDeployedEnv,
    errors,
    warnings,
    fields: [
      { name: 'EMAIL_USER', value: emailUser },
      { name: 'EMAIL_PASSWORD', value: emailPassword },
    ],
  });

  // Google Play reviewer login (disabled unless explicitly enabled AND fully configured)
  const reviewLoginEnabled = parseBoolean(
    source.GOOGLE_PLAY_REVIEW_LOGIN_ENABLED,
    false,
    'GOOGLE_PLAY_REVIEW_LOGIN_ENABLED',
    errors
  );
  const reviewLoginPhone = trimOrEmpty(source.GOOGLE_PLAY_REVIEW_PHONE);
  const reviewLoginOtp = trimOrEmpty(source.GOOGLE_PLAY_REVIEW_OTP);
  if (reviewLoginEnabled) {
    if (!reviewLoginPhone) {
      errors.push('GOOGLE_PLAY_REVIEW_PHONE is required when GOOGLE_PLAY_REVIEW_LOGIN_ENABLED is true');
    } else if (!/^\d{7,15}$/.test(reviewLoginPhone)) {
      errors.push('GOOGLE_PLAY_REVIEW_PHONE must contain 7 to 15 digits');
    }
    if (!reviewLoginOtp) {
      errors.push('GOOGLE_PLAY_REVIEW_OTP is required when GOOGLE_PLAY_REVIEW_LOGIN_ENABLED is true');
    } else if (!/^\d{4,8}$/.test(reviewLoginOtp)) {
      errors.push('GOOGLE_PLAY_REVIEW_OTP must contain 4 to 8 digits');
    }
  } else if (reviewLoginPhone || reviewLoginOtp) {
    warnings.push(
      'GOOGLE_PLAY_REVIEW_PHONE/OTP set while GOOGLE_PLAY_REVIEW_LOGIN_ENABLED is false; reviewer login remains disabled'
    );
  }

  // External PHP API (optional; used by admin machine endpoints)
  const rawPhpApiBaseUrl = trimOrEmpty(source.PHP_API_BASE_URL);
  let phpApiBaseUrl = '';
  if (rawPhpApiBaseUrl) {
    if (!isValidHttpUrl(rawPhpApiBaseUrl, { requireHttps: isDeployedEnv })) {
      errors.push(
        isDeployedEnv
          ? 'PHP_API_BASE_URL must be a valid https:// URL in staging/production'
          : 'PHP_API_BASE_URL must be a valid http:// or https:// URL'
      );
    } else {
      phpApiBaseUrl = rawPhpApiBaseUrl.replace(/\/+$/, '');
    }
  } else if (isDeployedEnv) {
    warnings.push('PHP_API_BASE_URL is not set; admin machine endpoints require it');
  }

  if (errors.length > 0) {
    throw new EnvValidationError(errors, warnings);
  }

  return Object.freeze({
    nodeEnv,
    isProduction: nodeEnv === 'production',
    isStaging: nodeEnv === 'staging',
    isDevelopment: nodeEnv === 'development',
    isTest: nodeEnv === 'test',
    host,
    port,
    trustProxy,
    corsOrigins,
    shutdownTimeoutMs,
    logging: Object.freeze({
      level: logLevel,
      format: logFormat,
    }),
    mongo: Object.freeze({
      uri: mongoUri,
      maxPoolSize: mongoMaxPoolSize,
      minPoolSize: mongoMinPoolSize,
      serverSelectionTimeoutMS: mongoServerSelectionTimeoutMs,
      socketTimeoutMS: mongoSocketTimeoutMs,
      connectTimeoutMS: mongoConnectTimeoutMs,
    }),
    jwt: Object.freeze({
      secret: jwtSecret,
    }),
    otp: Object.freeze({
      hmacSecret: otpHmacSecret,
    }),
    redis: Object.freeze({
      enabled: redisEnabled,
      username: redisUsername,
      host: redisHost,
      port: redisPort,
      password: redisPassword,
      connectTimeoutMs: redisConnectTimeoutMs,
      maxRetries: redisMaxRetries,
    }),
    cloudinary: Object.freeze({
      cloudName: cloudinaryCloudName,
      apiKey: cloudinaryApiKey,
      apiSecret: cloudinaryApiSecret,
    }),
    msg91: Object.freeze({
      authKey: msg91AuthKey,
      senderId: msg91SenderId,
      url: msg91Url,
    }),
    email: Object.freeze({
      user: emailUser,
      password: emailPassword,
    }),
    phpApi: Object.freeze({
      baseUrl: phpApiBaseUrl,
    }),
    googlePlayReview: Object.freeze({
      enabled: Boolean(reviewLoginEnabled && reviewLoginPhone && reviewLoginOtp),
      phone: reviewLoginEnabled ? reviewLoginPhone : '',
      otp: reviewLoginEnabled ? reviewLoginOtp : '',
    }),
    warnings: Object.freeze(warnings),
  });
};

let cachedEnv = null;

const getEnv = () => {
  if (!cachedEnv) {
    cachedEnv = loadEnv(process.env);
  }
  return cachedEnv;
};

const resetEnvCache = () => {
  cachedEnv = null;
};

export {
  DEFAULT_DEV_CORS_ORIGINS,
  EnvValidationError,
  VALID_NODE_ENVS,
  getEnv,
  loadEnv,
  resetEnvCache,
};
