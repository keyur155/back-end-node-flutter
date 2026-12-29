const LOG_LEVELS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
});

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /^(authorization|cookie|set-cookie|password|passwd|pwd|otp|token|access_?token|refresh_?token|id_?token|jwt|secret|api_?key|api_?secret|authkey|private_?key|connection_?string|mongodb_?uri|redis_?password|email_?password|hmac_?secret|client_?secret)$/i;

const SENSITIVE_QUERY_KEY_PATTERN =
  /^(token|otp|password|passwd|secret|authkey|api_?key|key|phone|phoneNumber|email|authorization|cookie)$/i;

const scrubString = (value) => {
  if (typeof value !== 'string') {
    return value;
  }
  return value
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, `Bearer ${REDACTED}`)
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, `[redacted-mongodb-uri]`)
    .replace(/redis(s)?:\/\/\S+/gi, `[redacted-redis-uri]`);
};

const redactValue = (value, seen = new WeakSet(), depth = 0) => {
  if (depth > 6) {
    return '[Truncated]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return scrubString(value);
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubString(value.message),
      ...(value.code !== undefined && { code: value.code }),
    };
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen, depth + 1));
  }

  const output = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = REDACTED;
    } else {
      output[key] = redactValue(entry, seen, depth + 1);
    }
  }
  return output;
};

const redactUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl) {
    return '/';
  }
  const qIndex = rawUrl.indexOf('?');
  if (qIndex === -1) {
    return rawUrl;
  }
  const pathname = rawUrl.slice(0, qIndex);
  const queryString = rawUrl.slice(qIndex + 1);
  try {
    const params = new URLSearchParams(queryString);
    for (const key of [...params.keys()]) {
      if (SENSITIVE_QUERY_KEY_PATTERN.test(key)) {
        params.set(key, REDACTED);
      }
    }
    const serialized = params.toString();
    return serialized ? `${pathname}?${serialized}` : pathname;
  } catch {
    return pathname;
  }
};

const formatDevLine = (entry) => {
  const { time, level, msg, ...rest } = entry;
  const metaKeys = Object.keys(rest);
  const meta = metaKeys.length > 0 ? ` ${JSON.stringify(rest)}` : '';
  return `${time} ${level.toUpperCase()} ${msg}${meta}`;
};

const createLogger = ({
  level = process.env.LOG_LEVEL || 'info',
  format = process.env.LOG_FORMAT ||
    (process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'staging'
      ? 'json'
      : 'pretty'),
  write = (line, isError) => {
    const stream = isError ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
  },
} = {}) => {
  const normalizedLevel = Object.hasOwn(LOG_LEVELS, level) ? level : 'info';
  const minPriority = LOG_LEVELS[normalizedLevel];
  const useJson = format === 'json';

  const emit = (msgLevel, message, metadata) => {
    const priority = LOG_LEVELS[msgLevel];
    if (priority < minPriority || minPriority === LOG_LEVELS.silent) {
      return;
    }

    const safeMeta =
      metadata && typeof metadata === 'object' ? redactValue(metadata) : undefined;
    const entry = {
      time: new Date().toISOString(),
      level: msgLevel,
      msg: scrubString(String(message)),
      ...(safeMeta && typeof safeMeta === 'object' ? safeMeta : {}),
    };

    const line = useJson ? JSON.stringify(entry) : formatDevLine(entry);
    write(line, priority >= LOG_LEVELS.error);
  };

  return Object.freeze({
    level: normalizedLevel,
    format: useJson ? 'json' : 'pretty',
    debug: (message, metadata) => emit('debug', message, metadata),
    info: (message, metadata) => emit('info', message, metadata),
    warn: (message, metadata) => emit('warn', message, metadata),
    error: (message, metadata) => emit('error', message, metadata),
    child: (bindings = {}) => {
      const safeBindings = redactValue(bindings);
      return Object.freeze({
        debug: (msg, meta) => emit('debug', msg, { ...safeBindings, ...(meta || {}) }),
        info: (msg, meta) => emit('info', msg, { ...safeBindings, ...(meta || {}) }),
        warn: (msg, meta) => emit('warn', msg, { ...safeBindings, ...(meta || {}) }),
        error: (msg, meta) => emit('error', msg, { ...safeBindings, ...(meta || {}) }),
      });
    },
  });
};

const logger = createLogger();

export {
  LOG_LEVELS,
  REDACTED,
  createLogger,
  logger,
  redactUrl,
  redactValue,
  scrubString,
};
export default logger;
