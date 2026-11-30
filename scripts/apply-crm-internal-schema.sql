-- Private staff messages are independent of the CRM customer inbox and WhatsApp.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = public,pg_catalog;
SELECT pg_advisory_xact_lock(hashtextextended('conectamos:crm:internal-schema',0::bigint));

CREATE TABLE IF NOT EXISTS "CrmInternalMessage" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence BIGSERIAL UNIQUE,
  "senderId" INTEGER NOT NULL REFERENCES "PerfilVendedor"(id) ON DELETE RESTRICT,
  "recipientId" INTEGER NOT NULL REFERENCES "PerfilVendedor"(id) ON DELETE RESTRICT,
  "requestId" UUID NOT NULL,
  text TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  "readAt" TIMESTAMPTZ(3),
  UNIQUE ("senderId", "requestId"),
  CONSTRAINT "CrmInternalMessage_distinct_participants" CHECK ("senderId" <> "recipientId"),
  CONSTRAINT "CrmInternalMessage_text_length" CHECK (char_length(text) BETWEEN 1 AND 4096),
  CONSTRAINT "CrmInternalMessage_read_order" CHECK ("readAt" IS NULL OR "readAt" >= "createdAt")
);

CREATE INDEX IF NOT EXISTS "CrmInternalMessage_senderId_recipientId_sequence_idx"
  ON "CrmInternalMessage" ("senderId", "recipientId", sequence);
CREATE INDEX IF NOT EXISTS "CrmInternalMessage_recipientId_readAt_senderId_sequence_idx"
  ON "CrmInternalMessage" ("recipientId", "readAt", "senderId", sequence);

COMMIT;
