import { Permission, Role } from '@prisma/client';






export type OperationRule = {
  roles: readonly Role[];
  permission?: Permission;
  requireStepUp?: boolean;
};

export const OPERATIONS = {
  VIEW_FILE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  
  
  VIEW_STATEMENT: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  
  
  CREATE_FILE: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  
  
  
  MANAGE_PLAN: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  POST_COLLECTION: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  
  
  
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
  
  
  
  
  
  MANAGE_CUSTOMER_BRANCH_ACCESS: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  
  
  
  VIEW_OWN_NOTIFICATIONS: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER, Role.SYSTEM_ADMIN],
  },
  
  
  
  
  
  
  
  TERMINATE_SESSIONS: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  
  
  
  
  VIEW_FINANCIAL_AUDIT: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  
  
  MANAGE_BRANCHES: {
    roles: [Role.SYSTEM_ADMIN, Role.GENERAL_MANAGER],
  },
  
  
  
  
  
  MANAGE_USER_SECURITY: {
    roles: [Role.SYSTEM_ADMIN],
    requireStepUp: true,
  },
  
  
  MANAGE_WEBHOOKS: {
    roles: [Role.SYSTEM_ADMIN],
  },
  
  
  
  
  CREATE_WEBHOOK: {
    roles: [Role.SYSTEM_ADMIN],
    requireStepUp: true,
  },
  
  
  
  VIEW_DASHBOARD: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  VIEW_REPORTS: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  
  
  
  EXPORT_REPORT: {
    roles: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
  
  
  
  VIEW_FORENSIC_REPORT: {
    roles: [Role.ACCOUNTING, Role.GENERAL_MANAGER],
  },
} as const satisfies Record<string, OperationRule>;

export type OperationKey = keyof typeof OPERATIONS;



export const STEP_UP_WINDOW_MS = 5 * 60 * 1000;

export type RbacDecisionInput = {
  role: Role;
  hasPermission: boolean;
  stepUpAt: Date | null;
};

export type RbacDenialReason = 'ROLE_NOT_ELIGIBLE' | 'PERMISSION_MISSING' | 'STEP_UP_REQUIRED';

export type RbacDecision = { allowed: true } | { allowed: false; reason: RbacDenialReason };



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




export const rolesEligibleForPermission = (permission: Permission): readonly Role[] => {
  const roles = new Set<Role>();
  for (const rule of Object.values(OPERATIONS) as OperationRule[]) {
    if (rule.permission === permission) {
      for (const role of rule.roles) roles.add(role);
    }
  }
  return [...roles];
};
