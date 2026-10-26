import { Permission, Role } from '@prisma/client';

// The exact operation matrix from ARCHITECTURE.md §13.2. "own"/"branch" scope
// rows (e.g. View file) are data-scope concerns enforced in the repository
// layer per §13.1 — scopeFilter(ctx) — not here; this module only encodes
// role eligibility, the specific Permission grant, and the PERM+2FA step-up
// requirement.
export type OperationRule = {
  roles: readonly Role[];
  permission?: Permission;
  requireStepUp?: boolean;
};

export const OPERATIONS = {
  VIEW_FILE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §13.2 has no explicit "View statement" row — same viewing tier as
  // View file, since a statement is just that file/customer's ledger.
  VIEW_STATEMENT: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §13.2 has no explicit "Create file" row. Treated as the same tier as
  // Post collection — a routine front-line operation, not a privileged one.
  CREATE_FILE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // Plan preview/generation and activation are gated at the same tier as
  // file creation — activation's real protection is the INV-1 math check
  // in plan.service.ts, not an extra permission.
  MANAGE_PLAN: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  POST_COLLECTION: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §13.2 has no explicit "Apply advance" row either — same tier as
  // Post collection, which it's a variant of (a stored-credit payment
  // rather than a fresh cash one).
  APPLY_ADVANCE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  ADD_INTERACTION: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  REQUEST_RESTRUCTURE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
  },
  APPROVE_RESTRUCTURE: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.RESTRUCTURE_APPROVE,
    requireStepUp: true,
  },
  CANCEL_COLLECTION: {
    roles: [Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.COLLECTION_CANCEL,
    requireStepUp: true,
  },
  ISSUE_REFUND: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
    permission: Permission.REFUND_ISSUE,
    requireStepUp: true,
  },
  REDUCE_DEBT: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.DEBT_REDUCE,
    requireStepUp: true,
  },
  WRITE_OFF_DEBT: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.DEBT_WRITE_OFF,
    requireStepUp: true,
  },
  CHANGE_DUE_DATE: {
    roles: [Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
    permission: Permission.DUE_DATE_CHANGE,
  },
  TRANSFER_TO_LEGAL: {
    roles: [Role.GENERAL_MANAGER],
    permission: Permission.LEGAL_TRANSFER,
    requireStepUp: true,
  },
  CLOSE_FILE: {
    roles: [Role.BRANCH_MANAGER, Role.GENERAL_MANAGER],
    permission: Permission.FILE_CLOSE,
  },
  MANAGE_USERS: {
    roles: [Role.SYSTEM_ADMIN],
  },
  // §13.1 shared customer profile (client, 2026-10): granting another branch
  // access to an existing customer, and revoking it. The accountant's and
  // owner's override of the single-branch rule; every grant states a reason
  // and is audited in its transaction. Role-gated like the accountant's
  // other cross-branch reads — no extra permission or step-up.
  MANAGE_CUSTOMER_BRANCH_ACCESS: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §39 the header bell: one's own in-app notifications (read, mark read).
  // Every signed-in role has an inbox; the data scope is the caller's own
  // rows, enforced in staffNotification.service.
  VIEW_OWN_NOTIFICATIONS: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER, Role.SYSTEM_ADMIN],
  },
  // Remote logout: listing a user's sessions and terminating one or all of
  // them. The one slice of user management the clinic owner also holds, so
  // a lost phone or a dismissed employee can be cut off without waiting for
  // IT. It grants nothing and only takes access away, so no step-up: in an
  // incident it must be fast. admin.service refuses a GENERAL_MANAGER
  // targeting a SYSTEM_ADMIN, so a hijacked owner account cannot lock out
  // the people who would respond.
  TERMINATE_SESSIONS: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  // The financial audit trail (§14): who posted, cancelled, corrected or
  // refunded what. Read-only. The owner needs it to supervise the money;
  // the administrator to investigate. Customer names are withheld from
  // SYSTEM_ADMIN in the service (§13.2: no access to customer data).
  VIEW_FINANCIAL_AUDIT: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  // Şube Yönetimi: list, create, rename and delete (empty) branches. The
  // owner runs the organisation; the administrator sets it up.
  MANAGE_BRANCHES: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  // The subset of user management an intruder holding a hijacked admin
  // session would reach for first: granting/revoking sensitive permissions
  // and resetting another user's 2FA. Same role, plus TOTP re-entry within
  // the last 5 minutes (§6.1 step-up) — stricter than §13.2's plain ✔ for
  // "Manage users", deliberately.
  MANAGE_USER_SECURITY: {
    roles: [Role.SYSTEM_ADMIN],
    requireStepUp: true,
  },
  // §19 outbound webhooks. Listing and disabling: SYSTEM_ADMIN, no step-up —
  // switching a feed off must be fast in an incident, and it grants nothing.
  MANAGE_WEBHOOKS: {
    roles: [Role.SYSTEM_ADMIN],
  },
  // Creating one: a subscription is a standing channel that sends collection
  // data to a URL outside the system. That is what an intruder holding a
  // hijacked admin session would add, so it needs a fresh TOTP step-up — the
  // same tier as MANAGE_USER_SECURITY.
  CREATE_WEBHOOK: {
    roles: [Role.SYSTEM_ADMIN],
    requireStepUp: true,
  },
  // §13.2 has no explicit dashboard/reports row. Treated as the same viewing
  // tier as View file / View statement — reports surface the same data
  // those already expose, just aggregated.
  VIEW_DASHBOARD: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  VIEW_REPORTS: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // Exporting is the same data as VIEW_REPORTS, just generated as a file —
  // gated at the same tier; §12.2/§16's 10-per-hour reportRateLimiter is the
  // actual throttle on abuse, not a narrower role set.
  EXPORT_REPORT: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  // §12.4 Adli Muhasebe: the forensic report on a reconciliation finding.
  // Those who resolve findings — accounting and the owner; both see every
  // branch, so there is no data-scope question.
  VIEW_FORENSIC_REPORT: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
} as const satisfies Record<string, OperationRule>;

export type OperationKey = keyof typeof OPERATIONS;

// Step-up auth: privileged operations require TOTP re-entry within the last
// 5 minutes, tracked per session — §6.1.
export const STEP_UP_WINDOW_MS = 5 * 60 * 1000;

export type RbacDecisionInput = {
  role: Role;
  hasPermission: boolean;
  stepUpAt: Date | null;
};

export type RbacDenialReason = 'ROLE_NOT_ELIGIBLE' | 'PERMISSION_MISSING' | 'STEP_UP_REQUIRED';

export type RbacDecision = { allowed: true } | { allowed: false; reason: RbacDenialReason };

// Pure — no I/O, no Date.now() default — so the full §13.2 matrix is testable
// without a database or an Express request.
export const evaluateRbac = (operation: OperationKey, input: RbacDecisionInput, now: Date): RbacDecision => {
  const rule: OperationRule = OPERATIONS[operation];

  if (!rule.roles.includes(input.role)) {
    return { allowed: false, reason: 'ROLE_NOT_ELIGIBLE' };
  }

  if (rule.permission && !input.hasPermission) {
    return { allowed: false, reason: 'PERMISSION_MISSING' };
  }

  if (rule.requireStepUp) {
    if (!input.stepUpAt || now.getTime() - input.stepUpAt.getTime() > STEP_UP_WINDOW_MS) {
      return { allowed: false, reason: 'STEP_UP_REQUIRED' };
    }
  }

  return { allowed: true };
};

// §13: "Permission grants individual sensitive operations per user on top of
// the role" — a grant only means something for a role the matrix lets use it.
// Derived from OPERATIONS so it can never drift from the matrix itself.
export const rolesEligibleForPermission = (permission: Permission): readonly Role[] => {
  const roles = new Set<Role>();
  for (const rule of Object.values(OPERATIONS) as OperationRule[]) {
    if (rule.permission === permission) {
      for (const role of rule.roles) roles.add(role);
    }
  }
  return [...roles];
};
