BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = public,pg_catalog;
SELECT pg_advisory_xact_lock(hashtextextended('conectamos:marketing:schema',0::bigint));

CREATE TABLE IF NOT EXISTS "MarketingAccess" (
  "actorKey" text PRIMARY KEY,
  "userId" integer NOT NULL,
  "profileId" integer,
  "canDraft" boolean NOT NULL DEFAULT false,
  "canSync" boolean NOT NULL DEFAULT false,
  "canManageRules" boolean NOT NULL DEFAULT false,
  "canAnalyze" boolean NOT NULL DEFAULT false,
  "grantedBy" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "MarketingSettings" (
  id integer PRIMARY KEY CHECK (id = 1),
  rules jsonb,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO "MarketingSettings"(id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS "MarketingSnapshot" (
  "accountId" text NOT NULL,
  "dateFrom" date NOT NULL,
  "dateTo" date NOT NULL,
  data jsonb NOT NULL,
  "syncedAt" timestamptz NOT NULL,
  PRIMARY KEY ("accountId", "dateFrom", "dateTo"),
  CHECK ("dateTo" >= "dateFrom")
);

CREATE TABLE IF NOT EXISTS "MarketingSync" (
  "accountId" text PRIMARY KEY,
  "businessId" text NOT NULL,
  "leaseId" uuid,
  "leaseUntil" timestamptz,
  "lastSyncedAt" timestamptz,
  "lastError" text,
  "nextRetryAt" timestamptz
);

CREATE TABLE IF NOT EXISTS "MarketingMedia" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "actorKey" text NOT NULL,
  sha256 char(64) NOT NULL,
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 5242880),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("actorKey", sha256)
);

CREATE TABLE IF NOT EXISTS "MarketingDraft" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "actorKey" text NOT NULL,
  input jsonb NOT NULL,
  "mediaId" uuid REFERENCES "MarketingMedia"(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "MarketingRequest" (
  "actorKey" text NOT NULL,
  "requestId" uuid NOT NULL,
  action text NOT NULL,
  fingerprint char(64) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','complete','failed')),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("actorKey", "requestId")
);
CREATE INDEX IF NOT EXISTS marketing_requests_by_action ON "MarketingRequest" (action, "createdAt");

CREATE TABLE IF NOT EXISTS "MarketingAudit" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "actorKey" text NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketing_audit_recent ON "MarketingAudit" ("createdAt" DESC, id);
CREATE OR REPLACE FUNCTION conectamos_marketing_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Marketing audit records are append-only';
END;
$$;
DROP TRIGGER IF EXISTS conectamos_marketing_audit_immutable ON "MarketingAudit";
CREATE TRIGGER conectamos_marketing_audit_immutable BEFORE UPDATE OR DELETE ON "MarketingAudit"
  FOR EACH ROW EXECUTE FUNCTION conectamos_marketing_audit_immutable();

CREATE TABLE IF NOT EXISTS "MarketingSimulation" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "accountId" text NOT NULL,
  "businessId" text NOT NULL,
  "dateTo" date NOT NULL,
  "rulesHash" char(64) NOT NULL,
  decisions jsonb NOT NULL,
  "auditedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketing_simulations_latest ON "MarketingSimulation" ("accountId", "dateTo", "auditedAt" DESC, id);

CREATE TABLE IF NOT EXISTS "MarketingAnalysis" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "actorKey" text NOT NULL,
  question text NOT NULL,
  answer text NOT NULL,
  "dateFrom" date NOT NULL,
  "dateTo" date NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketing_analysis_actor ON "MarketingAnalysis" ("actorKey", "createdAt" DESC, id);

COMMIT;
