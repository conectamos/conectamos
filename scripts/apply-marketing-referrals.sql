-- Optional additive evidence capture for the existing signed WhatsApp CRM.
-- Install after apply-crm-schema.sql. No customer content or financial joins.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = public,pg_catalog;
SELECT pg_advisory_xact_lock(hashtextextended('conectamos:marketing:referrals:schema',0::bigint));
CREATE TABLE IF NOT EXISTS "MarketingCrmReferral" (
  "messageId" UUID PRIMARY KEY REFERENCES "CrmMessage"(id) ON DELETE CASCADE,
  "adId" TEXT NOT NULL CHECK("adId" ~ '^[1-9][0-9]{0,29}$'),
  "ctwaClid" TEXT CHECK("ctwaClid" IS NULL OR (length("ctwaClid") BETWEEN 1 AND 2048)),
  headline TEXT CHECK(headline IS NULL OR length(headline) <= 500),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "MarketingCrmReferral_adId_createdAt_idx" ON "MarketingCrmReferral"("adId","createdAt");
COMMIT;
