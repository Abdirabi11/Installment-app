import { z } from 'zod';

// In-app notifications for staff (the bell in the header) — §39. Distinct
// from §17's customer messages (SMS / e-mail to patients, notification.
// service.ts): these never leave the system, are addressed to one user and
// carry no patient-identifying text, only counts and totals.

// §39 "Sistem aşağıdaki durumlarda kullanıcıya bildirim üretmelidir": Vade
// bugün (DAILY_DUE_REMINDER), Vade geçti (OVERDUE_DIGEST), Ödeme sözü bugün
// (PROMISE_DUE_TODAY), Ödeme sözü tutulmadı (PROMISE_BROKEN), Yapılandırma
// onayı bekliyor (CHANGE_REQUEST_PENDING — vade / borç değişikliği talebi
// onay bekliyor), Hukuki takip eşiği aşıldı (LEGAL_THRESHOLD), Görev gecikti
// (TASK_OVERDUE).
export const staffNotificationTypeSchema = z.enum([
  'DAILY_DUE_REMINDER',
  'CHANGE_REQUEST_PENDING',
  'CHANGE_REQUEST_DECIDED',
  'OVERDUE_DIGEST',
  'PROMISE_DUE_TODAY',
  'PROMISE_BROKEN',
  'LEGAL_THRESHOLD',
  'TASK_OVERDUE',
]);
export type StaffNotificationType = z.infer<typeof staffNotificationTypeSchema>;

export const STAFF_NOTIFICATION_TYPE_LABELS: Readonly<Record<StaffNotificationType, string>> = {
  DAILY_DUE_REMINDER: 'Bugün Vadesi Gelenler',
  CHANGE_REQUEST_PENDING: 'Onay Bekleyen İşlem',
  CHANGE_REQUEST_DECIDED: 'Talebiniz Sonuçlandı',
  OVERDUE_DIGEST: 'Vadesi Geçenler',
  PROMISE_DUE_TODAY: 'Ödeme Sözü Bugün',
  PROMISE_BROKEN: 'Ödeme Sözü Tutulmadı',
  LEGAL_THRESHOLD: 'Hukuki Takip Eşiği Aşıldı',
  TASK_OVERDUE: 'Görev Gecikti',
};

// Where a click takes the user. The Banko Ekranı is the dashboard's
// front-desk panel; its "Bugün" tab lists exactly what the reminder counts.
// Change-request notifications carry their own link (the request or the
// file); this is the fallback.
export const STAFF_NOTIFICATION_LINKS: Readonly<Record<StaffNotificationType, string>> = {
  DAILY_DUE_REMINDER: '/#banko',
  CHANGE_REQUEST_PENDING: '/restructurings',
  CHANGE_REQUEST_DECIDED: '/files',
  OVERDUE_DIGEST: '/overdue',
  PROMISE_DUE_TODAY: '/promises',
  PROMISE_BROKEN: '/promises',
  LEGAL_THRESHOLD: '/legal',
  TASK_OVERDUE: '/tasks',
};

const isoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const minorUnitsStringSchema = z.string().regex(/^\d{1,18}$/);

// DAILY_DUE_REMINDER (10:00 İstanbul): what is still open today, by effective
// due date (§8.1). AGENT — the files assigned to the recipient; BRANCH — the
// whole branch, for its branch managers (unassignedPatientCount: patients
// whose files have no agent, so nobody else was reminded about them).
// Totals are per currency (money is never summed across currencies).
export const dailyDueReminderPayloadSchema = z.object({
  date: isoDaySchema,
  scope: z.enum(['AGENT', 'BRANCH']),
  branchId: z.string().uuid(),
  patientCount: z.number().int().nonnegative(),
  installmentCount: z.number().int().nonnegative(),
  unassignedPatientCount: z.number().int().nonnegative(),
  totals: z.array(z.object({ currency: z.string().regex(/^[A-Z]{3}$/), amount: minorUnitsStringSchema })),
});
export type DailyDueReminderPayload = z.infer<typeof dailyDueReminderPayloadSchema>;

// §39 "… onayı bekliyor" for change requests (vade değiştirme, borç azaltma,
// borç silme): to every holder of the matching approve grant whose scope
// covers the file's branch. The file number only — no patient name.
const changeRequestKind = z.enum(['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF', 'RESTRUCTURE']);
export const changeRequestPendingPayloadSchema = z.object({
  requestId: z.string().uuid(),
  fileId: z.string().uuid(),
  fileNo: z.string(),
  branchId: z.string().uuid(),
  kind: changeRequestKind,
});
export type ChangeRequestPendingPayload = z.infer<typeof changeRequestPendingPayloadSchema>;

// The decision, back to the requester.
export const changeRequestDecidedPayloadSchema = z.object({
  requestId: z.string().uuid(),
  fileId: z.string().uuid(),
  fileNo: z.string(),
  kind: changeRequestKind,
  status: z.enum(['APPROVED', 'REJECTED', 'STALE']),
});
export type ChangeRequestDecidedPayload = z.infer<typeof changeRequestDecidedPayloadSchema>;

// §39 the remaining staff notifications. No patient name: counts, file
// numbers and ids only.
export const overdueDigestPayloadSchema = z.object({
  date: isoDaySchema, // the day the installments became overdue (yesterday)
  scope: z.enum(['AGENT', 'BRANCH']),
  branchId: z.string().uuid(),
  installmentCount: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  totals: z.array(z.object({ currency: z.string().regex(/^[A-Z]{3}$/), amount: minorUnitsStringSchema })),
});
export type OverdueDigestPayload = z.infer<typeof overdueDigestPayloadSchema>;

export const promiseNotificationPayloadSchema = z.object({
  promiseId: z.string().uuid(),
  customerId: z.string().uuid(),
  fileId: z.string().uuid().nullable(),
  promisedAt: isoDaySchema,
  amount: minorUnitsStringSchema,
  currency: z.string(),
});
export type PromiseNotificationPayload = z.infer<typeof promiseNotificationPayloadSchema>;

export const legalThresholdPayloadSchema = z.object({
  fileId: z.string().uuid(),
  fileNo: z.string(),
  branchId: z.string().uuid(),
  daysOverdue: z.number().int().positive(),
  thresholdDays: z.number().int().positive(),
});
export type LegalThresholdPayload = z.infer<typeof legalThresholdPayloadSchema>;

// One digest per owner per day: how many of their open tasks are past due.
export const taskOverduePayloadSchema = z.object({
  date: isoDaySchema,
  taskCount: z.number().int().positive(),
  oldestDueDate: isoDaySchema,
});
export type TaskOverduePayload = z.infer<typeof taskOverduePayloadSchema>;

export type StaffNotificationPayload =
  | DailyDueReminderPayload
  | ChangeRequestPendingPayload
  | ChangeRequestDecidedPayload
  | OverdueDigestPayload
  | PromiseNotificationPayload
  | LegalThresholdPayload
  | TaskOverduePayload;

export const parseStaffNotificationPayload = (type: StaffNotificationType, payload: unknown): StaffNotificationPayload => {
  switch (type) {
    case 'DAILY_DUE_REMINDER':
      return dailyDueReminderPayloadSchema.parse(payload);
    case 'CHANGE_REQUEST_PENDING':
      return changeRequestPendingPayloadSchema.parse(payload);
    case 'CHANGE_REQUEST_DECIDED':
      return changeRequestDecidedPayloadSchema.parse(payload);
    case 'OVERDUE_DIGEST':
      return overdueDigestPayloadSchema.parse(payload);
    case 'PROMISE_DUE_TODAY':
    case 'PROMISE_BROKEN':
      return promiseNotificationPayloadSchema.parse(payload);
    case 'LEGAL_THRESHOLD':
      return legalThresholdPayloadSchema.parse(payload);
    case 'TASK_OVERDUE':
      return taskOverduePayloadSchema.parse(payload);
  }
};

// GET /notifications — the caller's own, newest first.
export const staffNotificationListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export type StaffNotificationListQuery = z.infer<typeof staffNotificationListQuerySchema>;

export type StaffNotificationDto = {
  id: string;
  type: StaffNotificationType;
  title: string;
  body: string;
  link: string;
  payload: StaffNotificationPayload;
  readAt: string | null;
  createdAt: string;
};

export type StaffNotificationListDto = {
  items: StaffNotificationDto[];
  unreadCount: number;
};
