import { z } from 'zod';






export const staffNotificationTypeSchema = z.enum(['DAILY_DUE_REMINDER']);
export type StaffNotificationType = z.infer<typeof staffNotificationTypeSchema>;

export const STAFF_NOTIFICATION_TYPE_LABELS: Readonly<Record<StaffNotificationType, string>> = {
  DAILY_DUE_REMINDER: 'Bugün Vadesi Gelenler',
};



export const STAFF_NOTIFICATION_LINKS: Readonly<Record<StaffNotificationType, string>> = {
  DAILY_DUE_REMINDER: '/#banko',
};

const isoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const minorUnitsStringSchema = z.string().regex(/^\d{1,18}$/);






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
