// Standalone CLI — provisions the first SYSTEM_ADMIN user, or rotates its
// password on rerun. Never imported by server.ts/worker.ts: it only runs as
// a deliberate operator action, via `pnpm run seed` (local dev, reads
// packages/api/.env like the `dev` script) or `docker compose run --rm
// seed` (production — see root README's "First admin user" section).
//
// No shared password-strength schema exists in the codebase yet (only
// auth.ts's `z.string().min(1)` login check) — ADMIN_PASSWORD's min(12)
// below is this script's own minimal sanity floor, not a stand-in for one.
import { z } from 'zod';

import { prisma } from '../src/db.js';
import { hashPassword } from '../src/security/password.js';
import { writeAuditLog } from '../src/services/audit.service.js';

const envSchema = z.object({
  ADMIN_EMAIL: z.string().email('ADMIN_EMAIL must be a valid email address'),
  ADMIN_PASSWORD: z.string().min(12, 'ADMIN_PASSWORD must be at least 12 characters'),
});

const main = async (): Promise<void> => {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = envSchema.parse(process.env);

  // Hashed before the transaction opens — Argon2id (memoryCost 65536) is a
  // deliberately expensive CPU-bound step and has no business holding a
  // Postgres transaction/lock open while it runs.
  const passwordHash = await hashPassword(ADMIN_PASSWORD);

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({ where: { email: ADMIN_EMAIL } });

    // Idempotent, but never a silent privilege escalation: if ADMIN_EMAIL
    // already belongs to a non-admin account, refuse to touch it rather
    // than overwriting a stranger's password and promoting them to
    // SYSTEM_ADMIN because an operator reused an email by mistake.
    if (existing && existing.role !== 'SYSTEM_ADMIN') {
      throw new Error(
        `A user with email "${ADMIN_EMAIL}" already exists with role ${existing.role}, not SYSTEM_ADMIN. ` +
          'Refusing to change its role or password — use a different ADMIN_EMAIL, or fix this by hand in Postgres if it was really meant to be the admin account.',
      );
    }

    const user = existing
      ? await tx.user.update({
          where: { id: existing.id },
          data: { passwordHash, isActive: true },
        })
      : await tx.user.create({
          data: {
            email: ADMIN_EMAIL,
            passwordHash,
            fullName: 'System Administrator',
            role: 'SYSTEM_ADMIN',
            isActive: true,
          },
        });

    // INV-8: audit row commits/rolls back atomically with the user write.
    // userId: null — no operator is authenticated yet at bootstrap time, so
    // this is a system-initiated action, not one attributable to a user
    // row. Never logs the password or its hash.
    await writeAuditLog(tx, undefined, {
      userId: null,
      action: existing ? 'user.seed_admin_rotated' : 'user.seed_admin_created',
      entityType: 'User',
      entityId: user.id,
      newValue: { email: user.email, role: user.role },
    });

    return { user, wasExisting: existing !== null };
  });

  console.log(
    `seed-admin: ${result.wasExisting ? 'rotated password for existing' : 'created new'} SYSTEM_ADMIN user "${result.user.email}" (id: ${result.user.id}).`,
  );
};

main()
  .catch((err: unknown) => {
    console.error('seed-admin: failed —', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
