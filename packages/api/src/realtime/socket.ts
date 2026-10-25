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
import { assertSessionAlive } from '../services/session.service.js';
import { fileScopeFilter } from '../services/file.service.js';
import { createJoinRateLimiter } from './joinRateLimit.js';








declare module 'socket.io' {
  interface Socket {
    auth?: AuthContext;
    sessionFamilyId?: string;
  }
}

const authenticateSocket = async (socket: Socket): Promise<{ auth: AuthContext; familyId: string }> => {
  const token = socket.handshake.auth['token'] as unknown;
  if (typeof token !== 'string' || token.length === 0) {
    throw new TokenInvalidError('Missing token');
  }
  const payload = await verifyAccessToken(token);
  
  
  const { familyId, mustChangePassword } = await assertSessionAlive(payload.sessionId, payload.sub, new Date());
  assertMfaSatisfied(payload);
  if (mustChangePassword) {
    throw new TokenInvalidError('Password change required');
  }
  return {
    auth: { userId: payload.sub, role: payload.role, branchId: payload.branchId, sessionId: payload.sessionId },
    familyId,
  };
};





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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const canJoinFile = async (auth: AuthContext, fileId: string): Promise<boolean> => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    return false;
  }
  const file = await prisma.receivableFile.findFirst({ where: { id: fileId, ...fileScopeFilter(auth) } });
  return file !== null;
};

export type SocketServerHandle = {
  io: Server;
  
  
  
  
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
      .then(({ auth, familyId }) => {
        socket.auth = auth;
        socket.sessionFamilyId = familyId;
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

    
    
    void socket.join(`user:${auth.userId}`);
    
    
    
    
    if (socket.sessionFamilyId) {
      void socket.join(`session-family:${socket.sessionFamilyId}`);
    }

    const joinLimiter = createJoinRateLimiter();
    
    
    
    const joinAllowed = (event: string): boolean => {
      if (joinLimiter.tryAcquire(Date.now())) {
        return true;
      }
      logWithContext('warn', 'socket join rate limit exceeded', { event, userId: auth.userId, socketId: socket.id });
      return false;
    };

    socket.on('join:branch', (branchId: unknown, ack?: (ok: boolean) => void) => {
      if (!joinAllowed('join:branch')) {
        ack?.(false);
        return;
      }
      const ok = typeof branchId === 'string' && canJoinBranch(auth, branchId);
      if (ok) {
        void socket.join(`branch:${branchId as string}`);
      }
      ack?.(ok);
    });

    
    
    
    
    
    
    socket.on('leave:branch', (branchId: unknown) => {
      if (typeof branchId === 'string') {
        void socket.leave(`branch:${branchId}`);
      }
    });

    socket.on('join:file', (fileId: unknown, ack?: (ok: boolean) => void) => {
      if (!joinAllowed('join:file')) {
        ack?.(false);
        return;
      }
      
      
      if (typeof fileId !== 'string' || !UUID_PATTERN.test(fileId)) {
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
