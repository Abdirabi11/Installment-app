import type { CreateInteractionInput, SearchInteractionInput } from '@alacak-takip/shared';
import type { Interaction, Prisma } from '@prisma/client';
import { Role } from '@prisma/client';

import { prisma } from '../db.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { authorizeOperation } from './authorization.service.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';

// ══════════ Interactions — §21/§22 contact log ══════════
// Who contacted the customer, how, when, and what came of it. Front-line
// data (§13.2 "Add interaction / promise"): any business role may log one
// for a customer in their scope. The author is always the caller — never
// taken from the request — and the log is append-only: there is no edit or
// delete, a wrong entry is corrected by logging another.

const assertInteractionAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

// A contact logged "now" from a slightly fast client clock is fine; one
// dated in the future is not.
const CLOCK_SKEW_MS = 5 * 60 * 1000;

export type InteractionDto = {
  id: string;
  customerId: string;
  fileId: string | null;
  taskId: string | null;
  channel: string;
  outcome: string;
  note: string | null;
  userId: string;
  userName: string | null;
  occurredAt: Date;
};

const toDto = (i: Interaction, names: ReadonlyMap<string, string>): InteractionDto => ({
  id: i.id,
  customerId: i.customerId,
  fileId: i.fileId,
  taskId: i.taskId,
  channel: i.channel,
  outcome: i.outcome,
  note: i.note,
  userId: i.userId,
  userName: names.get(i.userId) ?? null,
  occurredAt: i.occurredAt,
});

const namesOf = async (userIds: string[]): Promise<Map<string, string>> => {
  if (userIds.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, fullName: true } });
  return new Map(users.map((u) => [u.id, u.fullName]));
};

export const createInteraction = async (
  auth: AuthContext,
  input: CreateInteractionInput,
  now: Date,
  meta: { ip: string | null; userAgent: string | null },
): Promise<InteractionDto> => {
  assertInteractionAccess(auth);
  // ADD_INTERACTION, as at the route (Muhasebe reads, does not log).
  await authorizeOperation(auth, 'ADD_INTERACTION', meta, now);

  const customer = await prisma.customer.findFirst({ where: { id: input.customerId, ...customerScopeFilter(auth) }, select: { id: true } });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }
  if (input.fileId !== undefined) {
    const file = await prisma.receivableFile.findFirst({ where: { id: input.fileId, ...fileScopeFilter(auth) }, select: { customerId: true } });
    if (!file || file.customerId !== input.customerId) {
      throw new NotFoundError('Receivable file not found for this customer');
    }
  }
  if (input.taskId !== undefined) {
    const task = await prisma.collectionTask.findFirst({
      where: { id: input.taskId, customerId: input.customerId, ...(input.fileId !== undefined ? { fileId: input.fileId } : {}) },
      select: { fileId: true },
    });
    // The task's file must be visible to the caller too.
    const visible = task ? await prisma.receivableFile.count({ where: { id: task.fileId, ...fileScopeFilter(auth) } }) : 0;
    if (!task || visible === 0) {
      throw new NotFoundError('Task not found for this customer');
    }
  }
  const occurredAt = input.occurredAt ?? now;
  if (occurredAt.getTime() > now.getTime() + CLOCK_SKEW_MS) {
    throw new DomainError('INTERACTION_IN_FUTURE', 'occurredAt cannot be in the future');
  }

  const created = await prisma.interaction.create({
    data: {
      customerId: input.customerId,
      channel: input.channel,
      outcome: input.outcome,
      userId: auth.userId,
      occurredAt,
      ...(input.fileId !== undefined ? { fileId: input.fileId } : {}),
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      ...(input.note !== undefined && input.note !== '' ? { note: input.note } : {}),
    },
  });
  return toDto(created, await namesOf([created.userId]));
};

export type InteractionSearchResult = { items: InteractionDto[]; total: number; page: number; pageSize: number };

// Newest first. Scoped through the customer (§13.1), like promises: an
// out-of-scope customer simply has no interactions to list.
export const searchInteractions = async (auth: AuthContext, query: SearchInteractionInput): Promise<InteractionSearchResult> => {
  assertInteractionAccess(auth);
  const where: Prisma.InteractionWhereInput = {
    customerId: query.customerId,
    customer: customerScopeFilter(auth),
    ...(query.fileId ? { fileId: query.fileId } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.interaction.findMany({
      where,
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.interaction.count({ where }),
  ]);
  const names = await namesOf(rows.map((r) => r.userId));
  return { items: rows.map((r) => toDto(r, names)), total, page: query.page, pageSize: query.pageSize };
};
