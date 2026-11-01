-- §39 Bildirim Sistemi: the staff notifications the spec lists that were
-- missing — Vade geçti, Ödeme sözü bugün, Ödeme sözü tutulmadı, Hukuki
-- takip eşiği aşıldı, Görev gecikti. Additive: enum values only, none used
-- in this migration (ALTER TYPE … ADD VALUE).
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'OVERDUE_DIGEST';
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'PROMISE_DUE_TODAY';
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'PROMISE_BROKEN';
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'LEGAL_THRESHOLD';
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'TASK_OVERDUE';
