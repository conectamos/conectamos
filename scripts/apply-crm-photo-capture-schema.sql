BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('conectamos:crm:photo-capture-schema', 0));

CREATE TABLE IF NOT EXISTS "CrmPhotoCapture" (
  id UUID PRIMARY KEY,
  "targetKind" TEXT NOT NULL CHECK ("targetKind" IN ('conversation', 'group')),
  "targetId" TEXT NOT NULL,
  "targetScope" TEXT NOT NULL,
  "actorKey" TEXT NOT NULL,
  "userId" INTEGER NOT NULL,
  "profileId" INTEGER,
  "sedeId" INTEGER NOT NULL,
  central BOOLEAN NOT NULL,
  "sessionHash" TEXT NOT NULL CHECK ("sessionHash" ~ '^[a-f0-9]{64}$'),
  "tokenHash" TEXT NOT NULL UNIQUE CHECK ("tokenHash" ~ '^[a-f0-9]{64}$'),
  "uploadUntil" TIMESTAMPTZ NOT NULL,
  "retainUntil" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL,
  CHECK ("createdAt" <= "uploadUntil" AND "uploadUntil" <= "retainUntil")
);
CREATE INDEX IF NOT EXISTS "CrmPhotoCapture_actor_target_idx"
  ON "CrmPhotoCapture" ("actorKey", "targetKind", "targetId", "targetScope", "retainUntil");
CREATE INDEX IF NOT EXISTS "CrmPhotoCapture_retention_idx" ON "CrmPhotoCapture" ("retainUntil");

CREATE TABLE IF NOT EXISTS "CrmCapturedPhoto" (
  id UUID PRIMARY KEY,
  "captureId" UUID NOT NULL REFERENCES "CrmPhotoCapture"(id) ON DELETE CASCADE,
  "requestId" UUID NOT NULL,
  fingerprint TEXT NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  "mimeType" TEXT NOT NULL CHECK ("mimeType" IN ('image/jpeg', 'image/png')),
  bytes BYTEA NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 5242880),
  "createdAt" TIMESTAMPTZ NOT NULL,
  UNIQUE ("captureId", "requestId")
);
COMMIT;
