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




export const recoveryCodeSchema = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z2-7]{16}$/, 'Invalid recovery code format'));

export const loginRecoveryCodeSchema = z.object({
  mfaToken: z.string().min(1),
  recoveryCode: recoveryCodeSchema,
});
export type LoginRecoveryCodeInput = z.infer<typeof loginRecoveryCodeSchema>;



export const loginEnrollStartSchema = z.object({
  enrollmentToken: z.string().min(1),
});
export type LoginEnrollStartInput = z.infer<typeof loginEnrollStartSchema>;

export const loginEnrollVerifySchema = z.object({
  enrollmentToken: z.string().min(1),
  code: z.string().length(6),
});
export type LoginEnrollVerifyInput = z.infer<typeof loginEnrollVerifySchema>;



export const totpEnrollVerifySchema = z.object({
  code: z.string().length(6),
});
export type TotpEnrollVerifyInput = z.infer<typeof totpEnrollVerifySchema>;





export const newPasswordSchema = z.string().min(12, 'Password must be at least 12 characters').max(128);

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: newPasswordSchema,
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    message: 'New password must differ from the current one',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
