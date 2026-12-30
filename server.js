import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { loadEnv } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './reward_app/config/database.js';
import { disconnectRedis, initRedis } from './reward_app/Services/redisService.js';
import { createLogger } from './reward_app/utils/logger.js';
import { createApp } from './app.js';

const closeHttpServer = (server) =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });

const createShutdownHandler = ({
  server,
  shutdownTimeoutMs,
  closeRedis = disconnectRedis,
  closeDatabase = disconnectDatabase,
  exit = (code) => process.exit(code),
}) => {
  let isShuttingDown = false;

  return async (signal) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    console.info(`Received ${signal}. Starting graceful shutdown...`);

    const forceExitTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out; forcing process exit');
      exit(1);
    }, shutdownTimeoutMs);
    forceExitTimer.unref?.();

    let hasError = false;

    try {
      await closeHttpServer(server);
      console.info('HTTP server closed cleanly');
    } catch (error) {
      hasError = true;
      console.error('Error while closing HTTP server:', error?.message || 'Unknown error');
    }

    try {
      await closeRedis();
      console.info('Redis shutdown complete');
    } catch (error) {
      hasError = true;
      console.error('Error while closing Redis:', error?.message || 'Unknown error');
    }

    // Always attempt MongoDB shutdown even if HTTP or Redis shutdown failed.
    try {
      await closeDatabase();
      console.info('MongoDB connection closed cleanly');
    } catch (error) {
      hasError = true;
      console.error('Error while closing MongoDB:', error?.message || 'Unknown error');
    }

    clearTimeout(forceExitTimer);
    exit(hasError ? 1 : 0);
  };
};

const registerShutdownHandlers = (server, shutdownTimeoutMs) => {
  const shutdown = createShutdownHandler({ server, shutdownTimeoutMs });
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return shutdown;
};

const listen = (server, port, host) =>
  new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

const applyServerLimits = (server) => {
  server.requestTimeout = 30000;
  server.headersTimeout = 35000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 100;
  return server;
};

const startServer = async () => {
  const env = loadEnv(process.env);
  const log = createLogger(env.logging);

  for (const warning of env.warnings) {
    log.warn('config_warning', { detail: warning });
  }

  await connectDatabase(env.mongo);
  await initRedis(env.redis, {
  required: env.nodeEnv === 'production' && env.redis.enabled,
});

  const app = createApp({ ...env, logger: log });
  const server = applyServerLimits(http.createServer(app));

  await listen(server, env.port, env.host);
  log.info('server_started', {
    host: env.host,
    port: env.port,
    nodeEnv: env.nodeEnv,
  });

  registerShutdownHandlers(server, env.shutdownTimeoutMs);
  return server;
};

import { fileURLToPath } from 'node:url';

// const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
const executedFile = process.env.pm_exec_path || process.argv[1];
const isMain =
  executedFile &&
  fileURLToPath(import.meta.url) === path.resolve(executedFile);
if (isMain) {
  startServer().catch(async (error) => {
    if (error?.name === 'EnvValidationError') {
      console.error(error.message);
    } else {
      console.error('Failed to start server:', error?.message || 'Unknown startup error');
    }

    try {
      await disconnectRedis();
    } catch {
      // Best-effort cleanup on startup failure.
    }
    try {
      await disconnectDatabase();
    } catch {
      // Best-effort cleanup on startup failure.
    }

    process.exitCode = 1;
  });
}

export { applyServerLimits, createShutdownHandler, startServer };
