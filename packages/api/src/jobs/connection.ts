import { Redis } from 'ioredis';

import { env } from '../config/env.js';
import { logWithContext } from '../observability/logger.js';

// A dedicated connection, separate from redis.ts (used for rate limiting) —
// BullMQ Workers issue blocking commands and shouldn't compete with
// unrelated Redis traffic on the same connection. maxRetriesPerRequest:
// null is BullMQ's documented requirement.
//
// lazyConnect: true means importing this module (e.g. from a test) never
// opens a live socket on its own — connect() only happens on first real
// command, which is what makes "a dummy Redis connection for testing"
// possible without a running Redis.
export const bullConnection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

bullConnection.on('error', (err: Error) => {
  logWithContext('error', 'bullmq redis connection error', { error: err.message });
});
