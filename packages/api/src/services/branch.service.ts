import type { CreateBranchInput, UpdateBranchInput } from '@alacak-takip/shared';
import { Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, NotFoundError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';

// Şube Yönetimi (MANAGE_BRANCHES: SYSTEM_ADMIN, GENERAL_MANAGER). Every
// write states a reason that becomes its audit row's note, written in the
// same transaction (INV-8).

type Meta = { ip: string | null; userAgent: string | null };

export type BranchDto = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
  userCount: number;
  customerCount: number;
  fileCount: number;
};

const CODE_TAKEN = (code: string) => new DomainError('BRANCH_CODE_TAKEN', `Branch code ${code} is already in use`);

// P2002 on Branch.code: two creates or renames racing for the same code.
const isCodeConflict = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

// Customer.branchId has no foreign key, so customers are counted by hand;
// users and files through their relations.
const countsFor = async (db: Prisma.TransactionClient | typeof prisma, branchIds: string[]) => {
  const [users, customers, files] = await Promise.all([
    db.user.groupBy({ by: ['branchId'], where: { branchId: { in: branchIds } }, _count: { _all: true } }),
    db.customer.groupBy({ by: ['branchId'], where: { branchId: { in: branchIds } }, _count: { _all: true } }),
    db.receivableFile.groupBy({ by: ['branchId'], where: { branchId: { in: branchIds } }, _count: { _all: true } }),
  ]);
  const of = (rows: Array<{ branchId: string | null; _count: { _all: number } }>, id: string): number =>
    rows.find((r) => r.branchId === id)?._count._all ?? 0;
  return (id: string) => ({ userCount: of(users, id), customerCount: of(customers, id), fileCount: of(files, id) });
};

export const listBranchesWithCounts = async (): Promise<BranchDto[]> => {
  const rows = await prisma.branch.findMany({ orderBy: { code: 'asc' } });
  const counts = await countsFor(prisma, rows.map((b) => b.id));
  return rows.map((b) => ({ id: b.id, code: b.code, name: b.name, isActive: b.isActive, createdAt: b.createdAt, ...counts(b.id) }));
};

const lockBranch = async (tx: Prisma.TransactionClient, branchId: string) => {
  await tx.$queryRaw`SELECT id FROM "Branch" WHERE id = ${branchId}::uuid FOR UPDATE`;
  const branch = await tx.branch.findUnique({ where: { id: branchId } });
  if (!branch) throw new NotFoundError('Branch not found');
  return branch;
};

export const createBranch = async (actor: AuthContext, input: CreateBranchInput, trace: TraceContext | undefined, meta: Meta): Promise<BranchDto> => {
  try {
    return await prisma.$transaction(async (tx) => {
      if (await tx.branch.findUnique({ where: { code: input.code } })) throw CODE_TAKEN(input.code);
      const branch = await tx.branch.create({ data: { code: input.code, name: input.name } });
      await writeAuditLog(tx, trace, {
        userId: actor.userId,
        action: 'branch.create',
        entityType: 'Branch',
        entityId: branch.id,
        newValue: { code: branch.code, name: branch.name },
        ip: meta.ip,
        userAgent: meta.userAgent,
        note: input.reason,
      });
      return { id: branch.id, code: branch.code, name: branch.name, isActive: branch.isActive, createdAt: branch.createdAt, userCount: 0, customerCount: 0, fileCount: 0 };
    });
  } catch (err) {
    if (isCodeConflict(err)) throw CODE_TAKEN(input.code);
    throw err;
  }
};

// Renames and/or re-codes a branch. Submitting the current values changes
// nothing and writes no audit row.
export const updateBranch = async (
  actor: AuthContext,
  branchId: string,
  input: UpdateBranchInput,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<BranchDto> => {
  try {
    return await prisma.$transaction(async (tx) => {
      const before = await lockBranch(tx, branchId);
      const code = input.code ?? before.code;
      const name = input.name ?? before.name;
      let after = before;
      if (code !== before.code || name !== before.name) {
        if (code !== before.code && (await tx.branch.findUnique({ where: { code } }))) throw CODE_TAKEN(code);
        after = await tx.branch.update({ where: { id: branchId }, data: { code, name } });
        await writeAuditLog(tx, trace, {
          userId: actor.userId,
          action: 'branch.update',
          entityType: 'Branch',
          entityId: branchId,
          oldValue: { code: before.code, name: before.name },
          newValue: { code: after.code, name: after.name },
          ip: meta.ip,
          userAgent: meta.userAgent,
          note: input.reason,
        });
      }
      const counts = await countsFor(tx, [branchId]);
      return { id: after.id, code: after.code, name: after.name, isActive: after.isActive, createdAt: after.createdAt, ...counts(branchId) };
    });
  } catch (err) {
    if (isCodeConflict(err)) throw CODE_TAKEN(input.code ?? '');
    throw err;
  }
};

// Hard delete, only of a branch that never held anything: no users, no
// customers, no receivable files. A branch with history is part of the
// financial record and is never deleted.
//
// The branch row is locked FOR UPDATE first. A user or file insert takes a
// FOR KEY SHARE lock on it through its foreign key, and a customer insert
// takes the same lock explicitly (lockBranchForReference), so none can slip
// in between the emptiness check and the delete.
export const deleteBranch = async (
  actor: AuthContext,
  branchId: string,
  reason: string,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ deleted: true; id: string }> =>
  prisma.$transaction(async (tx) => {
    const branch = await lockBranch(tx, branchId);
    const c = (await countsFor(tx, [branchId]))(branchId);
    // A branch ever granted access to a customer (§13.1, even if revoked
    // since) is part of that customer's access history: never deleted.
    const accessGrants = await tx.customerBranchAccess.count({ where: { branchId } });
    if (accessGrants > 0) {
      throw new DomainError(
        'BRANCH_NOT_EMPTY',
        `Branch ${branch.code} cannot be deleted: it has been granted access to ${accessGrants} customer(s). Only an empty branch can be deleted.`,
      );
    }
    if (c.userCount + c.customerCount + c.fileCount > 0) {
      throw new DomainError(
        'BRANCH_NOT_EMPTY',
        `Branch ${branch.code} cannot be deleted: it still has ${c.userCount} user(s), ${c.customerCount} customer(s) and ${c.fileCount} file(s). Only an empty branch can be deleted.`,
      );
    }
    await tx.branch.delete({ where: { id: branchId } });
    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'branch.delete',
      entityType: 'Branch',
      entityId: branchId,
      oldValue: { code: branch.code, name: branch.name, isActive: branch.isActive },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: reason,
    });
    return { deleted: true as const, id: branchId };
  });

// For writes that point a record at a branch without a foreign key
// (Customer.branchId): take the same FOR KEY SHARE lock a foreign key
// would, and refuse a branch that does not exist. A concurrent
// deleteBranch then either waits for this transaction or has already
// removed the branch.
export const lockBranchForReference = async (tx: Prisma.TransactionClient, branchId: string): Promise<void> => {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Branch" WHERE id = ${branchId}::uuid FOR KEY SHARE`;
  if (rows.length === 0) throw new DomainError('BRANCH_NOT_FOUND', 'branchId must reference an existing branch');
};
