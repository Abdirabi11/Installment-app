import { Role } from '@prisma/client';

import { prisma } from '../db.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError } from '../security/errors.js';










export type BranchLookup = { id: string; code: string; name: string; isActive: boolean };
export type StaffLookup = { id: string; fullName: string; role: Role; branchId: string | null; isActive: boolean };

const assertBusinessRole = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

const seesAllBranches = (auth: AuthContext): boolean => auth.role === Role.ACCOUNTING || auth.role === Role.GENERAL_MANAGER;

export const listBranchLookups = async (auth: AuthContext): Promise<BranchLookup[]> => {
  assertBusinessRole(auth);
  return prisma.branch.findMany({
    where: seesAllBranches(auth) ? {} : { id: auth.branchId ?? '00000000-0000-0000-0000-000000000000' },
    select: { id: true, code: true, name: true, isActive: true },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
};




export const listStaffLookups = async (auth: AuthContext): Promise<StaffLookup[]> => {
  assertBusinessRole(auth);
  const roles = { role: { in: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER] } };
  const where =
    auth.role === Role.COLLECTION_AGENT
      ? { id: auth.userId }
      : auth.role === Role.BRANCH_MANAGER
        ? { ...roles, branchId: auth.branchId ?? '00000000-0000-0000-0000-000000000000' }
        : roles;
  return prisma.user.findMany({
    where,
    select: { id: true, fullName: true, role: true, branchId: true, isActive: true },
    orderBy: [{ isActive: 'desc' }, { fullName: 'asc' }],
  });
};
