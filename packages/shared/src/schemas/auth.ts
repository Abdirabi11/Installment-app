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

// §6.1 recovery codes: 16 base32 characters (80 bits), shown to the user as
// four dash-separated groups. Input is normalised (case, dashes, spaces)
// before hashing, so a user retyping "abcd efgh ..." still matches.
export const recoveryCodeSchema = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z2-7]{16}$/, 'Invalid recovery code format'));

export const loginRecoveryCodeSchema = z.object({
  mfaToken: z.string().min(1),
  recoveryCode: recoveryCodeSchema,
});
export type LoginRecoveryCodeInput = z.infer<typeof loginRecoveryCodeSchema>;

// Forced enrollment at login (privileged roles without TOTP): the only
// credential is the short-lived enrollment token /auth/login returned.
export const loginEnrollStartSchema = z.object({
  enrollmentToken: z.string().min(1),
});
export type LoginEnrollStartInput = z.infer<typeof loginEnrollStartSchema>;

export const loginEnrollVerifySchema = z.object({
  enrollmentToken: z.string().min(1),
  code: z.string().length(6),
});
export type LoginEnrollVerifyInput = z.infer<typeof loginEnrollVerifySchema>;

// Voluntary enrollment by an already-signed-in user (e.g. a branch manager
// who needs step-up for PERM+2FA operations).
export const totpEnrollVerifySchema = z.object({
  code: z.string().length(6),
});
export type TotpEnrollVerifyInput = z.infer<typeof totpEnrollVerifySchema>;

// Password policy: length is what actually matters against guessing; 128 is
// a sanity cap (Argon2id takes arbitrary input, but a multi-MB "password" is
// a DoS vector, not a credential). The server additionally refuses the
// current password and one containing the account's email name.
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
