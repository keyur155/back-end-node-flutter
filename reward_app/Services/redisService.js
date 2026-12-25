import { createClient  } from 'redis';  // ✅ only use official redis package
import 'dotenv/config';

// ✅ Create and configure Redis client
const redisClient = createClient({
  username: 'default',
  password: process.env.REDIS_PASSWORD,
  socket: {
    host: process.env.REDIS_HOST,
    port: process.env.REDIS_PORT,
  },
});

redisClient.on('error', (err) => {
  console.error('Redis Client Error:', err);
});

// ✅ Connect Redis once during startup
redisClient.connect()
  .then(() => console.log('✅ Connected to Redis'))
  .catch((err) => console.error('❌ Failed to connect to Redis:', err));

// ✅ Generate cache key based on URL + params
function generateKey(req) {
  const baseUrl = req.path.replace(/^\/+|\/+$/g, '').replace(/\//g, ':');
  const params = req.query;
  const sortedParams = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');

  return sortedParams ? `${baseUrl}:${sortedParams}` : baseUrl;
}

// ✅ Utility: Delete Redis keys matching a pattern (safe & efficient)
async function deleteKeysByPattern(pattern) {
  try {
    console.log(`🧹 Deleting keys matching pattern: ${pattern}`);
    const keysToDelete = [];

    // scanIterator is async iterable in redis@4
    for await (const key of redisClient.scanIterator({
      MATCH: pattern,
      COUNT: 100,
    })) {
      keysToDelete.push(key);
    }

    if (keysToDelete.length > 0) {
      await redisClient.del(keysToDelete);
      console.log(`🗑 Deleted ${keysToDelete.length} keys.`);
    } else {
      console.log('⚠️ No matching keys found.');
    }
  } catch (error) {
    console.error('❌ Error while deleting keys by pattern:', error);
  }
}

// ✅ Export utilities
export default { redisClient, generateKey, deleteKeysByPattern };
