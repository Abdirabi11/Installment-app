import { createServer } from 'node:http';

import { createApp } from './app.js';
import { env } from './config/env.js';
import { prisma } from './db.js';
import { registerFanoutHandlers } from './events/fanout.js';
import { bullConnection } from './jobs/connection.js';
import { logger } from './observability/logger.js';
import { closeEmitter } from './realtime/emitter.js';
import { initSocketServer } from './realtime/socket.js';
import { redis } from './redis.js';

const app = createApp();
const httpServer = createServer(app);

// api serves HTTP and never runs jobs — but it's where domain events are
// emitted (post-commit, from services like collection.service.ts), so the
// fan-out handlers that turn those events into BullMQ jobs are registered
// here, not in worker.ts.
registerFanoutHandlers();

// §21 — Socket.IO with the Redis adapter, attached to the same httpServer.
const socketServer = initSocketServer(httpServer);

httpServer.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'api listening');
});

// §22 hardening — graceful shutdown. Order matters: stop taking new
// connections first (io.close() also closes the shared httpServer, since
// Socket.IO and Express sit on the same instance), let anything already
// in-flight finish inside that call, and only then release the external
// connections (Postgres, the two dedicated Redis clients this process
// opened) — releasing them earlier could pull a connection out from under
// a request that's still finishing.
let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, 'shutdown signal received — closing gracefully');

  // A stuck close (e.g. a websocket that never drains) must not hang the
  // process forever — orchestrators send SIGKILL after their own grace
  // period regardless, so this just fails fast with a clear log line first.
  const forceExitTimer = setTimeout(() => {
    logger.fatal('graceful shutdown timed out after 30s — forcing exit');
    process.exit(1);
  }, 30_000);
  forceExitTimer.unref();

  try {
    await socketServer.close();
    await prisma.$disconnect();
    await Promise.all([redis.quit(), bullConnection.quit(), closeEmitter()]);
    logger.info('shutdown complete');
    clearTimeout(forceExitTimer);
    process.exit(0);
  } catch (err) {
    logger.error({ error: err instanceof Error ? err.message : err }, 'error during graceful shutdown');
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
