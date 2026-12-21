BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE "BodegaIphoneEquipo"
  ADD COLUMN IF NOT EXISTS "archivado" BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
