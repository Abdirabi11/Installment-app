import { Redis } from 'ioredis';

import { env } from '../config/env.js';
import { logWithContext } from '../observability/logger.js';










export const bullConnection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

bullConnection.on('error', (err: Error) => {
  logWithContext('error', 'bullmq redis connection error', { error: err.message });
});
