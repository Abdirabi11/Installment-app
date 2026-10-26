import { z } from 'zod';

// In-app notifications for staff (the bell in the header) — §39. Distinct
// from §17's customer messages (SMS / e-mail to patients, notification.
// service.ts): these never leave the system, are addressed to one user and
// carry no patient-identifying text, only counts and totals.

export const staffNotificationTypeSchema = z.enum(['DAILY_DUE_REMINDER']);
export type StaffNotificationType = z.infer<typeof staffNotificationTypeSchema>;

export const STAFF_NOTIFICATION_TYPE_LABELS: Readonly<Record<StaffNotificationType, string>> = {
  DAILY_DUE_REMINDER: 'Bugün Vadesi Gelenler',
};

// Where a click takes the user. The Banko Ekranı is the dashboard's
// front-desk panel; its "Bugün" tab lists exactly what the reminder counts.
export const STAFF_NOTIFICATION_LINKS: Readonly<Record<StaffNotificationType, string>> = {
  DAILY_DUE_REMINDER: '/#banko',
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
  payload: DailyDueReminderPayload;
  readAt: string | null;
  createdAt: string;
};

export type StaffNotificationListDto = {
  items: StaffNotificationDto[];
  unreadCount: number;
};
