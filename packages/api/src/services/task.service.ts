import type { CreateTaskInput, SearchTaskInput, UpdateTaskInput } from '@alacak-takip/shared';
import { Role, type CollectionTask, type Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { authorizeOperation, isRoleEligible } from './authorization.service.js';
import { fileScopeFilter } from './file.service.js';
import { calendarDayRange, localDateToJsDate } from './localDate.util.js';

const assertTaskAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

export type TaskDto = {
  id: string;
  customerId: string;
  fileId: string;
  type: string;
  dueDate: Date;
  ownerId: string;
  priority: string;
  status: string;
  autoCreated: boolean;
  closedAt: Date | null;
};

const toTaskDto = (t: CollectionTask): TaskDto => ({
  id: t.id,
  customerId: t.customerId,
  fileId: t.fileId,
  type: t.type,
  dueDate: t.dueDate,
  ownerId: t.ownerId,
  priority: t.priority,
  status: t.status,
  autoCreated: t.autoCreated,
  closedAt: t.closedAt,
});

export type TaskSearchResult = { items: TaskDto[]; total: number; page: number; pageSize: number };

// Viewing tier — same as View file/statement (§13.2), not ADD_INTERACTION.
// CollectionTask has no Prisma relation to ReceivableFile (just a bare
// fileId column, unlike PaymentPromise's `customer` relation), so scope
// can't be a nested relation filter the way searchPromises's is — the
// caller's visible file ids are looked up directly instead. Only done when
// the scope is actually restrictive (agent/branch manager); accounting/GM's
// fileScopeFilter is `{}` (every file), so there's nothing to look up.
export const searchTasks = async (auth: AuthContext, query: SearchTaskInput): Promise<TaskSearchResult> => {
  assertTaskAccess(auth);

  // CollectionTask has no relations, so scope and the branch filter both
  // resolve to the file ids they allow. The branch narrows inside the
  // caller's scope (§13.1), never replaces it.
  const scope = fileScopeFilter(auth);
  const fileFilter: Prisma.ReceivableFileWhereInput = { AND: [scope, ...(query.branchId ? [{ branchId: query.branchId }] : [])] };
  const scopedFileIds =
    Object.keys(scope).length > 0 || query.branchId
      ? (await prisma.receivableFile.findMany({ where: fileFilter, select: { id: true } })).map((f) => f.id)
      : null;

  const due = calendarDayRange(query);
  const where: Prisma.CollectionTaskWhereInput = {
    AND: [...(scopedFileIds ? [{ fileId: { in: scopedFileIds } }] : []), ...(query.fileId ? [{ fileId: query.fileId }] : [])],
    ...(query.status ? { status: query.status } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.ownerId ? { ownerId: query.ownerId } : {}),
    ...(due ? { dueDate: due } : {}),
  };

  const [items, total] = await prisma.$transaction([
    prisma.collectionTask.findMany({
      where,
      orderBy: { dueDate: 'asc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.collectionTask.count({ where }),
  ]);

  return { items: items.map(toTaskDto), total, page: query.page, pageSize: query.pageSize };
};

// §13.2 "Add interaction / promise" tier (ADD_INTERACTION) — a manually
// created follow-up task, same tier as adding an interaction. autoCreated is
// always false here; true is reserved for aging.service.ts's
// agingTaskGenerator.
// A task's owner must be someone who can actually work it: an active user
// in a business role whose own §13.1 scope includes the task's file — the
// same fileScopeFilter every read uses. Without this an arbitrary ownerId
// was stored as given: a typo, a deactivated user, a SYSTEM_ADMIN, or an
// agent in another branch who could never open the file.
const assertValidTaskOwner = async (ownerId: string, fileId: string): Promise<void> => {
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, role: true, branchId: true, isActive: true } });
  if (!owner || !owner.isActive || owner.role === Role.SYSTEM_ADMIN) {
    throw new DomainError('TASK_OWNER_INVALID', 'The task owner must be an active staff member who can work this file');
  }
  const ownerScope = fileScopeFilter({ userId: owner.id, role: owner.role, branchId: owner.branchId, sessionId: '' });
  const canSee = await prisma.receivableFile.count({ where: { id: fileId, ...ownerScope } });
  if (canSee === 0) {
    throw new DomainError('TASK_OWNER_INVALID', 'The task owner cannot see this file');
  }
};

type Meta = { ip: string | null; userAgent: string | null };

export const createTask = async (auth: AuthContext, input: CreateTaskInput, meta: Meta): Promise<TaskDto> => {
  assertTaskAccess(auth);
  // ADD_INTERACTION, as at the route (not Muhasebe).
  await authorizeOperation(auth, 'ADD_INTERACTION', meta);

  const file = await prisma.receivableFile.findFirst({ where: { id: input.fileId, ...fileScopeFilter(auth) } });
  if (!file || file.customerId !== input.customerId) {
    throw new NotFoundError('Receivable file not found for this customer');
  }

  await assertValidTaskOwner(input.ownerId, input.fileId);
  const task = await prisma.collectionTask.create({
    data: {
      customerId: input.customerId,
      fileId: input.fileId,
      type: input.type,
      dueDate: localDateToJsDate(input.dueDate),
      ownerId: input.ownerId,
      autoCreated: false,
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
    },
  });

  return toTaskDto(task);
};

// Starting or completing a task the caller owns — the whole of what
// WORK_OWN_TASK allows. Anything else (cancel, reassign, priority, someone
// else's task) is ADD_INTERACTION.
const isOwnTaskWork = (auth: AuthContext, task: CollectionTask, input: UpdateTaskInput): boolean =>
  task.ownerId === auth.userId &&
  input.ownerId === undefined &&
  input.priority === undefined &&
  (input.status === 'IN_PROGRESS' || input.status === 'DONE');

export const updateTask = async (
  auth: AuthContext,
  taskId: string,
  input: UpdateTaskInput,
  now: Date,
  meta: Meta,
): Promise<TaskDto> => {
  assertTaskAccess(auth);
  // A role without ADD_INTERACTION (Muhasebe) gets no further than this
  // unless the request is plain work on its own task — checked again below
  // against the stored owner.
  if (!isRoleEligible(auth, 'ADD_INTERACTION') && !isRoleEligible(auth, 'WORK_OWN_TASK')) {
    await authorizeOperation(auth, 'ADD_INTERACTION', meta, now);
  }

  const task = await prisma.collectionTask.findUnique({ where: { id: taskId } });
  if (!task) {
    throw new NotFoundError('Task not found');
  }

  const file = await prisma.receivableFile.findFirst({ where: { id: task.fileId, ...fileScopeFilter(auth) } });
  if (!file) {
    throw new NotFoundError('Task not found');
  }

  await authorizeOperation(auth, isOwnTaskWork(auth, task, input) ? 'WORK_OWN_TASK' : 'ADD_INTERACTION', meta, now);

  if (task.status === 'DONE' || task.status === 'CANCELLED') {
    throw new DomainError('TASK_ALREADY_CLOSED', `Cannot update a task with status ${task.status}`);
  }

  if (input.ownerId !== undefined) {
    await assertValidTaskOwner(input.ownerId, task.fileId);
  }
  const closesTask = input.status === 'DONE' || input.status === 'CANCELLED';

  const updated = await prisma.collectionTask.update({
    where: { id: taskId },
    data: {
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(closesTask ? { closedAt: now } : {}),
    },
  });

  return toTaskDto(updated);
};
