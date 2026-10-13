// Standalone CLI — the production bootstrap: the clinic's branches and its
// first staff accounts, nothing else. No customers, files, plans,
// installments, collections or any other business row is ever created here
// (the script only touches Branch, User and the audit log). Sensitive
// permissions (COLLECTION_CANCEL, REFUND_ISSUE, …) are not granted here:
// in the app that is a SYSTEM_ADMIN action behind a fresh 2FA step-up
// (MANAGE_USER_SECURITY), and a bootstrap script must not bypass it.
//
//   Dry run (default) — validates the config and prints what would change:
//     pnpm --filter @alacak-takip/api exec tsx --env-file=.env scripts/seed-production.ts --config ../../production-seed.json
//   Apply:
//     … scripts/seed-production.ts --config ../../production-seed.json --apply
//   Docker (production): see the `seed-production` service in docker-compose.yml.
//
// Who and where come from a JSON config (production-seed.example.json shows
// the shape). It may hold passwords, so it is gitignored and dockerignored
// and is mounted at run time — never committed. Placeholder email domains
// (example.com, *.test, …) are accepted for the current deployment phase
// (client decision, 2026-10-13) and flagged in the output.
//
// Passwords: never in source. A user's optional `password` in the config is
// used as given (client decision, 2026-10-13: a known first-login password);
// it must meet the app's own rule (newPasswordSchema). Without one, the
// account gets a random temporary password (the same generator strength as
// in-app user creation). Either way it is hashed with the project's
// Argon2id (src/security/password.ts) and the account has
// mustChangePassword: the person signs in with it, then must choose their
// own before doing anything else — so a shared first-login password does
// not outlive anyone's first sign-in. The credentials are printed once, as a
// Markdown table, at the end of an --apply run. ACCOUNTING,
// GENERAL_MANAGER and SYSTEM_ADMIN enrol TOTP at first login (§6.1).
//
// Rerunnable: branches are matched by code, users by email (case-
// insensitive). An existing user is left exactly as it is — no password
// reset, no role or branch change; a config that disagrees with it is
// reported and refused rather than silently "fixed". Each new branch and
// user writes its audit row in the same transaction (INV-8), userId null:
// nobody is signed in at bootstrap.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { isBranchScopedRole, newPasswordSchema, roleSchema } from '@alacak-takip/shared';
import { Role, type Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../src/db.js';
import { hashPassword } from '../src/security/password.js';
import { writeAuditLog } from '../src/services/audit.service.js';

// ── Config ─────────────────────────────────────────────────────────────────

// Same rules as Şube Yönetimi's createBranchSchema: code upper-cased.
const branchSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{2,20}$/, 'Branch code: 2–20 letters (A–Z), digits or dashes')
      .transform((s) => s.toUpperCase()),
    name: z.string().trim().min(2).max(100),
  })
  .strict();

// Placeholder domains (example.com, *.test, …): allowed, but reported, so
// they are a visible choice rather than a leftover from the example file.
const PLACEHOLDER_EMAIL = /@(example\.(com|org|net)|[^@]+\.(test|example|invalid|localhost))$/i;

const userSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email()
      .max(254),
    fullName: z.string().trim().min(1).max(200),
    role: roleSchema,
    branchCode: z.string().trim().toUpperCase().optional(),
    // First-login password; omitted → a random one is generated.
    password: newPasswordSchema.optional(),
  })
  .strict()
  .superRefine((u, ctx) => {
    // As createUserSchema: agents and branch managers belong to a branch;
    // accounting, the general manager and the administrator to none.
    if (isBranchScopedRole(u.role) && !u.branchCode) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['branchCode'], message: `${u.role} requires a branchCode` });
    }
    if (!isBranchScopedRole(u.role) && u.branchCode) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['branchCode'], message: `${u.role} is not branch-scoped; omit branchCode` });
    }
  });

const configSchema = z
  .object({
    branches: z.array(branchSchema).min(1),
    users: z.array(userSchema).min(1),
  })
  .strict()
  .superRefine((c, ctx) => {
    const codes = c.branches.map((b) => b.code);
    const dupCode = codes.find((code, i) => codes.indexOf(code) !== i);
    if (dupCode) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['branches'], message: `Branch code ${dupCode} is listed twice` });
    const emails = c.users.map((u) => u.email);
    const dupEmail = emails.find((e, i) => emails.indexOf(e) !== i);
    if (dupEmail) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['users'], message: `${dupEmail} is listed twice` });
    c.users.forEach((u, i) => {
      if (u.branchCode && !codes.includes(u.branchCode)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['users', i, 'branchCode'], message: `Unknown branch ${u.branchCode}` });
      }
    });
    // Someone must be able to manage users and settings from day one.
    if (!c.users.some((u) => u.role === 'SYSTEM_ADMIN')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['users'], message: 'At least one SYSTEM_ADMIN is required' });
    }
  });
type SeedConfig = z.infer<typeof configSchema>;

const parseArgs = (argv: readonly string[]): { configPath: string; apply: boolean } => {
  const i = argv.indexOf('--config');
  const configPath = i >= 0 ? argv[i + 1] : undefined;
  if (!configPath) {
    throw new Error('Usage: seed-production.ts --config <path/to/production-seed.json> [--apply]');
  }
  return { configPath: path.resolve(configPath), apply: argv.includes('--apply') };
};

const loadConfig = async (file: string): Promise<SeedConfig> => {
  const raw: unknown = JSON.parse(await readFile(file, 'utf-8'));
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid config ${file}:\n${issues}`);
  }
  return parsed.data;
};

// ── Seeding ────────────────────────────────────────────────────────────────

// 24 random bytes → 32 base64url characters, as admin.service's
// generateTemporaryPassword (well above newPasswordSchema's 12).
const temporaryPassword = (): string => randomBytes(24).toString('base64url');

type Issued = { email: string; fullName: string; role: Role; branch: string | null; password: string };
type Report = { created: string[]; unchanged: string[]; issued: Issued[] };

const ensureBranches = async (tx: Prisma.TransactionClient, config: SeedConfig, report: Report): Promise<Map<string, string>> => {
  const ids = new Map<string, string>();
  for (const b of config.branches) {
    const existing = await tx.branch.findUnique({ where: { code: b.code } });
    if (existing) {
      if (existing.name !== b.name) {
        throw new Error(`Branch ${b.code} exists as "${existing.name}", config says "${b.name}" — rename it in Şube Yönetimi, not here`);
      }
      ids.set(b.code, existing.id);
      report.unchanged.push(`branch ${b.code} (${b.name})`);
      continue;
    }
    const created = await tx.branch.create({ data: { code: b.code, name: b.name } });
    await writeAuditLog(tx, undefined, {
      userId: null,
      action: 'branch.create',
      entityType: 'Branch',
      entityId: created.id,
      newValue: { code: created.code, name: created.name },
      note: 'production bootstrap (seed-production)',
    });
    ids.set(b.code, created.id);
    report.created.push(`branch ${b.code} (${b.name})`);
  }
  return ids;
};

const ensureUsers = async (
  tx: Prisma.TransactionClient,
  config: SeedConfig,
  branchIds: Map<string, string>,
  hashes: Map<string, { password: string; hash: string }>,
  report: Report,
): Promise<void> => {
  for (const u of config.users) {
    const role = Role[u.role];
    const branchId = u.branchCode ? (branchIds.get(u.branchCode) ?? null) : null;
    const existing = await tx.user.findFirst({ where: { email: { equals: u.email, mode: 'insensitive' } } });
    if (existing) {
      // Never a silent privilege change or password reset on a live account.
      if (existing.role !== role || existing.branchId !== branchId) {
        throw new Error(
          `${u.email} already exists as ${existing.role}${existing.branchId ? ' in another branch' : ''}; config says ${role}${u.branchCode ? ` in ${u.branchCode}` : ''}. Change roles in the admin screen, not here.`,
        );
      }
      report.unchanged.push(`user ${u.email} (${role})`);
      continue;
    }
    const secret = hashes.get(u.email);
    if (!secret) throw new Error(`internal: no password hashed for ${u.email}`);
    const created = await tx.user.create({
      data: { email: u.email, fullName: u.fullName, role, branchId, passwordHash: secret.hash, mustChangePassword: true },
    });
    await writeAuditLog(tx, undefined, {
      userId: null,
      action: 'user.create',
      entityType: 'User',
      entityId: created.id,
      newValue: { email: created.email, fullName: created.fullName, role: created.role, branchId: created.branchId },
      note: 'production bootstrap (seed-production): temporary password issued to the operator',
    });
    report.created.push(`user ${u.email} (${role}${u.branchCode ? `, ${u.branchCode}` : ''})`);
    report.issued.push({ email: u.email, fullName: u.fullName, role, branch: u.branchCode ?? null, password: secret.password });
  }
};

const main = async (): Promise<void> => {
  const { configPath, apply } = parseArgs(process.argv.slice(2));
  const config = await loadConfig(configPath);

  // Production must start empty of business data: this script is for a
  // clean database, and refuses one that already holds customers or files.
  const [customers, files] = await Promise.all([prisma.customer.count(), prisma.receivableFile.count()]);
  if (customers > 0 || files > 0) {
    throw new Error(`Database already holds ${customers} customer(s) and ${files} file(s) — seed-production is only for a clean database.`);
  }

  // Argon2id is deliberately slow: hash before the transaction opens, only
  // for accounts that do not exist yet.
  const existingEmails = new Set(
    (await prisma.user.findMany({ where: { email: { in: config.users.map((u) => u.email), mode: 'insensitive' } }, select: { email: true } })).map((u) =>
      u.email.toLowerCase(),
    ),
  );
  const hashes = new Map<string, { password: string; hash: string }>();
  if (apply) {
    for (const u of config.users) {
      if (existingEmails.has(u.email)) continue;
      const password = u.password ?? temporaryPassword();
      hashes.set(u.email, { password, hash: await hashPassword(password) });
    }
  } else {
    // Dry run: placeholders, so the same code path validates everything.
    for (const u of config.users) hashes.set(u.email, { password: '(issued on --apply)', hash: 'dry-run' });
  }

  const report: Report = { created: [], unchanged: [], issued: [] };
  const DRY_RUN = new Error('dry run');
  try {
    // One transaction: either the whole bootstrap lands, or none of it.
    await prisma.$transaction(
      async (tx) => {
        const branchIds = await ensureBranches(tx, config, report);
        await ensureUsers(tx, config, branchIds, hashes, report);
        if (!apply) throw DRY_RUN; // roll back everything the dry run wrote
      },
      { timeout: 60_000 },
    );
  } catch (err) {
    if (err !== DRY_RUN) throw err;
  }

  console.log(`\nseed-production ${apply ? '(applied)' : '(dry run — nothing written; rerun with --apply)'}`);
  for (const line of report.created) console.log(`  + ${line}`);
  for (const line of report.unchanged) console.log(`  = ${line} — already present, left unchanged`);

  const placeholders = config.users.filter((u) => PLACEHOLDER_EMAIL.test(u.email)).map((u) => u.email);
  if (placeholders.length > 0) {
    console.log(`\n  ! ${placeholders.length} account(s) use a placeholder email domain: ${placeholders.join(', ')}`);
  }

  if (apply && report.issued.length > 0) {
    // A Markdown table, ready to paste. Pipes in a name would break a row.
    const cell = (v: string): string => v.replace(/\|/g, '\\|');
    console.log('\n──────── FIRST-LOGIN CREDENTIALS — shown once ────────');
    console.log('Every account must choose its own password at first login;');
    console.log('ACCOUNTING, GENERAL_MANAGER and SYSTEM_ADMIN also enrol 2FA.\n');
    console.log('| Role | Name | Branch | Email | Password |');
    console.log('|---|---|---|---|---|');
    for (const i of report.issued) {
      console.log(`| ${i.role} | ${cell(i.fullName)} | ${i.branch ?? '—'} | ${i.email} | \`${i.password}\` |`);
    }
    console.log('');
  }
};

main()
  .catch((err: unknown) => {
    console.error('seed-production: failed —', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
