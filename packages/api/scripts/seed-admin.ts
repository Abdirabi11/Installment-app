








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

  
  
  
  const passwordHash = await hashPassword(ADMIN_PASSWORD);

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({ where: { email: ADMIN_EMAIL } });

    
    
    
    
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
