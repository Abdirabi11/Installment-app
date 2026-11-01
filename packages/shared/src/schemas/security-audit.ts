import { z } from 'zod';

import { paginationSchema } from './common.js';

// §14.1 — the four categories the admin security screen surfaces. Distinct
// from the financial AuditLog's own action vocabulary (plan.activate,
// collection.post, ...); these are auth/authz failures, not business
// mutations.
// STEP_UP_FAILED, MFA_ENROLLMENT_FAILED and RECOVERY_CODE_USED are history
// only: 2FA was removed, but rows written before that stay filterable.
export const securityEventTypeSchema = z.enum([
  'LOGIN_FAILED',
  'STEP_UP_FAILED',
  'PERMISSION_DENIED',
  'SESSION_REVOKED',
  'MFA_ENROLLMENT_FAILED',
  'RECOVERY_CODE_USED',
  'DUPLICATE_CUSTOMER_BLOCKED',
  'PASSWORD_CONFIRMATION_FAILED',
]);
export type SecurityEventTypeInput = z.infer<typeof securityEventTypeSchema>;

export const securityAuditLogQuerySchema = paginationSchema.extend({
  eventType: securityEventTypeSchema.optional(),
  userId: z.string().uuid().optional(),
  ip: z.string().optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
});
export type SecurityAuditLogQueryInput = z.infer<typeof securityAuditLogQuerySchema>;
