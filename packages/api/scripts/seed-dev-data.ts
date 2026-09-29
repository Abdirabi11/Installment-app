// Development data seeder — a realistic, time-travelled book of business so
// the dashboard, aging report, statements and CRM timelines have something
// to show.
//
//   pnpm --filter @alacak-takip/api run seed:dev        (reads packages/api/.env)
//
// Safety: refuses to run unless NODE_ENV is explicitly "development" AND
// DATABASE_URL points at a local database. Every run first WIPES all
// business data (customers, files, plans, collections, ledger, advances,
// refunds, promises, tasks, interactions, documents, …) and the users /
// branches a previous run created (…@dev.alacak.test, owner@example.com,
// accounting*@example.com, DEV-*), so it can be re-run for a fresh state.
// Admin accounts and anything else are untouched.
//
// Standard logins (password AgentPassword2026!): owner@example.com — the
// clinic owner, GENERAL_MANAGER with every permission the operation matrix
// allows that role (§13.2); accounting@example.com — ACCOUNTING lead, plus
// accounting.staff1/2@example.com (ACCOUNTING, no extra permissions). Both
// roles require TOTP, enrolled on first login.
// audit_logs rows stay: they are append-only by design (INV-9).
//
// Every financial fact is produced by the real services — createFile,
// activatePlan, postCollection, applyAdvance, issueRefund, cancelCollection,
// evaluatePromises, dailyStatusSweep — called with `now` set in the past.
// Ledger entries, allocations, advances, receipt numbers and installment
// statuses are therefore exactly what production would have written; the
// script ends by running the nightly reconciliation and fails if it finds
// a single mismatch.
import { randomUUID } from 'node:crypto';

import {
  activatePlanSchema,
  applyAdvanceSchema,
  createCustomerSchema,
  createFileSchema,
  createInteractionSchema,
  createPlanSchema,
  createPromiseSchema,
  createTaskSchema,
  issueRefundSchema,
  postCollectionSchema,
  updatePromiseSchema,
  type LocalDateInput,
} from '@alacak-takip/shared';
import type { PaymentMethod, Permission, Role } from '@prisma/client';

import { prisma } from '../src/db.js';
import { redis } from '../src/redis.js';
import type { AuthContext } from '../src/security/authContext.js';
import { hashPassword } from '../src/security/password.js';
import { rolesEligibleForPermission } from '../src/security/rbac.js';
import { agingTaskGenerator, dailyStatusSweep } from '../src/services/aging.service.js';
import { writeAuditLog } from '../src/services/audit.service.js';
import { cancelCollection, postCollection } from '../src/services/collection.service.js';
import { createCustomer } from '../src/services/customer.service.js';
import { createFile } from '../src/services/file.service.js';
import { applyAdvance, issueRefund } from '../src/services/financial.service.js';
import { createInteraction } from '../src/services/interaction.service.js';
import { activatePlan, createPlan } from '../src/services/plan.service.js';
import { cancelPromise, createPromise, evaluatePromises } from '../src/services/promise.service.js';
import { runNightlyReconciliation } from '../src/services/reconciliation.service.js';
import { createTask, updateTask } from '../src/services/task.service.js';

const PASSWORD = 'AgentPassword2026!';
const EMAIL_DOMAIN = 'dev.alacak.test';
// The standard demo logins, outside EMAIL_DOMAIN so they are easy to type.
const OWNER_EMAIL = 'owner@example.com';
const ACCOUNTING_EMAIL = 'accounting@example.com';
// The rest of the accounting team: the role only, no sensitive permissions
// (refunds and cancellations stay with the lead, accounting@example.com).
const ACCOUNTING_STAFF = [
  { email: 'accounting.staff1@example.com', fullName: 'Burak Aydın' },
  { email: 'accounting.staff2@example.com', fullName: 'Selin Koç' },
];
const STANDARD_EMAILS = [OWNER_EMAIL, ACCOUNTING_EMAIL, ...ACCOUNTING_STAFF.map((a) => a.email)];
// Everything the operation matrix (§13.2) lets a GENERAL_MANAGER do on
// top of the role baseline. Each still needs a fresh TOTP step-up at use.
const OWNER_PERMISSIONS: Permission[] = [
  'RESTRUCTURE_APPROVE',
  'COLLECTION_CANCEL',
  'REFUND_ISSUE',
  'DEBT_REDUCE',
  'DEBT_WRITE_OFF',
  'DUE_DATE_CHANGE',
  'LEGAL_TRANSFER',
  'FILE_CLOSE',
];
const BRANCH_PREFIX = 'DEV-';
const META = { ip: '127.0.0.1', userAgent: 'seed-dev-data' } as const;

// ══════════ Safety ══════════
const assertSafeToRun = (): void => {
  if (process.env['NODE_ENV'] !== 'development') {
    throw new Error(`Refusing to seed: NODE_ENV is "${process.env['NODE_ENV'] ?? '(unset)'}", not "development". This script wipes business data.`);
  }
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('Refusing to seed: DATABASE_URL is not set.');
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const localHosts = ['localhost', '127.0.0.1', '::1', 'postgres', 'db'];
  if (!localHosts.includes(host) && process.env['SEED_ALLOW_NONLOCAL_DB'] !== 'true') {
    throw new Error(`Refusing to seed: DATABASE_URL host "${host}" is not local. Set SEED_ALLOW_NONLOCAL_DB=true only if you are certain it is a throwaway database.`);
  }
};

// ══════════ Time — everything relative to the real "today" ══════════
// Business days are UTC calendar dates, exactly as the services compute them
// (localDate.util.ts toLocalDate); events are stamped 10:00–17:00 Istanbul.
const NOW = new Date();
const DAY_MS = 86_400_000;
const utcMidnight = Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate());
/** A LocalDate `offset` days from today (negative = past). */
const ld = (offset: number): LocalDateInput => {
  const d = new Date(utcMidnight + offset * DAY_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};
/** An instant on day `offset` at hh:mm Istanbul (UTC+3). Never in the future. */
const at = (offset: number, hh = 10, mm = 0): Date => {
  const t = new Date(utcMidnight + offset * DAY_MS + (hh - 3) * 3_600_000 + mm * 60_000);
  return t.getTime() > NOW.getTime() ? new Date(NOW.getTime() - 60_000) : t;
};
const dayOffsetOf = (d: Date): number => Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - utcMidnight) / DAY_MS);

// Deterministic "randomness" — the same data on every run.
let seed = 20260929;
const rand = (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;

// A checksum-valid (but fictitious) TCKN.
const tckn = (): string => {
  const d = [1 + Math.floor(rand() * 9), ...Array.from({ length: 8 }, () => Math.floor(rand() * 10))];
  const odd = (d[0] ?? 0) + (d[2] ?? 0) + (d[4] ?? 0) + (d[6] ?? 0) + (d[8] ?? 0);
  const even = (d[1] ?? 0) + (d[3] ?? 0) + (d[5] ?? 0) + (d[7] ?? 0);
  const d10 = (((odd * 7 - even) % 10) + 10) % 10;
  const d11 = (d.reduce((s, x) => s + x, 0) + d10) % 10;
  return [...d, d10, d11].join('');
};
const vkn = (): string => String(1_000_000_000 + Math.floor(rand() * 8_999_999_999)).slice(0, 10);

// ══════════ Wipe ══════════
const wipe = async (): Promise<void> => {
  const seededUsers = (
    await prisma.user.findMany({ where: { OR: [{ email: { endsWith: `@${EMAIL_DOMAIN}` } }, { email: { in: STANDARD_EMAILS } }] }, select: { id: true } })
  ).map((u) => u.id);
  // Children before parents; everything business-side goes.
  await prisma.reconciliationFinding.deleteMany({});
  await prisma.domainEventLog.deleteMany({});
  await prisma.notificationDeliveryLog.deleteMany({});
  await prisma.documentAccess.deleteMany({});
  await prisma.document.deleteMany({});
  await prisma.legalCase.deleteMany({});
  await prisma.restructureRequest.deleteMany({});
  await prisma.interaction.deleteMany({});
  await prisma.collectionTask.deleteMany({});
  await prisma.paymentPromise.deleteMany({});
  await prisma.refund.deleteMany({});
  await prisma.collectionAllocation.deleteMany({});
  await prisma.ledgerEntry.deleteMany({});
  await prisma.collection.updateMany({ data: { replacesId: null, fundedByAdvanceId: null } });
  await prisma.collection.deleteMany({});
  await prisma.customerAdvance.deleteMany({});
  await prisma.installment.deleteMany({});
  await prisma.installmentPlan.deleteMany({});
  await prisma.receivableFile.deleteMany({});
  await prisma.customer.deleteMany({});
  await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: seededUsers } } });
  await prisma.recoveryCode.deleteMany({ where: { userId: { in: seededUsers } } });
  await prisma.userPermission.deleteMany({ where: { userId: { in: seededUsers } } });
  await prisma.session.deleteMany({ where: { userId: { in: seededUsers } } });
  await prisma.user.deleteMany({ where: { id: { in: seededUsers } } });
  await prisma.branch.deleteMany({ where: { code: { startsWith: BRANCH_PREFIX }, users: { none: {} } } });
  // Dashboard aggregates are cached in Redis (60 s) — drop them.
  const keys = await redis.keys('dashboard:v1:*');
  if (keys.length > 0) await redis.del(...keys);
  console.log(`• wiped business data and ${seededUsers.length} previously seeded users`);
};

// ══════════ Organisation ══════════
type Actor = { id: string; name: string; auth: AuthContext };
const actor = (id: string, name: string, role: Role, branchId: string | null): Actor => ({
  id,
  name,
  auth: { userId: id, role, branchId, sessionId: randomUUID() },
});

const seedOrganisation = async () => {
  const ist = await prisma.branch.create({ data: { code: `${BRANCH_PREFIX}IST`, name: 'İstanbul Kadıköy Şubesi' } });
  const ank = await prisma.branch.create({ data: { code: `${BRANCH_PREFIX}ANK`, name: 'Ankara Çankaya Şubesi' } });
  const passwordHash = await hashPassword(PASSWORD);
  const grantor = (await prisma.user.findFirst({ where: { role: 'SYSTEM_ADMIN' }, select: { id: true } }))?.id;

  // `login` is a full address or a name under EMAIL_DOMAIN. Permission
  // grants go the way admin.service's grantPermission does them: only to a
  // role the matrix makes eligible, each with its permission.grant audit
  // row in the same transaction (§13, INV-8).
  const mk = async (login: string, fullName: string, role: Role, branchId: string | null, permissions: Permission[] = []): Promise<Actor> => {
    const email = login.includes('@') ? login : `${login}@${EMAIL_DOMAIN}`;
    for (const permission of permissions) {
      if (!rolesEligibleForPermission(permission).includes(role)) {
        throw new Error(`seed: ${permission} does not apply to role ${role}`);
      }
    }
    const id = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { email, fullName, role, branchId, passwordHash, mustChangePassword: false, isActive: true },
      });
      for (const permission of permissions) {
        const grantedBy = grantor ?? u.id;
        await tx.userPermission.create({ data: { userId: u.id, permission, grantedBy } });
        await writeAuditLog(tx, undefined, {
          userId: grantedBy,
          action: 'permission.grant',
          entityType: 'UserPermission',
          entityId: `${u.id}:${permission}`,
          newValue: { targetUserId: u.id, permission, grantedBy, expiresAt: null },
          ip: META.ip,
          userAgent: META.userAgent,
          note: 'Geliştirme verisi (seed:dev)',
        });
      }
      return u.id;
    });
    return actor(id, fullName, role, branchId);
  };
  const ayse = await mk('ayse.yilmaz', 'Ayşe Yılmaz', 'COLLECTION_AGENT', ist.id);
  const mehmet = await mk('mehmet.demir', 'Mehmet Demir', 'COLLECTION_AGENT', ist.id);
  const zeynep = await mk('zeynep.arslan', 'Zeynep Arslan', 'COLLECTION_AGENT', ank.id);
  const hakan = await mk('hakan.celik', 'Hakan Çelik', 'BRANCH_MANAGER', ist.id, ['COLLECTION_CANCEL', 'DUE_DATE_CHANGE', 'FILE_CLOSE']);
  const elif = await mk(ACCOUNTING_EMAIL, 'Elif Şahin', 'ACCOUNTING', null, ['REFUND_ISSUE', 'COLLECTION_CANCEL']);
  for (const staff of ACCOUNTING_STAFF) await mk(staff.email, staff.fullName, 'ACCOUNTING', null);
  const owner = await mk(OWNER_EMAIL, 'Kemal Öztürk', 'GENERAL_MANAGER', null, OWNER_PERMISSIONS);
  console.log(`• 2 branches, 3 agents, 1 branch manager, ${1 + ACCOUNTING_STAFF.length} accounting users, 1 owner (general manager)`);
  return { ist, ank, ayse, mehmet, zeynep, hakan, elif, owner };
};

// ══════════ Customers ══════════
type CustomerSpec = {
  no: string;
  type: 'INDIVIDUAL' | 'COMPANY';
  name: string;
  phone: string;
  email?: string;
  address: string;
  branch: 'ist' | 'ank';
  agent: 'ayse' | 'mehmet' | 'zeynep';
  consent: boolean;
  sinceDays: number; // customer since
};

const CUSTOMERS: readonly CustomerSpec[] = [
  { no: 'DEV-C001', type: 'INDIVIDUAL', name: 'Ahmet Kaya', phone: '05321234501', email: 'ahmet.kaya@example.com', address: 'Caferağa Mah. Moda Cad. No:12 D:4, Kadıköy/İstanbul', branch: 'ist', agent: 'ayse', consent: true, sinceDays: 200 },
  { no: 'DEV-C002', type: 'INDIVIDUAL', name: 'Fatma Öztürk', phone: '05331234502', address: 'Fenerbahçe Mah. Bağdat Cad. No:210, Kadıköy/İstanbul', branch: 'ist', agent: 'ayse', consent: true, sinceDays: 190 },
  { no: 'DEV-C003', type: 'COMPANY', name: 'Anadolu Yapı Malzemeleri Ltd. Şti.', phone: '02164441003', email: 'muhasebe@anadoluyapi.example.com', address: 'Kozyatağı Mah. Değirmen Sok. No:18, Kadıköy/İstanbul', branch: 'ist', agent: 'ayse', consent: true, sinceDays: 170 },
  { no: 'DEV-C004', type: 'INDIVIDUAL', name: 'Mustafa Aydın', phone: '05441234504', address: 'Osmanağa Mah. Söğütlüçeşme Cad. No:44, Kadıköy/İstanbul', branch: 'ist', agent: 'mehmet', consent: false, sinceDays: 185 },
  { no: 'DEV-C005', type: 'INDIVIDUAL', name: 'Emine Çelik', phone: '05051234505', email: 'emine.celik@example.com', address: 'Göztepe Mah. Tütüncü Mehmet Efendi Cad. No:7, Kadıköy/İstanbul', branch: 'ist', agent: 'mehmet', consent: true, sinceDays: 140 },
  { no: 'DEV-C006', type: 'COMPANY', name: 'Boğaziçi Diş Kliniği A.Ş.', phone: '02165551006', email: 'finans@bogazicidis.example.com', address: 'Acıbadem Mah. Çeçen Sok. No:25, Üsküdar/İstanbul', branch: 'ist', agent: 'mehmet', consent: true, sinceDays: 120 },
  { no: 'DEV-C007', type: 'INDIVIDUAL', name: 'Hüseyin Şahin', phone: '05361234507', address: 'Rasimpaşa Mah. Rıhtım Cad. No:3, Kadıköy/İstanbul', branch: 'ist', agent: 'ayse', consent: true, sinceDays: 95 },
  { no: 'DEV-C008', type: 'INDIVIDUAL', name: 'Hatice Arslan', phone: '05421234508', email: 'hatice.arslan@example.com', address: 'Suadiye Mah. Plaj Yolu Sok. No:16, Kadıköy/İstanbul', branch: 'ist', agent: 'mehmet', consent: true, sinceDays: 60 },
  { no: 'DEV-C009', type: 'INDIVIDUAL', name: 'İbrahim Doğan', phone: '05301234509', address: 'Kızılay Mah. Atatürk Blv. No:101, Çankaya/Ankara', branch: 'ank', agent: 'zeynep', consent: true, sinceDays: 200 },
  { no: 'DEV-C010', type: 'COMPANY', name: 'Başkent Mobilya San. ve Tic. A.Ş.', phone: '03124441010', email: 'cari@baskentmobilya.example.com', address: 'Ostim OSB Mah. 1203. Cad. No:5, Yenimahalle/Ankara', branch: 'ank', agent: 'zeynep', consent: true, sinceDays: 180 },
  { no: 'DEV-C011', type: 'INDIVIDUAL', name: 'Zehra Kılıç', phone: '05551234511', email: 'zehra.kilic@example.com', address: 'Bahçelievler Mah. 7. Cad. No:22, Çankaya/Ankara', branch: 'ank', agent: 'zeynep', consent: false, sinceDays: 150 },
  { no: 'DEV-C012', type: 'INDIVIDUAL', name: 'Osman Yıldız', phone: '05061234512', address: 'Ayrancı Mah. Güvenlik Cad. No:66, Çankaya/Ankara', branch: 'ank', agent: 'zeynep', consent: true, sinceDays: 110 },
  { no: 'DEV-C013', type: 'COMPANY', name: 'Ege Tekstil Dış Ticaret Ltd. Şti.', phone: '02324441013', email: 'odeme@egetekstil.example.com', address: 'Alsancak Mah. Kıbrıs Şehitleri Cad. No:140, Konak/İzmir', branch: 'ank', agent: 'zeynep', consent: true, sinceDays: 70 },
  { no: 'DEV-C014', type: 'INDIVIDUAL', name: 'Elif Aksoy', phone: '05391234514', address: 'Moda Mah. Şair Nefi Sok. No:9, Kadıköy/İstanbul', branch: 'ist', agent: 'ayse', consent: true, sinceDays: 12 },
];

// ══════════ Files, plans and history ══════════
type PlanSpec = { count: number; firstDue: number; interval?: 'MONTHLY' | 'WEEKLY' };
type Payment = { day: number; amount: bigint; method: PaymentMethod; mode?: 'TARGET_LAST_OPEN' | 'MANUAL_TWO'; advance?: 'ADVANCE'; note?: string };
type FileSpec = {
  customer: string;
  description: string;
  type: 'PRODUCT' | 'SERVICE' | 'TREATMENT' | 'CONTRACT' | 'CURRENT_ACCOUNT';
  total: bigint; // TRY minor units
  downPayment?: bigint;
  openedDay: number; // activation day (negative = past)
  plan: PlanSpec;
  // Given the installments (seq, due offset, amount), what was paid when.
  payments: (inst: ReadonlyArray<{ seq: number; due: number; amount: bigint }>) => Payment[];
};

const TL = (n: number): bigint => BigInt(Math.round(n * 100));
const METHODS: readonly PaymentMethod[] = ['CASH', 'TRANSFER', 'EFT', 'CREDIT_CARD'];
const before = (inst: { due: number }, days: number) => inst.due - days;

// Pay each installment due by today, on the due date or up to 3 days before.
const onTime = (inst: ReadonlyArray<{ seq: number; due: number; amount: bigint }>): Payment[] =>
  inst.filter((i) => i.due <= 0).map((i) => ({ day: before(i, Math.floor(rand() * 4)), amount: i.amount, method: pick(METHODS) }));
// Paid the first n, then stopped.
const stoppedAfter = (n: number) => (inst: ReadonlyArray<{ seq: number; due: number; amount: bigint }>): Payment[] => onTime(inst).slice(0, n);

const FILES: readonly FileSpec[] = [
  // ── Six months in, stopped paying after two: 3–4 months overdue (90+ bucket) ──
  { customer: 'DEV-C001', description: 'Buzdolabı + Çamaşır Makinesi', type: 'PRODUCT', total: TL(36_000), openedDay: -182, plan: { count: 12, firstDue: -165 }, payments: stoppedAfter(2) },
  // ── Paid late every month, then only half: PARTIAL_OVERDUE ──
  {
    customer: 'DEV-C002', description: 'Ortodonti Tedavisi', type: 'TREATMENT', total: TL(24_000), openedDay: -175, plan: { count: 8, firstDue: -160 },
    payments: (inst) => [
      ...inst.filter((i) => i.due <= -40).map((i) => ({ day: i.due + 12 + Math.floor(rand() * 10), amount: i.amount, method: pick(METHODS) })),
      { day: -8, amount: TL(1_500), method: 'CASH' as const, note: 'Taksidin yarısı' },
    ],
  },
  // ── Company, large file, never paid a single installment: everything overdue ──
  { customer: 'DEV-C003', description: 'İnşaat malzemesi cari hesap', type: 'CURRENT_ACCOUNT', total: TL(185_000), downPayment: TL(25_000), openedDay: -150, plan: { count: 10, firstDue: -120 }, payments: () => [] },
  // ── Perfectly on time ──
  { customer: 'DEV-C004', description: 'Klima (3 adet)', type: 'PRODUCT', total: TL(54_000), downPayment: TL(9_000), openedDay: -180, plan: { count: 9, firstDue: -150 }, payments: onTime },
  // ── Paid off in full → COMPLETED ──
  {
    customer: 'DEV-C005', description: 'Diş implantı', type: 'TREATMENT', total: TL(18_000), openedDay: -130, plan: { count: 4, firstDue: -110 },
    payments: (inst) => inst.map((i) => ({ day: Math.min(before(i, 2), -3), amount: i.amount, method: 'CREDIT_CARD' as const })),
  },
  // ── Overpaid the last installment → COMPLETED + an ADVANCE left over (untouched) ──
  {
    customer: 'DEV-C006', description: 'Klinik ekipman kiralama', type: 'CONTRACT', total: TL(60_000), openedDay: -115, plan: { count: 3, firstDue: -90 },
    payments: (inst) => inst.map((i, n) => ({ day: before(i, 1), amount: n === inst.length - 1 ? i.amount + TL(2_750) : i.amount, method: 'TRANSFER' as const, ...(n === inst.length - 1 ? { advance: 'ADVANCE' as const } : {}) })),
  },
  // ── Two missed, then a TARGETED payment on the newest (older overdue acknowledged) ──
  {
    customer: 'DEV-C007', description: 'Laptop + Yazıcı', type: 'PRODUCT', total: TL(42_000), openedDay: -92, plan: { count: 6, firstDue: -75 },
    payments: (inst) => [{ day: -5, amount: inst[2]?.amount ?? 0n, method: 'EFT' as const, mode: 'TARGET_LAST_OPEN' as const, note: 'Müşteri 3. taksidi ödemek istedi' }],
  },
  // ── Recent, on time so far ──
  { customer: 'DEV-C008', description: 'Mutfak dolabı', type: 'PRODUCT', total: TL(30_000), openedDay: -58, plan: { count: 6, firstDue: -30 }, payments: onTime },
  // ── Ankara: overdue since ~3 months, a MANUAL split once ──
  {
    customer: 'DEV-C009', description: 'Oto servis bakım paketi', type: 'SERVICE', total: TL(21_000), openedDay: -190, plan: { count: 7, firstDue: -170 },
    payments: (inst) => [
      ...onTime(inst).slice(0, 3),
      { day: (inst[3]?.due ?? -80) + 20, amount: (inst[3]?.amount ?? 0n) / 2n + (inst[4]?.amount ?? 0n) / 2n, method: 'CASH' as const, mode: 'MANUAL_TWO' as const, note: 'İki taksite bölerek ödedi' },
      // Today — so "collected today" on the dashboard is not zero.
      { day: 0, amount: TL(1_000), method: 'TRANSFER' as const, note: 'Havale dekontu kontrol edildi' },
    ],
  },
  // ── Company, on time; its overpayment later applied to a second file ──
  {
    customer: 'DEV-C010', description: 'Showroom mobilya siparişi #1', type: 'PRODUCT', total: TL(96_000), downPayment: TL(16_000), openedDay: -178, plan: { count: 4, firstDue: -150 },
    payments: (inst) => inst.map((i, n) => ({ day: before(i, 2), amount: n === inst.length - 1 ? i.amount + TL(5_000) : i.amount, method: 'TRANSFER' as const, ...(n === inst.length - 1 ? { advance: 'ADVANCE' as const } : {}) })),
  },
  { customer: 'DEV-C010', description: 'Showroom mobilya siparişi #2', type: 'PRODUCT', total: TL(48_000), openedDay: -40, plan: { count: 6, firstDue: -10 }, payments: () => [] },
  // ── 30-ish days overdue ──
  { customer: 'DEV-C011', description: 'Cilt bakım kürü', type: 'TREATMENT', total: TL(9_600), openedDay: -148, plan: { count: 6, firstDue: -125 }, payments: stoppedAfter(4) },
  // ── On time, weekly plan ──
  { customer: 'DEV-C012', description: 'Özel ders paketi', type: 'SERVICE', total: TL(8_400), openedDay: -100, plan: { count: 12, firstDue: -84, interval: 'WEEKLY' }, payments: onTime },
  // ── Company, 60-ish days overdue ──
  { customer: 'DEV-C013', description: 'Kumaş tedariki', type: 'CURRENT_ACCOUNT', total: TL(72_000), openedDay: -68, plan: { count: 4, firstDue: -60 }, payments: stoppedAfter(1) },
  // ── Brand new, first due next month ──
  { customer: 'DEV-C014', description: 'Televizyon', type: 'PRODUCT', total: TL(27_000), downPayment: TL(3_000), openedDay: -6, plan: { count: 8, firstDue: 24 }, payments: () => [] },
];

type SeededFile = { id: string; fileNo: string; customerId: string; agent: Actor; spec: FileSpec; installments: Array<{ id: string; seq: number; due: number; amount: bigint }> };

const seedFilesAndHistory = async (org: Awaited<ReturnType<typeof seedOrganisation>>, customers: Map<string, { id: string; agent: Actor; branchId: string }>) => {
  const files: SeededFile[] = [];
  let collections = 0;
  const posted: Array<{ fileId: string; collectionId: string; day: number }> = [];

  for (const spec of FILES) {
    const c = customers.get(spec.customer);
    if (!c) throw new Error(`unknown customer ${spec.customer}`);
    const openedAt = at(spec.openedDay, 11, 15);
    const file = await createFile(
      c.agent.auth,
      createFileSchema.parse({
        customerId: c.id,
        branchId: c.branchId,
        assignedUserId: c.agent.id,
        type: spec.type,
        description: spec.description,
        currency: 'TRY',
        totalAmount: spec.total.toString(),
        ...(spec.downPayment ? { downPayment: spec.downPayment.toString() } : {}),
      }),
      undefined,
      META,
      openedAt,
    );
    const plan = await createPlan(
      c.agent.auth,
      file.id,
      createPlanSchema.parse({ planType: 'EQUAL', count: spec.plan.count, intervalType: spec.plan.interval ?? 'MONTHLY', firstDueDate: ld(spec.plan.firstDue) }),
      undefined,
      META,
    );
    const active = await activatePlan(c.agent.auth, file.id, plan.id, activatePlanSchema.parse(spec.downPayment ? { downPaymentMethod: 'CASH' } : {}), undefined, META, openedAt);
    const installments = active.installments.map((i) => ({ id: i.id, seq: i.seq, due: dayOffsetOf(new Date(i.dueDate)), amount: BigInt(i.amount) }));
    const seeded: SeededFile = { id: file.id, fileNo: file.fileNo, customerId: c.id, agent: c.agent, spec, installments };
    files.push(seeded);

    // History, oldest first, each posted "on the day".
    const payments = spec.payments(installments).filter((p) => p.amount > 0n && p.day <= 0 && p.day >= spec.openedDay).sort((a, b) => a.day - b.day);
    for (const p of payments) {
      const current = await prisma.installment.findMany({ where: { planId: plan.id }, orderBy: { seq: 'asc' } });
      const open = current.filter((i) => i.amount.greaterThan(i.paidAmount));
      let mode: Record<string, unknown> = { kind: 'AUTO' };
      let acknowledged = false;
      if (p.mode === 'TARGET_LAST_OPEN' && open.length > 0) {
        const target = open.find((i) => dayOffsetOf(i.dueDate) >= p.day) ?? open[open.length - 1];
        mode = { kind: 'TARGETED', installmentId: target?.id };
        acknowledged = true;
      }
      if (p.mode === 'MANUAL_TWO' && open.length >= 2) {
        const [a, b] = [open[0], open[1]];
        const half = p.amount / 2n;
        mode = { kind: 'MANUAL', splits: [{ installmentId: a?.id, amount: half.toString() }, { installmentId: b?.id, amount: (p.amount - half).toString() }] };
      }
      const res = await postCollection(
        c.agent.auth,
        file.id,
        postCollectionSchema.parse({
          amount: p.amount.toString(),
          paidAt: ld(p.day),
          method: p.method,
          mode,
          ...(p.note ? { description: p.note } : {}),
          ...(p.advance ? { remainderDisposition: { kind: p.advance } } : {}),
          ...(acknowledged ? { targetedAcknowledged: true } : {}),
        }),
        randomUUID(),
        undefined,
        META,
        at(p.day, 10 + Math.floor(rand() * 6), Math.floor(rand() * 60)),
      );
      posted.push({ fileId: file.id, collectionId: res.id, day: p.day });
      collections++;
    }
  }

  // A mistaken payment, cancelled by the branch manager the next day
  // (REVERSAL in the ledger — the statement shows both).
  const onTimeFile = files.find((f) => f.spec.customer === 'DEV-C008');
  if (onTimeFile) {
    const oops = await postCollection(
      onTimeFile.agent.auth,
      onTimeFile.id,
      postCollectionSchema.parse({ amount: TL(1_000).toString(), paidAt: ld(-20), method: 'CASH', mode: { kind: 'AUTO' }, description: 'Yanlış dosyaya girildi' }),
      randomUUID(),
      undefined,
      META,
      at(-20, 15, 5),
    );
    await cancelCollection(org.hakan.auth, oops.id, 'Tahsilat yanlış müşteri dosyasına girilmiş', undefined, META, at(-19, 9, 40));
    collections++;
  }

  // Başkent Mobilya's leftover from file #1 applied to file #2; Boğaziçi's stays banked.
  const baskent = customers.get('DEV-C010');
  const second = files.find((f) => f.spec.description.endsWith('#2'));
  if (baskent && second) {
    const adv = await prisma.customerAdvance.findFirst({ where: { customerId: baskent.id, voidedAt: null } });
    if (adv) {
      await applyAdvance(baskent.agent.auth, applyAdvanceSchema.parse({ advanceId: adv.id, fileId: second.id, amount: TL(5_000).toString() }), undefined, META, at(-9, 14, 20));
    }
  }
  // Accounting refunds part of Boğaziçi Diş Kliniği's overpayment; the rest stays as an advance.
  const bogazici = customers.get('DEV-C006');
  const bogaziciFile = files.find((f) => f.spec.customer === 'DEV-C006');
  if (bogazici && bogaziciFile) {
    await issueRefund(
      org.elif.auth,
      issueRefundSchema.parse({ customerId: bogazici.id, fileId: bogaziciFile.id, amount: TL(750).toString(), currency: 'TRY', reason: 'Fazla ödemenin bir kısmı müşteri talebiyle iade edildi', method: 'TRANSFER' }),
      undefined,
      META,
      at(-20, 16, 30),
    );
  }

  console.log(`• ${files.length} files (plans activated up to 6 months ago), ${collections} collections posted through postCollection`);
  return { files, posted };
};

// ══════════ CRM: promises, interactions, tasks ══════════
const seedCrm = async (org: Awaited<ReturnType<typeof seedOrganisation>>, files: SeededFile[]) => {
  const byCustomer = (no: string) => files.find((f) => f.spec.customer === no);
  let promises = 0;
  let interactions = 0;
  let tasks = 0;

  const promise = async (f: SeededFile | undefined, interview: number, due: number, amount: bigint, channel: 'PHONE' | 'SMS' | 'IN_PERSON' | 'WHATSAPP', note?: string) => {
    if (!f) return null;
    const p = await createPromise(
      f.agent.auth,
      createPromiseSchema.parse({ customerId: f.customerId, fileId: f.id, interviewAt: ld(interview), promisedAt: ld(due), amount: amount.toString(), currency: 'TRY', channel, ...(note ? { note } : {}) }),
      undefined,
    );
    promises++;
    return p;
  };
  const talk = async (f: SeededFile | undefined, day: number, hh: number, channel: 'PHONE' | 'SMS' | 'IN_PERSON' | 'WHATSAPP' | 'EMAIL', outcome: string, note: string | null, by?: Actor) => {
    if (!f) return;
    await createInteraction(
      (by ?? f.agent).auth,
      createInteractionSchema.parse({ customerId: f.customerId, fileId: f.id, channel, outcome, ...(note ? { note } : {}), occurredAt: at(day, hh, Math.floor(rand() * 60)).toISOString() }),
      NOW,
    );
    interactions++;
  };

  // Ahmet Kaya — stopped paying; a broken promise, then a fresh one.
  const ahmet = byCustomer('DEV-C001');
  await talk(ahmet, -100, 10, 'PHONE', 'UNREACHABLE', 'Telefon kapalı.');
  await talk(ahmet, -98, 14, 'SMS', 'OTHER', 'Gecikme bildirimi SMS olarak gönderildi.');
  await talk(ahmet, -95, 11, 'PHONE', 'PROMISE_GIVEN', 'Ay sonunda iki taksidi birden ödeyeceğini söyledi.');
  await promise(ahmet, -95, -80, TL(6_000), 'PHONE', 'Ay sonunda iki taksit');
  await talk(ahmet, -75, 10, 'PHONE', 'UNREACHABLE', 'Söz tutulmadı, ulaşılamadı.');
  await talk(ahmet, -40, 16, 'IN_PERSON', 'REQUESTS_RESTRUCTURE', 'Şubeye geldi; işini kaybettiğini, vadeyi uzatmak istediğini söyledi.', org.hakan);
  await talk(ahmet, -3, 12, 'PHONE', 'PROMISE_GIVEN', 'Önümüzdeki hafta 3.000 TL ödeyecek.');
  await promise(ahmet, -3, 5, TL(3_000), 'PHONE', 'Maaş yatınca');

  // Fatma Öztürk — always late but pays; kept most promises.
  const fatma = byCustomer('DEV-C002');
  await talk(fatma, -70, 11, 'PHONE', 'WILL_PAY', 'Her ay 15-20 gün geç ödüyor, bu ay da ödeyecek.');
  await promise(fatma, -60, -45, TL(3_000), 'PHONE');
  await talk(fatma, -15, 15, 'WHATSAPP', 'WILL_PAY_PARTIAL', 'Bu ay taksidin yarısını ödeyebileceğini yazdı.');
  await promise(fatma, -12, -6, TL(3_000), 'WHATSAPP', 'Yarısı bu hafta');

  // Anadolu Yapı — never paid; dispute, legal route looming.
  const anadolu = byCustomer('DEV-C003');
  await talk(anadolu, -110, 10, 'EMAIL', 'OTHER', 'Fatura ve ödeme planı muhasebeye e-postayla iletildi.');
  await talk(anadolu, -85, 11, 'PHONE', 'DISPUTES', 'Teslim edilen malzemenin bir kısmının kusurlu olduğunu iddia ediyor.');
  await talk(anadolu, -60, 14, 'IN_PERSON', 'DISPUTES', 'Şantiyede görüşüldü; tutanak istendi.', org.hakan);
  await promise(anadolu, -30, -20, TL(20_000), 'PHONE', 'Kusur iddiası çözülürse ödeme');
  await talk(anadolu, -10, 10, 'PHONE', 'LEGAL_MATTER', 'Avukatlarıyla görüşmemizi istediler.');

  // Hüseyin Şahin — targeted payment after a promise.
  const huseyin = byCustomer('DEV-C007');
  await talk(huseyin, -30, 13, 'PHONE', 'UNREACHABLE', null);
  await talk(huseyin, -12, 17, 'PHONE', 'PROMISE_GIVEN', 'Önce 3. taksidi ödemek istiyor.');
  await promise(huseyin, -12, -4, TL(7_000), 'PHONE');

  // İbrahim Doğan — overdue in Ankara.
  const ibrahim = byCustomer('DEV-C009');
  await talk(ibrahim, -60, 10, 'SMS', 'OTHER', 'Hatırlatma SMS’i.');
  await talk(ibrahim, -58, 11, 'PHONE', 'WILL_PAY', 'Aracı satınca kapatacağını söylüyor.');
  await talk(ibrahim, -2, 15, 'PHONE', 'PAID_TO_VERIFY', 'Havale yaptığını söylüyor — dekont istendi.');
  await promise(ibrahim, -2, 3, TL(6_000), 'PHONE', 'Dekont gelince kontrol');

  // Zehra Kılıç — no consent to SMS; phone only; a cancelled promise.
  const zehra = byCustomer('DEV-C011');
  await talk(zehra, -25, 14, 'PHONE', 'PROMISE_GIVEN', 'Cuma ödeyecek.');
  const zp = await promise(zehra, -25, 2, TL(1_600), 'PHONE');
  if (zehra && zp) {
    await cancelPromise(zehra.agent.auth, zp.id, updatePromiseSchema.parse({ status: 'CANCELLED', note: 'Yanlış tutar girildi, yeniden kaydedildi' }), NOW);
    await promise(zehra, -25, 2, TL(3_200), 'PHONE', 'İki taksit');
  }

  // Ege Tekstil — company, overdue.
  const ege = byCustomer('DEV-C013');
  await talk(ege, -20, 10, 'EMAIL', 'OTHER', 'Mutabakat e-postası gönderildi.');
  await talk(ege, -7, 16, 'PHONE', 'WILL_PAY', 'Müşterilerinden tahsilat bekliyorlar, ay sonu ödeyecekler.');
  await promise(ege, -7, 7, TL(18_000), 'PHONE');

  // A friendly word with the on-time customers too.
  await talk(byCustomer('DEV-C004'), -35, 12, 'SMS', 'OTHER', 'Düzenli ödeme için teşekkür SMS’i.');
  await talk(byCustomer('DEV-C014'), -6, 11, 'IN_PERSON', 'WILL_PAY', 'Satış sırasında ödeme planı anlatıldı.');

  // Manual tasks: some open, one in progress, some done.
  const task = async (f: SeededFile | undefined, type: string, due: number, priority: string, owner?: Actor) => {
    if (!f) return null;
    const t = await createTask(f.agent.auth, createTaskSchema.parse({ customerId: f.customerId, fileId: f.id, type, dueDate: ld(due), ownerId: (owner ?? f.agent).id, priority }));
    tasks++;
    return t;
  };
  await task(anadolu, 'LEGAL_PREP', 3, 'URGENT', org.hakan);
  await task(anadolu, 'DOCUMENT_REQUEST', -2, 'HIGH');
  await task(ahmet, 'PROMISE_FOLLOWUP', 5, 'HIGH');
  await task(ibrahim, 'DOCUMENT_REQUEST', 1, 'NORMAL');
  const inProgress = await task(ege, 'PROMISE_FOLLOWUP', 0, 'NORMAL');
  if (ege && inProgress) await updateTask(ege.agent.auth, inProgress.id, { status: 'IN_PROGRESS' }, NOW);
  const done1 = await task(fatma, 'PROMISE_FOLLOWUP', -6, 'NORMAL');
  if (fatma && done1) await updateTask(fatma.agent.auth, done1.id, { status: 'DONE' }, at(-5, 12));
  const done2 = await task(huseyin, 'OVERDUE_CALL', -12, 'LOW');
  if (huseyin && done2) await updateTask(huseyin.agent.auth, done2.id, { status: 'DONE' }, at(-12, 17));

  console.log(`• ${interactions} interactions, ${promises} promises (1 cancelled), ${tasks} manual tasks`);
};

// ══════════ Back-date "created" timestamps for display ══════════
const backdateCustomers = async (customers: Map<string, { id: string }>) => {
  for (const spec of CUSTOMERS) {
    const c = customers.get(spec.no);
    if (c) await prisma.customer.update({ where: { id: c.id }, data: { createdAt: at(-spec.sinceDays, 9, 30) } });
  }
};

// ══════════ Main ══════════
const main = async (): Promise<void> => {
  assertSafeToRun();
  console.log(`Seeding development data (today = ${NOW.toISOString().slice(0, 10)})`);
  await wipe();
  const org = await seedOrganisation();

  const customers = new Map<string, { id: string; agent: Actor; branchId: string }>();
  for (const spec of CUSTOMERS) {
    const agent = org[spec.agent];
    const branchId = spec.branch === 'ist' ? org.ist.id : org.ank.id;
    const created = await createCustomer(
      agent.auth,
      createCustomerSchema.parse({
        customerNo: spec.no,
        type: spec.type,
        fullName: spec.name,
        ...(spec.type === 'INDIVIDUAL' ? { nationalId: tckn() } : { taxNo: vkn() }),
        phone: spec.phone,
        ...(spec.email ? { email: spec.email } : {}),
        address: spec.address,
        branchId,
        assignedUserId: agent.id,
        preferredLanguage: 'TR',
        communicationConsent: spec.consent,
        channelPreference: spec.email && !spec.consent ? 'EMAIL' : 'SMS',
      }),
      undefined,
      META,
    );
    customers.set(spec.no, { id: created.id, agent, branchId });
  }
  await backdateCustomers(customers);
  console.log(`• ${customers.size} customers (${CUSTOMERS.filter((c) => c.type === 'COMPANY').length} companies)`);

  const { files } = await seedFilesAndHistory(org, customers);
  await seedCrm(org, files);

  // What the nightly jobs would have done by today.
  const today = ld(0);
  const sweep = await dailyStatusSweep(today, NOW);
  const aging = await agingTaskGenerator(today, NOW);
  const evaluated = await evaluatePromises(today, NOW);
  console.log(`• nightly jobs: status sweep ${JSON.stringify(sweep)}, aging tasks ${JSON.stringify(aging)}, promises ${JSON.stringify(evaluated)}`);

  // Proof: the books reconcile.
  const recon = await runNightlyReconciliation(NOW);
  if (recon.totalMismatches > 0) {
    const findings = await prisma.reconciliationFinding.findMany({ take: 10 });
    throw new Error(`Reconciliation found ${recon.totalMismatches} mismatch(es): ${JSON.stringify(findings, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}`);
  }

  const [statusCounts, fileCounts, ledger, advances] = await Promise.all([
    prisma.installment.groupBy({ by: ['status'], _count: true }),
    prisma.receivableFile.groupBy({ by: ['status'], _count: true }),
    prisma.ledgerEntry.groupBy({ by: ['entryType'], _count: true }),
    prisma.customerAdvance.findMany({ where: { voidedAt: null } }),
  ]);
  console.log('• files:', Object.fromEntries(fileCounts.map((r) => [r.status, r._count])));
  console.log('• installments:', Object.fromEntries(statusCounts.map((r) => [r.status, r._count])));
  console.log('• ledger:', Object.fromEntries(ledger.map((r) => [r.entryType, r._count])));
  console.log(`• advances with a balance: ${advances.filter((a) => a.amount.greaterThan(a.usedAmount)).length}`);
  console.log('✔ nightly reconciliation: 0 mismatches');
  console.log(`\nLog in with any of these (password ${PASSWORD}):`);
  console.log(`  ${OWNER_EMAIL}  — clinic owner (GENERAL_MANAGER): every branch, executive summary, all sensitive permissions`);
  console.log(`  ${ACCOUNTING_EMAIL}  — accounting lead (refunds, collection cancellation)`);
  for (const staff of ACCOUNTING_STAFF) console.log(`  ${staff.email}  — accounting staff`);
  for (const u of ['ayse.yilmaz', 'mehmet.demir', 'zeynep.arslan', 'hakan.celik']) console.log(`  ${u}@${EMAIL_DOMAIN}`);
  console.log('  (owner and accounting: 2FA is mandatory for these roles, so the first login walks through TOTP enrollment.)');
};

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await redis.quit();
  });
