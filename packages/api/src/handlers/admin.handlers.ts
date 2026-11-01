import type {
  BranchIdParamInput,
  CreateBranchInput,
  FinancialAuditQueryInput,
  UpdateBranchInput,
  UpdateUserInput,
  ChangeUserAccessInput,
  AdminReasonInput,
  CreateUserInput,
  GrantPermissionInput,
  ListUsersQueryInput,
  SecurityAuditLogQueryInput,
  UserIdParamInput,
  UserPermissionParamInput,
  UserSessionParamInput,
} from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import {
  createUser,
  deactivateUser,
  getUser,
  grantMissingPermissions,
  grantPermission,
  listActiveSessions,
  listUsers,
  reactivateUser,
  revokePermission,
  terminateSessions,
  updateUser,
  changeUserAccess,
  resetPassword,
} from '../services/admin.service.js';
import { getSecurityAuditLog } from '../services/audit.service.js';
import { createBranch, deleteBranch, listBranchesWithCounts, updateBranch } from '../services/branch.service.js';
import { getFinancialAuditTrail, listFinancialAuditActors } from '../services/financialAudit.service.js';

// Every route in admin.routes.ts runs rbacMiddleware (MANAGE_USERS or
// MANAGE_USER_SECURITY) before these handlers — SYSTEM_ADMIN only.

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

const requestMeta = (req: Request) => ({
  ip: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

// §14.1 — the admin security screen.
export const getAuditLogsHandler = async (req: Request, res: Response): Promise<void> => {
  const query = req.query as unknown as SecurityAuditLogQueryInput;
  res.status(200).json(await getSecurityAuditLog(query));
};

export const getFinancialAuditHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getFinancialAuditTrail(auth, req.query as unknown as FinancialAuditQueryInput));
};

export const listFinancialAuditActorsHandler = async (_req: Request, res: Response): Promise<void> => {
  res.status(200).json({ items: await listFinancialAuditActors() });
};

export const listUsersHandler = async (req: Request, res: Response): Promise<void> => {
  res.status(200).json(await listUsers(req.query as unknown as ListUsersQueryInput));
};

// The admin user-detail screen (§14).
export const getUserHandler = async (req: Request, res: Response): Promise<void> => {
  const { userId } = req.params as unknown as UserIdParamInput;
  res.status(200).json(await getUser(userId));
};

// The temporary password is in this response and nowhere else — not in the
// audit row, not in the logs.
export const createUserHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const result = await createUser(auth, req.body as CreateUserInput, getTraceContext(), requestMeta(req));
  res.status(201).json(result);
};

export const grantPermissionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  const user = await grantPermission(auth, userId, req.body as GrantPermissionInput, new Date(), getTraceContext(), requestMeta(req));
  res.status(200).json(user);
};

// "Eksik yetkileri ver": every special permission the role is eligible for
// that the user lacks, in one audited transaction.
export const grantMissingPermissionsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await grantMissingPermissions(auth, userId, reason, new Date(), getTraceContext(), requestMeta(req)));
};

export const revokePermissionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId, permission } = req.params as unknown as UserPermissionParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await revokePermission(auth, userId, permission, reason, getTraceContext(), requestMeta(req)));
};

export const listSessionsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  res.status(200).json({ items: await listActiveSessions(auth, userId, new Date()) });
};

export const terminateAllSessionsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await terminateSessions(auth, userId, undefined, reason, new Date(), getTraceContext(), requestMeta(req)));
};

export const terminateSessionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId, sessionId } = req.params as unknown as UserSessionParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await terminateSessions(auth, userId, sessionId, reason, new Date(), getTraceContext(), requestMeta(req)));
};

export const listBranchesWithCountsHandler = async (_req: Request, res: Response): Promise<void> => {
  res.status(200).json({ items: await listBranchesWithCounts() });
};

export const createBranchHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(201).json(await createBranch(auth, req.body as CreateBranchInput, getTraceContext(), requestMeta(req)));
};

export const updateBranchHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { branchId } = req.params as unknown as BranchIdParamInput;
  res.status(200).json(await updateBranch(auth, branchId, req.body as UpdateBranchInput, getTraceContext(), requestMeta(req)));
};

export const deleteBranchHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { branchId } = req.params as unknown as BranchIdParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await deleteBranch(auth, branchId, reason, getTraceContext(), requestMeta(req)));
};

export const updateUserHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  res.status(200).json(await updateUser(auth, userId, req.body as UpdateUserInput, getTraceContext(), requestMeta(req)));
};

export const changeUserAccessHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  res.status(200).json(await changeUserAccess(auth, userId, req.body as ChangeUserAccessInput, new Date(), getTraceContext(), requestMeta(req)));
};

export const resetPasswordHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await resetPassword(auth, userId, reason, new Date(), getTraceContext(), requestMeta(req)));
};

export const deactivateUserHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await deactivateUser(auth, userId, reason, new Date(), getTraceContext(), requestMeta(req)));
};

export const reactivateUserHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { userId } = req.params as unknown as UserIdParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await reactivateUser(auth, userId, reason, getTraceContext(), requestMeta(req)));
};
