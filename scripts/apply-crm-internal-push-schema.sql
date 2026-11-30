BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path = public,pg_catalog;
SELECT pg_advisory_xact_lock(hashtextextended('conectamos:crm:internal-push-schema',0::bigint));

CREATE TABLE IF NOT EXISTS crm_internal_push_subscriptions (
  "sessionKey" UUID PRIMARY KEY REFERENCES crm_internal_mobile_sessions("sessionKey") ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);

COMMIT;
