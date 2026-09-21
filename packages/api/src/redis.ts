import { Redis } from 'ioredis';

import { env } from './config/env.js';
import { logWithContext } from './observability/logger.js';

export const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

redis.on('error', (err: Error) => {
  logWithContext('error', 'redis connection error', { error: err.message });
});
