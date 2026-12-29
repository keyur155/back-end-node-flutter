import { Router } from 'express';
import { getDatabaseStatus as defaultGetDatabaseStatus } from '../config/database.js';
import { getRedisStatus as defaultGetRedisStatus } from '../Services/redisService.js';

const mapCacheCheck = (redisStatus) => {
  if (!redisStatus?.enabled) {
    return 'disabled';
  }
  return redisStatus.ready ? 'ok' : 'degraded';
};

const createHealthRouter = ({
  getDatabaseStatus = defaultGetDatabaseStatus,
  getRedisStatus = defaultGetRedisStatus,
  isRedisRequired = false,
} = {}) => {
  const router = Router();

  router.get('/live', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  router.get('/ready', (_req, res) => {
    res.set('Cache-Control', 'no-store');

    const dbStatus = getDatabaseStatus();
    const redisStatus = getRedisStatus();

    const dbReady = Boolean(dbStatus?.ready);
    const cacheCheck = mapCacheCheck(redisStatus);
    const cacheSatisfied = !isRedisRequired || !redisStatus?.enabled || Boolean(redisStatus?.ready);
    const isReady = dbReady && cacheSatisfied;

    return res.status(isReady ? 200 : 503).json({
      status: isReady ? 'ready' : 'not_ready',
      checks: {
        database: dbReady ? 'ok' : 'unavailable',
        cache: cacheCheck,
      },
    });
  });

  return router;
};

export { createHealthRouter };
export default createHealthRouter;
