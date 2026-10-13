-- Alacak Türü restricted to the client's two kinds (2026-10): TEDAVI and
-- ORTODONTI. Every existing file (TREATMENT, PRODUCT, SERVICE,
-- CURRENT_ACCOUNT, CONTRACT, OTHER) becomes TEDAVI, except a file whose
-- description names orthodontics ("ortodonti", any case, Turkish İ/I
-- folded), which becomes ORTODONTI. The type is a classification, not a
-- financial figure: no amount, ledger line or allocation changes.
--
-- Postgres cannot drop enum values, so the type is rebuilt: new enum,
-- column converted with an explicit mapping, old enum dropped.

CREATE TYPE "ReceivableType_new" AS ENUM ('TEDAVI', 'ORTODONTI');

ALTER TABLE "ReceivableFile"
  ALTER COLUMN "type" TYPE "ReceivableType_new"
  USING (
    CASE
      WHEN lower(translate(COALESCE("description", ''), 'İI', 'ii')) LIKE '%ortodonti%' THEN 'ORTODONTI'
      ELSE 'TEDAVI'
    END
  )::"ReceivableType_new";

DROP TYPE "ReceivableType";
ALTER TYPE "ReceivableType_new" RENAME TO "ReceivableType";
