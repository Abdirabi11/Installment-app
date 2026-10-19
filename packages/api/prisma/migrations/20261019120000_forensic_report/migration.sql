-- §12.4 Adli Muhasebe: one forensic report per ReconciliationFinding —
-- deterministic rule hits always, the AI narrative when AI_FORENSICS_ENABLED.

CREATE TYPE "ForensicAiStatus" AS ENUM ('DISABLED', 'SKIPPED', 'COMPLETED', 'NO_REPORT', 'BUDGET_EXHAUSTED', 'FAILED');

CREATE TABLE "ForensicReport" (
    "id" UUID NOT NULL,
    "findingId" UUID NOT NULL,
    "rulesVersion" TEXT NOT NULL,
    "ruleFlags" JSONB NOT NULL,
    "aiStatus" "ForensicAiStatus" NOT NULL,
    "narrative" TEXT,
    "rootCause" TEXT,
    "confidence" TEXT,
    "correlatedRequestIds" TEXT[],
    "evidence" JSONB,
    "modelId" TEXT,
    "promptVersion" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "steps" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ForensicReport_pkey" PRIMARY KEY ("id")
);

-- One report per finding: a retried or duplicated job loses on this key.
CREATE UNIQUE INDEX "ForensicReport_findingId_key" ON "ForensicReport"("findingId");

-- The evidence cannot be deleted from under its report.
ALTER TABLE "ForensicReport" ADD CONSTRAINT "ForensicReport_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "ReconciliationFinding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only, the INV-9 pattern of 20260917090000_audit_immutability: the
-- trigger always applies; the REVOKE takes effect wherever the app_user
-- runtime role exists (provisioned by ops, §14).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'REVOKE UPDATE, DELETE ON "ForensicReport" FROM app_user';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION forensic_report_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ForensicReport is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS forensic_report_no_change ON "ForensicReport";

CREATE TRIGGER forensic_report_no_change
  BEFORE UPDATE OR DELETE ON "ForensicReport"
  FOR EACH ROW EXECUTE FUNCTION forensic_report_immutable();
