import { z } from 'zod';

import { agingClassesSchema, type AgingClass } from './aging-classes.js';
import { paginationSchema, queryBooleanSchema } from './common.js';
import { minorUnitsSchema } from './file.js';
import { localDateSchema } from './plan.js';

// ══════════ Change requests — vade değiştirme, borç azaltma, borç silme ══════════
// Spec §25 pattern ("Tahsilat personeli yalnızca talep oluşturabilmelidir …
// Yetkili yönetici: Onayla / Reddet"), §34, §35. A user holding the request
// grant (DUE_DATE_CHANGE / DEBT_REDUCE / DEBT_WRITE_OFF) files a request; a
// holder of the matching *_APPROVE grant approves or rejects it. Applying it
// creates a new plan version (§24). The request names the plan version its
// preview was built on (basePlanId); approval re-validates against the file
// as it is then.

// What the API accepts. RESTRUCTURE exists in the database (Yapılandırma,
// phase 2 per §42) but cannot be requested yet.
export const changeRequestKindSchema = z.enum(['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF']);
export type ChangeRequestKind = z.infer<typeof changeRequestKindSchema>;
export type StoredChangeRequestKind = ChangeRequestKind | 'RESTRUCTURE';

export const changeRequestStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'STALE']);
export type ChangeRequestStatus = z.infer<typeof changeRequestStatusSchema>;

export const planChangeKindSchema = z.enum(['INITIAL', 'DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF', 'COLLECTION_REVERSAL', 'RESTRUCTURE']);
export type PlanChangeKind = z.infer<typeof planChangeKindSchema>;

export const CHANGE_REQUEST_KIND_LABELS: Readonly<Record<StoredChangeRequestKind, string>> = {
  DUE_DATE_CHANGE: 'Vade Değişikliği',
  DEBT_REDUCTION: 'Borç Azaltma',
  DEBT_WRITE_OFF: 'Borç Silme',
  RESTRUCTURE: 'Yapılandırma',
};

export const CHANGE_REQUEST_STATUS_LABELS: Readonly<Record<ChangeRequestStatus, string>> = {
  PENDING: 'Onay Bekliyor',
  APPROVED: 'Onaylandı',
  REJECTED: 'Reddedildi',
  CANCELLED: 'Geri Çekildi',
  STALE: 'Geçersiz (dosya değişti)',
};

// Why a plan version exists — the file history's "Değişiklik" column.
export const PLAN_CHANGE_KIND_LABELS: Readonly<Record<PlanChangeKind, string>> = {
  INITIAL: 'İlk Plan',
  DUE_DATE_CHANGE: 'Vade Değişikliği',
  DEBT_REDUCTION: 'Borç Azaltma',
  DEBT_WRITE_OFF: 'Borç Silme',
  COLLECTION_REVERSAL: 'Tahsilat İptali',
  RESTRUCTURE: 'Yapılandırma',
};

// Gerekçe (§25) — required, lands in the request, the audit rows and the
// new plan version's changeReason.
export const CHANGE_REQUEST_REASON_MIN = 10;
const reasonSchema = z.string().trim().min(CHANGE_REQUEST_REASON_MIN, `reason must be at least ${CHANGE_REQUEST_REASON_MIN} characters`).max(1000);
const confirmFileNoSchema = z.string().trim().min(1).max(50);

// ── Payloads (the proposed change) ──────────────────────────────────────────

// DUE_DATE_CHANGE: new dates for open installments of the base plan.
// Amounts never change. The web's "kalan tüm taksitleri N ay ertele" helper
// only fills this list.
export const dueDateChangePayloadSchema = z
  .object({
    changes: z
      .array(z.object({ installmentId: z.string().uuid(), newDueDate: localDateSchema }).strict())
      .min(1)
      .max(120),
  })
  .strict();

// DEBT_REDUCTION: how much (kuruş, > 0 and ≤ open balance) and how it is
// spread over the open lines. BACKWARD (default): from the last installment
// backwards. PROPORTIONAL: every line by its share.
export const reductionDistributionSchema = z.enum(['BACKWARD', 'PROPORTIONAL']);
export type ReductionDistribution = z.infer<typeof reductionDistributionSchema>;
export const debtReductionPayloadSchema = z
  .object({
    amountKurus: minorUnitsSchema,
    distribution: reductionDistributionSchema.default('BACKWARD'),
  })
  .strict();

// DEBT_WRITE_OFF: no amount — the whole open balance at the moment of
// approval.
export const debtWriteOffPayloadSchema = z.object({}).strict();

// ── Bodies ──────────────────────────────────────────────────────────────────

const base = { basePlanId: z.string().uuid() };

// POST /files/:id/change-requests/preview — what the user sees before
// sending (§9). No password; the reason may still be empty.
export const changeRequestPreviewSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('DUE_DATE_CHANGE'), ...base, payload: dueDateChangePayloadSchema, reason: z.string().max(1000).optional() }).strict(),
  z.object({ kind: z.literal('DEBT_REDUCTION'), ...base, payload: debtReductionPayloadSchema, reason: z.string().max(1000).optional() }).strict(),
  z
    .object({ kind: z.literal('DEBT_WRITE_OFF'), ...base, payload: debtWriteOffPayloadSchema.default({}), reason: z.string().max(1000).optional() })
    .strict(),
]);
export type ChangeRequestPreviewInput = z.infer<typeof changeRequestPreviewSchema>;

// POST /files/:id/change-requests (+ confirmPassword, stripped before this
// schema by requirePasswordConfirmation). A write-off also needs the file
// number typed by the user — checked by the server, not only the button.
export const createChangeRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('DUE_DATE_CHANGE'), ...base, payload: dueDateChangePayloadSchema, reason: reasonSchema }).strict(),
  z.object({ kind: z.literal('DEBT_REDUCTION'), ...base, payload: debtReductionPayloadSchema, reason: reasonSchema }).strict(),
  z
    .object({ kind: z.literal('DEBT_WRITE_OFF'), ...base, payload: debtWriteOffPayloadSchema.default({}), reason: reasonSchema, confirmFileNo: confirmFileNoSchema })
    .strict(),
]);
export type CreateChangeRequestInput = z.infer<typeof createChangeRequestSchema>;

// POST /change-requests/:id/approve (+ confirmPassword). confirmFileNo is
// required for a write-off (checked in the service, which knows the kind).
export const approveChangeRequestSchema = z
  .object({
    confirmFileNo: confirmFileNoSchema.optional(),
    decisionNote: z.string().trim().max(1000).optional(),
  })
  .strict()
  .default({});
export type ApproveChangeRequestInput = z.infer<typeof approveChangeRequestSchema>;

// POST /change-requests/:id/reject — a note is required; no password.
export const CHANGE_REQUEST_REJECT_NOTE_MIN = 5;
export const rejectChangeRequestSchema = z
  .object({ decisionNote: z.string().trim().min(CHANGE_REQUEST_REJECT_NOTE_MIN, `decisionNote must be at least ${CHANGE_REQUEST_REJECT_NOTE_MIN} characters`).max(1000) })
  .strict();
export type RejectChangeRequestInput = z.infer<typeof rejectChangeRequestSchema>;

// POST /change-requests/:id/cancel — the requester withdraws it.
export const cancelChangeRequestSchema = z.object({}).strict().default({});

export const listChangeRequestsQuerySchema = paginationSchema
  .extend({
    status: changeRequestStatusSchema.optional(),
    kind: changeRequestKindSchema.optional(),
    branchId: z.string().uuid().optional(),
    // true: only those the caller may decide now (the "Onay Bekleyenler" list).
    actionable: queryBooleanSchema.optional(),
  })
  .strict();
export type ListChangeRequestsQuery = z.infer<typeof listChangeRequestsQuerySchema>;

export const changeRequestIdParamSchema = z.object({ id: z.string().uuid() });

// ── What is stored (JSON, money as kuruş strings) ───────────────────────────

const kurusString = z.string().regex(/^-?\d{1,19}$/);
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const storedChangeRequestPayloadSchema = z.union([
  z.object({ changes: z.array(z.object({ installmentId: z.string().uuid(), newDueDate: isoDay })) }),
  z.object({ amountKurus: kurusString, distribution: reductionDistributionSchema }),
  z.object({}).strict(),
]);
export type StoredChangeRequestPayload = z.infer<typeof storedChangeRequestPayloadSchema>;

// One line of a plan version in a preview / snapshot. sourceInstallmentId:
// the installment of the plan in force it comes from.
export const planLineDtoSchema = z.object({
  sourceInstallmentId: z.string().uuid().nullable(),
  seq: z.number().int(),
  dueDate: isoDay,
  amount: kurusString,
});
export type PlanLineDto = z.infer<typeof planLineDtoSchema>;

export const approvalModeSchema = z.enum([
  // A holder of the request grant who also holds the approve grant for
  // this kind and branch: created and applied at once ("Talep eden onay
  // yetkilisidir").
  'REQUESTER_IS_APPROVER',
  // Vade change: every changed line moves earlier, or later by at most
  // DUE_DATE_CHANGE_FREE_DAYS days — applied without approval.
  'WITHIN_FREE_DAYS',
  // Goes to an approver.
  'NEEDS_APPROVAL',
]);
export type ApprovalMode = z.infer<typeof approvalModeSchema>;

// §25 fields (Mevcut Bakiye, Gecikmiş Bakiye, …), the old and the proposed
// lines and the totals. Stored as the request's snapshot (what the
// requester saw) and returned by preview / detail (what holds now).
export const changeRequestSnapshotSchema = z.object({
  kind: z.enum(['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF', 'RESTRUCTURE']),
  basePlanId: z.string().uuid(),
  basePlanVersion: z.number().int(),
  currency: z.string(),
  fileStatus: z.string(),
  legalFollowUp: z.boolean(),
  currentBalance: kurusString,
  overdueBalance: kurusString,
  oldLines: z.array(planLineDtoSchema),
  newLines: z.array(planLineDtoSchema),
  oldTotal: kurusString,
  newTotal: kurusString,
  // oldTotal − newTotal: 0 for a vade change, the amount reduced / written off.
  difference: kurusString,
  // INV-1 on the result: a vade change keeps the total, a reduction lowers it
  // by exactly the amount, a write-off leaves nothing.
  totalsMatch: z.boolean(),
  // The largest postponement of any changed line, in days (vade only;
  // negative = everything moved earlier).
  maxPostponementDays: z.number().int().nullable(),
  freeDays: z.number().int().nullable(),
  approval: approvalModeSchema,
});
export type ChangeRequestSnapshot = z.infer<typeof changeRequestSnapshotSchema>;

// ── DTOs ────────────────────────────────────────────────────────────────────

export type ChangeRequestPreviewDto = ChangeRequestSnapshot & { fileId: string; fileNo: string };

// §34 Genel Yönetici = approver. When the requester lacks the approve grant
// and no other active user could approve that kind for this file (role
// eligible + live grant + §13.1 scope, the requester excluded), a request
// that needs approval is refused with 409 NO_APPROVER_AVAILABLE — it would
// otherwise wait for nobody.
export const NO_APPROVER_AVAILABLE_MESSAGE = 'Bu talebi onaylayabilecek yetkili bulunmuyor. Sistem Yöneticisinden onay yetkisi tanımlamasını isteyin.';

// GET /files/:id/change-requests/approvers — per kind the caller may
// request: whether they approve it themselves, and whether anyone else could.
export type ChangeRequestApproverAvailabilityDto = {
  kinds: Array<{ kind: 'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'DEBT_WRITE_OFF'; requesterIsApprover: boolean; approverAvailable: boolean }>;
};

export type UserRefDto = { id: string; fullName: string | null };

export type ChangeRequestDto = {
  id: string;
  fileId: string;
  fileNo: string;
  branchId: string;
  branchName: string;
  kind: StoredChangeRequestKind;
  status: ChangeRequestStatus;
  basePlanId: string;
  payload: StoredChangeRequestPayload;
  snapshot: ChangeRequestSnapshot;
  reason: string;
  requestedBy: UserRefDto;
  requestedAt: string;
  decidedBy: UserRefDto | null;
  decidedAt: string | null;
  decisionNote: string | null;
  resultPlanId: string | null;
  // The caller may approve / reject it now (holds the approve grant for its
  // kind, has the file in scope, is not the requester, it is PENDING).
  canDecide: boolean;
  // The caller filed it and it is still PENDING.
  canCancel: boolean;
};

// GET /change-requests/:id — plus what approving it would do NOW: the file
// may have changed since (a collection posted, the plan replaced).
export type ChangeRequestDetailDto = ChangeRequestDto & {
  current: { valid: true; preview: ChangeRequestPreviewDto } | { valid: false; code: string; message: string };
};

export type ChangeRequestListDto = { items: ChangeRequestDto[]; total: number; page: number; pageSize: number };

export type ChangeRequestDecisionResult = {
  request: ChangeRequestDto;
  // The new plan version (APPROVED), when one was created.
  resultPlanId: string | null;
  fileStatus: string;
};

// ══════════ System settings (§34 Sistem Yöneticisi: "Sistem ayarları") ══════════
export const SYSTEM_SETTING_KEYS = {
  // A vade change that postpones every changed line by ≤ N days is applied
  // without approval; moving a date earlier never needs approval. 0 = every
  // postponement needs approval (the spec does not define which vade
  // changes are "belirli", §34 Şube Müdürü).
  DUE_DATE_CHANGE_FREE_DAYS: 'DUE_DATE_CHANGE_FREE_DAYS',
  // §20 gecikme sınıfları (aging-classes.ts): "Süreler sistem ayarlarından
  // değiştirilebilmelidir."
  AGING_BUCKETS: 'AGING_BUCKETS',
} as const;
export const DUE_DATE_CHANGE_FREE_DAYS_DEFAULT = 0;
export const DUE_DATE_CHANGE_FREE_DAYS_MAX = 365;

// Either setting, or both; each change is its own settings.update audit row.
export const updateSystemSettingsSchema = z
  .object({
    dueDateChangeFreeDays: z.number().int().min(0).max(DUE_DATE_CHANGE_FREE_DAYS_MAX).optional(),
    agingClasses: agingClassesSchema.optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict()
  .refine((v) => v.dueDateChangeFreeDays !== undefined || v.agingClasses !== undefined, { message: 'Nothing to update', path: ['dueDateChangeFreeDays'] });
export type UpdateSystemSettingsInput = z.infer<typeof updateSystemSettingsSchema>;

export type SystemSettingsDto = {
  dueDateChangeFreeDays: number;
  // §20 — always the seven classes (defaults when never changed).
  agingClasses: AgingClass[];
  updatedAt: string | null;
  updatedBy: UserRefDto | null;
};
