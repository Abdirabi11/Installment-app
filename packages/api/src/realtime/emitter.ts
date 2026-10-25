import { Emitter } from '@socket.io/redis-emitter';
import { Redis } from 'ioredis';

import { env } from '../config/env.js';
import { logWithContext } from '../observability/logger.js';











const emitterConnection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: true });

emitterConnection.on('error', (err: Error) => {
  logWithContext('error', 'realtime emitter redis connection error', { error: err.message });
});

const emitter = new Emitter(emitterConnection);

export const emitToUser = (userId: string, event: string, payload: unknown): void => {
  emitter.to(`user:${userId}`).emit(event, payload);
};

export const emitToBranch = (branchId: string, event: string, payload: unknown): void => {
  emitter.to(`branch:${branchId}`).emit(event, payload);
};

export const emitToFile = (fileId: string, event: string, payload: unknown): void => {
  emitter.to(`file:${fileId}`).emit(event, payload);
};








export const disconnectUser = (userId: string): void => {
  emitter.in(`user:${userId}`).disconnectSockets(true);
};

export const disconnectSessionFamily = (familyId: string): void => {
  emitter.in(`session-family:${familyId}`).disconnectSockets(true);
};

export const closeEmitter = async (): Promise<void> => {
  await emitterConnection.quit();
};
