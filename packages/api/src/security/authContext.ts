import type { Role } from '@prisma/client';

// Attached to req.auth by authMiddleware. §13.1: every scope-aware operation
// needs userId, role and branchId; sessionId lets rbacMiddleware look up
// stepUpAt for PERM+2FA checks without re-verifying the JWT.
export type AuthContext = {
  userId: string;
  role: Role;
  branchId: string | null;
  sessionId: string;
};
