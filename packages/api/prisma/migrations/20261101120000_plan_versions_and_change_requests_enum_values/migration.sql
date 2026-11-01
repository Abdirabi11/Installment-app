-- Vade değiştirme, borç azaltma, borç silme as requests (client, 2026-11-01),
-- part 1 of 2: new enum values only. ALTER TYPE ... ADD VALUE cannot be used
-- by the transaction that adds it, so nothing here uses them; part 2
-- (20261101120100_plan_versions_and_change_requests) runs in its own
-- transaction. Additive only.

-- Approving a change request (§34, §35). Requesting stays DUE_DATE_CHANGE /
-- DEBT_REDUCE / DEBT_WRITE_OFF.
ALTER TYPE "Permission" ADD VALUE IF NOT EXISTS 'DUE_DATE_CHANGE_APPROVE';
ALTER TYPE "Permission" ADD VALUE IF NOT EXISTS 'DEBT_REDUCE_APPROVE';
ALTER TYPE "Permission" ADD VALUE IF NOT EXISTS 'DEBT_WRITE_OFF_APPROVE';

-- Why a plan version exists. RESTRUCTURE is reserved for Yapılandırma
-- (§24–25, phase 2 per §42).
ALTER TYPE "PlanChangeKind" ADD VALUE IF NOT EXISTS 'DEBT_WRITE_OFF';
ALTER TYPE "PlanChangeKind" ADD VALUE IF NOT EXISTS 'COLLECTION_REVERSAL';
ALTER TYPE "PlanChangeKind" ADD VALUE IF NOT EXISTS 'RESTRUCTURE';

-- §39 "… onayı bekliyor" for change requests, and the decision back to the
-- requester.
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'CHANGE_REQUEST_PENDING';
ALTER TYPE "StaffNotificationType" ADD VALUE IF NOT EXISTS 'CHANGE_REQUEST_DECIDED';
