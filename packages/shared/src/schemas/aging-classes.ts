import { z } from 'zod';

// ══════════ §20 Gecikmiş Alacak Takibi — gecikme sınıfları ══════════
// "Varsayılan gecikme sınıfları … Süreler sistem ayarlarından
// değiştirilebilmelidir." Seven classes, in this order, with fixed codes and
// names (the spec's "Statü"); only the day ranges are editable (Sistem
// Ayarları, SYSTEM_ADMIN, SystemSetting key AGING_BUCKETS). They drive the
// follow-up side of the system: automatic tasks (§21), the Gecikmiş
// Alacaklar screen, the Hukuki Takip Adayları list (§26: the last class is
// the "hukuki takip eşiği"), the dashboard's Risk Altındaki Alacak (§4) and
// the threshold notification (§39).
//
// Not to be confused with the §30 aging REPORT, whose rows the spec fixes
// separately (Vadesi Gelmemiş, 1–7, 8–30, 31–60, 61–90, 90+ Gün) — that
// report keeps its own grouping (ARCHITECTURE §25.1).
export const AGING_CLASS_CODES = [
  'NEW_OVERDUE',
  'FIRST_FOLLOW_UP',
  'SECOND_FOLLOW_UP',
  'CRITICAL_30',
  'HIGH_RISK',
  'VERY_HIGH_RISK',
  'LEGAL_CANDIDATE',
] as const;
export type AgingClassCode = (typeof AGING_CLASS_CODES)[number];

export const AGING_CLASS_LABELS: Readonly<Record<AgingClassCode, string>> = {
  NEW_OVERDUE: 'Yeni Gecikme',
  FIRST_FOLLOW_UP: '1. Takip',
  SECOND_FOLLOW_UP: '2. Takip',
  CRITICAL_30: 'Kritik',
  HIGH_RISK: 'Yüksek Risk',
  VERY_HIGH_RISK: 'Çok Yüksek Risk',
  LEGAL_CANDIDATE: 'Hukuki Takip Adayı',
};

// minDays / maxDays: days past the (effective, §8.1) due date, inclusive;
// maxDays null = open-ended (the last class).
export type AgingClass = { code: AgingClassCode; minDays: number; maxDays: number | null };

// §20's defaults exactly. "90+ gün" after "61–90 gün" is read as "more
// than 90": the classes must not overlap, so the last starts at 91.
export const DEFAULT_AGING_CLASSES: readonly AgingClass[] = [
  { code: 'NEW_OVERDUE', minDays: 1, maxDays: 3 },
  { code: 'FIRST_FOLLOW_UP', minDays: 4, maxDays: 7 },
  { code: 'SECOND_FOLLOW_UP', minDays: 8, maxDays: 15 },
  { code: 'CRITICAL_30', minDays: 16, maxDays: 30 },
  { code: 'HIGH_RISK', minDays: 31, maxDays: 60 },
  { code: 'VERY_HIGH_RISK', minDays: 61, maxDays: 90 },
  { code: 'LEGAL_CANDIDATE', minDays: 91, maxDays: null },
];

// §4 "Risk Altındaki Alacak": overdue from this class on (default 31+ days).
export const AT_RISK_FROM_CLASS: AgingClassCode = 'HIGH_RISK';

export const MAX_AGING_DAYS = 3650;

// The rules a class set must keep: all seven classes, in order; the first
// starts at day 1; each one starts the day after the previous ends (no gap,
// no overlap); each has at least one day; only the last is open-ended.
// Returns the problems, Turkish, for the settings screen; [] = valid.
export const agingClassProblems = (classes: ReadonlyArray<{ code: string; minDays: number; maxDays: number | null }>): string[] => {
  const problems: string[] = [];
  if (classes.length !== AGING_CLASS_CODES.length) return [`${AGING_CLASS_CODES.length} sınıf olmalıdır.`];
  classes.forEach((c, i) => {
    const label = AGING_CLASS_LABELS[AGING_CLASS_CODES[i] as AgingClassCode];
    if (c.code !== AGING_CLASS_CODES[i]) problems.push(`${i + 1}. sınıf ${label} olmalıdır.`);
    if (i === 0 && c.minDays !== 1) problems.push(`${label} 1. günden başlamalıdır.`);
    const prev = classes[i - 1];
    if (prev && prev.maxDays !== null && c.minDays !== prev.maxDays + 1) problems.push(`${label} ${prev.maxDays + 1}. günden başlamalıdır (boşluk veya çakışma olamaz).`);
    const last = i === classes.length - 1;
    if (last && c.maxDays !== null) problems.push(`${label} üst sınırsız olmalıdır.`);
    if (!last && c.maxDays === null) problems.push(`${label} için bir üst sınır girin.`);
    if (c.maxDays !== null && c.maxDays < c.minDays) problems.push(`${label}: bitiş günü başlangıçtan küçük olamaz.`);
  });
  return problems;
};

export const agingClassSchema = z
  .object({
    code: z.enum(AGING_CLASS_CODES),
    minDays: z.number().int().min(1).max(MAX_AGING_DAYS),
    maxDays: z.number().int().min(1).max(MAX_AGING_DAYS).nullable(),
  })
  .strict();

export const agingClassesSchema = z.array(agingClassSchema).superRefine((classes, ctx) => {
  for (const message of agingClassProblems(classes)) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
});

// "1–3 gün", "91+ gün" → shown as "90+ gün" (more than 90), as §20 writes it.
export const agingClassRangeLabel = (c: { minDays: number; maxDays: number | null }): string =>
  c.maxDays === null ? `${c.minDays - 1}+ gün` : `${c.minDays}–${c.maxDays} gün`;

// The class an installment `days` late falls in; null when not overdue.
export const agingClassFor = (days: number, classes: readonly AgingClass[]): AgingClass | null =>
  days <= 0 ? null : (classes.find((c) => days >= c.minDays && (c.maxDays === null || days <= c.maxDays)) ?? null);
