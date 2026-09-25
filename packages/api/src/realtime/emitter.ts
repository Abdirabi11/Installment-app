import { Emitter } from '@socket.io/redis-emitter';
import { Redis } from 'ioredis';

import { env } from '../config/env.js';
import { logWithContext } from '../observability/logger.js';

// §21 — a server-only emitter backed by the same Redis the Socket.IO
// adapter (socket.ts) uses. This is what actually lets a *different*
// process (worker.ts's export Worker) deliver `export:ready` to a browser
// socket connected to the HTTP process — worker.ts never runs a live
// Socket.IO Server, but @socket.io/redis-emitter speaks the adapter's own
// pub/sub protocol directly, so it reaches rooms on whichever process holds
// the actual connection. The HTTP process's fan-out handlers (events/
// fanout.ts) use the exact same emitter rather than a separate in-process
// path, so there is only one way to "emit to a room" anywhere in this
// codebase.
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

// §22 graceful shutdown — used by both server.ts (fan-out emits) and
// worker.ts (export:ready emits), each closing its own copy of this module's
// connection on the way out. quit() (not disconnect()) so any in-flight
// PUBLISH has a chance to be acknowledged first.
// Session termination — sockets authenticate once at the handshake, so a
// terminated session's open sockets must be cut explicitly, on whichever API
// instance holds them (hence the Redis emitter, not a local io handle).
export const disconnectUser = (userId: string): void => {
  emitter.in(`user:${userId}`).disconnectSockets(true);
};

export const disconnectSessionFamily = (familyId: string): void => {
  emitter.in(`session-family:${familyId}`).disconnectSockets(true);
};

export const closeEmitter = async (): Promise<void> => {
  await emitterConnection.quit();
};
