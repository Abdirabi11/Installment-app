import type { Role } from '@prisma/client';

// Attached to req.auth by authMiddleware. §13.1: every scope-aware operation
// needs userId, role and branchId; sessionId identifies the login for
// session management and audit.
export type AuthContext = {
  userId: string;
  role: Role;
  branchId: string | null;
  sessionId: string;
};
