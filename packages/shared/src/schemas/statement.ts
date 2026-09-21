import { z } from 'zod';

export const statementQuerySchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
});
export type StatementQueryInput = z.infer<typeof statementQuerySchema>;
