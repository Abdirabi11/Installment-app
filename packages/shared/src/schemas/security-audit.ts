import { z } from 'zod';

import { paginationSchema } from './common.js';





export const securityEventTypeSchema = z.enum([
  'LOGIN_FAILED',
  'STEP_UP_FAILED',
  'PERMISSION_DENIED',
  'SESSION_REVOKED',
  'MFA_ENROLLMENT_FAILED',
  'RECOVERY_CODE_USED',
  'DUPLICATE_CUSTOMER_BLOCKED',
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
