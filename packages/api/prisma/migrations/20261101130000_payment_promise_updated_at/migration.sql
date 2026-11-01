-- Ödeme sözü düzenleme (§23, client 2026-11-01): optimistic concurrency for
-- PATCH /promises/:id. Additive: existing rows get now().
ALTER TABLE "PaymentPromise" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
