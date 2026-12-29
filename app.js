import express from 'express';
import cors from 'cors';
import { DEFAULT_DEV_CORS_ORIGINS } from './config/env.js';
import { securityHeaders } from './reward_app/middlewares/securityHeaders.js';
import {
  preventParameterPollution,
  rejectNoSqlInjection,
} from './reward_app/middlewares/requestSanitizer.js';
import { generalApiRateLimiter } from './reward_app/middlewares/otpRateLimiter.js';
import { createRequestLogger } from './reward_app/middlewares/requestLogger.js';
import { createLogger, logger as defaultLogger } from './reward_app/utils/logger.js';
import { notFound } from './reward_app/middlewares/notFound.js';
import { errorHandler } from './reward_app/middlewares/errorHandler.js';
import { createHealthRouter } from './reward_app/routes/health.route.js';
import authRouter from './reward_app/routes/AuthRouter.js';
import homeRouter from './reward_app/routes/HomeRouter.js';
import adminRouter from './reward_app/routes/admin.route.js';
import voucherRouter from './reward_app/routes/vouchers.route.js';
import coinsRouter from './reward_app/routes/coins.route.js';
import orderRouter from './reward_app/routes/order.route.js';

const DEFAULT_BODY_LIMIT = '100kb';

const buildCorsOptions = (corsOrigins) => {
  const allowedOrigins = new Set(corsOrigins);

  return {
    origin(origin, callback) {
      // Allow non-browser clients (e.g. mobile app, curl, server-to-server) without an Origin header.
      if (!origin || allowedOrigins.has(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Origin', 'X-Requested-With', 'Content-Type', 'Accept', 'Authorization'],
    optionsSuccessStatus: 200,
  };
};

const createApp = (config = {}) => {
  const app = express();

  const trustProxy = config.trustProxy ?? false;
  const corsOrigins = config.corsOrigins ?? DEFAULT_DEV_CORS_ORIGINS;
  const bodyLimit = config.bodyLimit ?? DEFAULT_BODY_LIMIT;
  const enableHsts = Boolean(config.isProduction || config.isStaging);
  const apiRateLimiter = config.generalRateLimiter ?? generalApiRateLimiter;
  const appLogger =
    config.logger ??
    (config.logging ? createLogger(config.logging) : defaultLogger);

  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);

  app.use(createRequestLogger({ logger: appLogger }));
  app.use(securityHeaders({ enableHsts }));
  app.use(express.json({ limit: bodyLimit }));
  app.use(express.urlencoded({ extended: false, limit: bodyLimit }));
  app.use(cors(buildCorsOptions(corsOrigins)));
  app.use(preventParameterPollution);
  app.use(rejectNoSqlInjection);

  // Public health endpoints (exempt from general rate limiter; no sensitive details exposed)
  app.use('/health', createHealthRouter(config.health));

  // General API rate limiting on application routes
  app.use('/admin', apiRateLimiter, adminRouter);
  app.use('/api/v1', apiRateLimiter);

  // Active API routes (legacy ApiRouter.js intentionally remains unmounted and unimported)
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/', homeRouter);
  app.use('/api/v1/coins', coinsRouter);
  app.use('/api/v1/vouchers', voucherRouter);
  app.use('/api/v1/order', orderRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
};

const app = createApp();

export { DEFAULT_BODY_LIMIT, app, createApp };
export default app;
