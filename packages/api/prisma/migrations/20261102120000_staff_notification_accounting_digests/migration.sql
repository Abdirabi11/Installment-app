-- §34 Muhasebe "Tahsilat kontrolü" (client decision 2026-11-02): the
-- accounting digests — Bugün vadesi gelen, Vadesi geçti and Hukuki takip
-- eşiği aşıldı as ONE notification per user per day / night with a
-- per-branch breakdown. Additive: enum values only, none used in this
-- migration (ALTER TYPE … ADD VALUE).
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'DUE_TODAY_SUMMARY';
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'OVERDUE_SUMMARY';
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'LEGAL_THRESHOLD_SUMMARY';
