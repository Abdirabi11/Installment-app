import type { Role } from '@prisma/client';




export type AuthContext = {
  userId: string;
  role: Role;
  branchId: string | null;
  sessionId: string;
};
