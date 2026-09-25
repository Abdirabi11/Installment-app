import type { Server as HttpServer } from 'node:http';

import { createAdapter } from '@socket.io/redis-adapter';
import { Role } from '@prisma/client';
import { Redis } from 'ioredis';
import { Server, type Socket } from 'socket.io';

import { env } from '../config/env.js';
import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import type { AuthContext } from '../security/authContext.js';
import { TokenInvalidError, verifyAccessToken } from '../security/jwt.js';
import { assertMfaSatisfied } from '../security/mfaPolicy.js';
import { fileScopeFilter } from '../services/file.service.js';

// §21 — "Socket.IO with the Redis adapter so instances can scale
// horizontally. JWT-authenticated on connect; the same AuthContext and
// scope rules apply." Nothing security-relevant is trusted from the client:
// sockets are output-only for business data (see realtime/emitter.ts for
// the emit side); the only client-initiated actions here are room-join
// requests, and each is scope-checked the same way the equivalent HTTP
// route would be.
declare module 'socket.io' {
  interface Socket {
    auth?: AuthContext;
  }
}

const authenticateSocket = async (socket: Socket): Promise<AuthContext> => {
  const token = socket.handshake.auth['token'] as unknown;
  if (typeof token !== 'string' || token.length === 0) {
    throw new TokenInvalidError('Missing token');
  }
  const payload = await verifyAccessToken(token);
  // Same §6.1 rule as authMiddleware: no socket for a mandatory-MFA role
  // unless its session passed 2FA.
  assertMfaSatisfied(payload);
  return { userId: payload.sub, role: payload.role, branchId: payload.branchId, sessionId: payload.sessionId };
};

// Same eligibility as fileScopeFilter's role switch, restated for a branch
// room (no single-file lookup involved) — an agent/branch manager may only
// listen to their own branch's dashboard invalidations, accounting/GM to
// any branch, SYSTEM_ADMIN to none (no financial/customer data access).
const canJoinBranch = (auth: AuthContext, branchId: string): boolean => {
  switch (auth.role) {
    case Role.COLLECTION_AGENT:
    case Role.BRANCH_MANAGER:
      return auth.branchId === branchId;
    case Role.ACCOUNTING:
    case Role.GENERAL_MANAGER:
      return true;
    case Role.SYSTEM_ADMIN:
      return false;
  }
};

const canJoinFile = async (auth: AuthContext, fileId: string): Promise<boolean> => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    return false;
  }
  const file = await prisma.receivableFile.findFirst({ where: { id: fileId, ...fileScopeFilter(auth) } });
  return file !== null;
};

export type SocketServerHandle = {
  io: Server;
  // §22 graceful shutdown — io.close() alone tears down the Socket.IO
  // server and its client connections, but not the two ioredis clients this
  // module opened itself for the adapter; leaving those open is exactly the
  // kind of half-closed connection a graceful shutdown exists to avoid.
  close: () => Promise<void>;
};

export const initSocketServer = (httpServer: HttpServer): SocketServerHandle => {
  const io = new Server(httpServer, {
    cors: { origin: env.CORS_ORIGIN, credentials: true },
  });

  const pubClient = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const subClient = pubClient.duplicate();
  io.adapter(createAdapter(pubClient, subClient));

  io.use((socket, next) => {
    authenticateSocket(socket)
      .then((auth) => {
        socket.auth = auth;
        next();
      })
      .catch(() => next(new Error('Unauthorized')));
  });

  io.on('connection', (socket: Socket) => {
    const auth = socket.auth;
    if (!auth) {
      socket.disconnect(true);
      return;
    }

    // Every connection automatically gets its own notification room —
    // there's nothing to authorize, it's always their own user id.
    void socket.join(`user:${auth.userId}`);

    socket.on('join:branch', (branchId: unknown, ack?: (ok: boolean) => void) => {
      const ok = typeof branchId === 'string' && canJoinBranch(auth, branchId);
      if (ok) {
        void socket.join(`branch:${branchId as string}`);
      }
      ack?.(ok);
    });

    // Counterpart to join:branch — lets a client (ACCOUNTING/GENERAL_MANAGER
    // switching which branch's dashboard they're filtered to, §21) drop a
    // room it no longer wants invalidations from. No authorization check
    // needed: leaving a room you were never in is a no-op, and leaving one
    // you were legitimately in has no confidentiality implication either
    // way — only *joining* needs canJoinBranch.
    socket.on('leave:branch', (branchId: unknown) => {
      if (typeof branchId === 'string') {
        void socket.leave(`branch:${branchId}`);
      }
    });

    socket.on('join:file', (fileId: unknown, ack?: (ok: boolean) => void) => {
      if (typeof fileId !== 'string') {
        ack?.(false);
        return;
      }
      canJoinFile(auth, fileId)
        .then((ok) => {
          if (ok) {
            void socket.join(`file:${fileId}`);
          }
          ack?.(ok);
        })
        .catch((err: unknown) => {
          logWithContext('error', 'join:file scope check failed', { error: err instanceof Error ? err.message : err });
          ack?.(false);
        });
    });

    // Counterpart to join:file, same reasoning as leave:branch above — a
    // client navigating away from a file's detail screen drops the room
    // rather than accumulating one per file ever visited in the session.
    socket.on('leave:file', (fileId: unknown) => {
      if (typeof fileId === 'string') {
        void socket.leave(`file:${fileId}`);
      }
    });
  });

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await Promise.all([pubClient.quit(), subClient.quit()]);
  };

  return { io, close };
};
