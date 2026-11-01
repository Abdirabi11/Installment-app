import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof loginSchema>;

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
