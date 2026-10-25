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





registerFanoutHandlers();


const socketServer = initSocketServer(httpServer);

httpServer.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'api listening');
});








let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, 'shutdown signal received — closing gracefully');

  
  
  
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
