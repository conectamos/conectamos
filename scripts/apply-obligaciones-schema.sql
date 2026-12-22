-- Additive schema for monthly obligations and their private payment receipts.
BEGIN;

CREATE TABLE IF NOT EXISTS "MonthlyObligation" (
  "id" UUID PRIMARY KEY,
  "month" VARCHAR(7) NOT NULL CHECK ("month" ~ '^(19[0-9]{2}|20[0-9]{2}|2100)-(0[1-9]|1[0-2])$'),
  "category" TEXT,
  "concept" VARCHAR(160) NOT NULL CHECK (length(btrim("concept")) > 0),
  "amountCents" BIGINT NOT NULL CHECK ("amountCents" BETWEEN 1 AND 99999999999999),
  "dueDate" DATE,
  "createRequestId" VARCHAR(160) NOT NULL UNIQUE,
  "createRequestHash" VARCHAR(64) NOT NULL,
  "createdById" INTEGER NOT NULL,
  "createdByProfileId" INTEGER,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "paidOn" DATE,
  "supportRequestId" VARCHAR(160) UNIQUE,
  "supportRequestHash" VARCHAR(64),
  "receiptFilename" VARCHAR(160),
  "receiptSize" INTEGER,
  "receiptSha256" VARCHAR(64),
  "receiptBytes" BYTEA,
  "paidById" INTEGER,
  "paidByProfileId" INTEGER,
  "paidBy" TEXT,
  "paidRecordedAt" TIMESTAMPTZ,
  CONSTRAINT "MonthlyObligation_complete_support" CHECK (
    (
      "paidOn" IS NULL AND "supportRequestId" IS NULL AND "supportRequestHash" IS NULL
      AND "receiptFilename" IS NULL AND "receiptSize" IS NULL AND "receiptSha256" IS NULL AND "receiptBytes" IS NULL
      AND "paidById" IS NULL AND "paidByProfileId" IS NULL AND "paidBy" IS NULL AND "paidRecordedAt" IS NULL
    ) OR (
      "paidOn" IS NOT NULL AND "supportRequestId" IS NOT NULL AND "supportRequestHash" IS NOT NULL
      AND "receiptFilename" IS NOT NULL AND "receiptSize" IS NOT NULL AND "receiptSha256" IS NOT NULL AND "receiptBytes" IS NOT NULL
      AND "receiptSize" BETWEEN 1 AND 5242880 AND octet_length("receiptBytes") = "receiptSize"
      AND "paidById" IS NOT NULL AND "paidBy" IS NOT NULL AND "paidRecordedAt" IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS "MonthlyObligation_month_dueDate_idx"
  ON "MonthlyObligation" ("month", "dueDate");

CREATE TABLE IF NOT EXISTS "MonthlyObligationAdditionalReceipt" (
  "id" UUID PRIMARY KEY,
  "obligationId" UUID NOT NULL REFERENCES "MonthlyObligation" ("id") ON DELETE RESTRICT,
  "requestId" VARCHAR(160) NOT NULL,
  "requestHash" VARCHAR(64) NOT NULL,
  "position" SMALLINT NOT NULL CHECK ("position" BETWEEN 1 AND 5),
  "filename" VARCHAR(160) NOT NULL,
  "size" INTEGER NOT NULL CHECK ("size" BETWEEN 1 AND 5242880),
  "sha256" VARCHAR(64) NOT NULL,
  "bytes" BYTEA NOT NULL CHECK (octet_length("bytes") = "size"),
  "createdById" INTEGER NOT NULL,
  "createdByProfileId" INTEGER,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE ("obligationId", "requestId", "position")
);

CREATE TABLE IF NOT EXISTS "MonthlyObligationCategoryName" (
  "id" TEXT PRIMARY KEY,
  "label" VARCHAR(160) NOT NULL CHECK (length(btrim("label")) > 0),
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "updatedById" INTEGER NOT NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE "MonthlyObligationCategoryName"
  ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS "createRequestId" VARCHAR(160),
  ADD COLUMN IF NOT EXISTS "createLabel" VARCHAR(160);

CREATE UNIQUE INDEX IF NOT EXISTS "MonthlyObligationCategoryName_createRequestId_key"
  ON "MonthlyObligationCategoryName" ("createRequestId");

CREATE TABLE IF NOT EXISTS "MonthlyObligationAmountEdit" (
  "requestId" VARCHAR(160) PRIMARY KEY,
  "requestHash" VARCHAR(64) NOT NULL,
  "obligationId" UUID NOT NULL REFERENCES "MonthlyObligation" ("id") ON DELETE RESTRICT,
  "previousAmountCents" BIGINT NOT NULL CHECK ("previousAmountCents" BETWEEN 1 AND 99999999999999),
  "amountCents" BIGINT NOT NULL CHECK ("amountCents" BETWEEN 1 AND 99999999999999),
  "createdById" INTEGER NOT NULL,
  "createdByProfileId" INTEGER,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "MonthlyObligationAmountEdit_obligationId_createdAt_idx"
  ON "MonthlyObligationAmountEdit" ("obligationId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "MonthlyObligationDueDateEdit" (
  "requestId" VARCHAR(160) PRIMARY KEY,
  "requestHash" VARCHAR(64) NOT NULL,
  "obligationId" UUID NOT NULL REFERENCES "MonthlyObligation" ("id") ON DELETE RESTRICT,
  "previousDueDate" DATE,
  "dueDate" DATE,
  "createdById" INTEGER NOT NULL,
  "createdByProfileId" INTEGER,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "MonthlyObligationDueDateEdit_obligationId_createdAt_idx"
  ON "MonthlyObligationDueDateEdit" ("obligationId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "MonthlyObligationPaymentDateEdit" (
  "requestId" VARCHAR(160) PRIMARY KEY,
  "requestHash" VARCHAR(64) NOT NULL,
  "obligationId" UUID NOT NULL REFERENCES "MonthlyObligation" ("id") ON DELETE RESTRICT,
  "previousPaidOn" DATE NOT NULL,
  "paidOn" DATE NOT NULL,
  "createdById" INTEGER NOT NULL,
  "createdByProfileId" INTEGER,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "MonthlyObligationPaymentDateEdit_obligationId_createdAt_idx"
  ON "MonthlyObligationPaymentDateEdit" ("obligationId", "createdAt" DESC);

COMMIT;
