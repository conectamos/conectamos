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

ALTER TABLE "CrmInternalMessage"
  ADD COLUMN IF NOT EXISTS attachment JSONB,
  ADD COLUMN IF NOT EXISTS "attachmentBytes" BYTEA;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CrmInternalMessage"'::regclass
                AND conname='CrmInternalMessage_content') THEN
    ALTER TABLE "CrmInternalMessage" ADD CONSTRAINT "CrmInternalMessage_content" CHECK (
      char_length(text) <= 4096 AND (char_length(text) > 0 OR attachment IS NOT NULL) AND (
        (attachment IS NULL AND "attachmentBytes" IS NULL) OR
        (jsonb_typeof(attachment)='object' AND COALESCE(CASE attachment->>'kind'
          WHEN 'sticker' THEN jsonb_typeof(attachment->'stickerId')='string' AND "attachmentBytes" IS NULL
          ELSE attachment->>'kind' IN ('image','audio','video','document')
            AND octet_length("attachmentBytes") BETWEEN 1 AND 9437184
            AND (attachment->>'kind' <> 'image' OR octet_length("attachmentBytes") <= 5242880)
            AND attachment->'size'=to_jsonb(octet_length("attachmentBytes"))
            AND jsonb_typeof(attachment->'name')='string' AND jsonb_typeof(attachment->'mimeType')='string'
            AND attachment->>'sha256' ~ '^[a-f0-9]{64}$'
        END, false))
      )
    );
  END IF;
END $$;

ALTER TABLE "CrmInternalMessage" DROP CONSTRAINT IF EXISTS "CrmInternalMessage_text_length";

CREATE TABLE IF NOT EXISTS crm_internal_mobile_sessions (
  "profileId" INTEGER PRIMARY KEY REFERENCES "PerfilVendedor"(id) ON DELETE CASCADE,
  "userId" INTEGER NOT NULL REFERENCES "Usuario"(id) ON DELETE CASCADE,
  "sessionKey" UUID NOT NULL UNIQUE,
  "credentialTag" BYTEA NOT NULL,
  "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  "expiresAt" TIMESTAMPTZ(3) NOT NULL
);

COMMIT;
