import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const loginTotpSchema = z.object({
  mfaToken: z.string().min(1),
  code: z.string().length(6),
});
export type LoginTotpInput = z.infer<typeof loginTotpSchema>;

export const stepUpSchema = z.object({
  code: z.string().length(6),
});
export type StepUpInput = z.infer<typeof stepUpSchema>;
