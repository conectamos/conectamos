-- Dedicated financial consent receipt. Proposed migration; do not apply to production without an authorized integration.
-- Raw WhatsApp recipient IDs and WAMIDs stay in the CRM/outbox. This ledger binds them by keyed digests.
CREATE TABLE IF NOT EXISTS public."CrmFinancialConsentChallenge" (
  "caseRef" text PRIMARY KEY CHECK ("caseRef" ~ '^MFIN-[a-f0-9]{32}$'),
  "consentRef" text NOT NULL UNIQUE CHECK ("consentRef" ~ '^MFIN-C-[a-f0-9]{32}$'),
  "conversationId" uuid NOT NULL REFERENCES public."CrmConversation"(id) ON DELETE RESTRICT,
  "caseVersion" integer NOT NULL CHECK ("caseVersion">0),
  "sourceVersion" integer NOT NULL CHECK ("sourceVersion">0),
  "scopeDigest" text NOT NULL CHECK ("scopeDigest" ~ '^[a-f0-9]{64}$'),
  "recipientDigest" text NOT NULL CHECK ("recipientDigest" ~ '^[a-f0-9]{64}$'),
  "actorDigest" text NOT NULL CHECK ("actorDigest" ~ '^[a-f0-9]{64}$'),
  "consentVersion" text NOT NULL CHECK ("consentVersion"='risk-finser-v1'),
  act text NOT NULL CHECK (act='evaluate-financial-risk'),
  "policyText" text NOT NULL CHECK (length("policyText") BETWEEN 1 AND 1024),
  "actDigest" text NOT NULL CHECK ("actDigest" ~ '^[a-f0-9]{64}$'),
  "payloadDigest" text NOT NULL CHECK ("payloadDigest" ~ '^[a-f0-9]{64}$'),
  "yesButtonDigest" text NOT NULL UNIQUE CHECK ("yesButtonDigest" ~ '^[a-f0-9]{64}$'),
  "noButtonDigest" text NOT NULL UNIQUE CHECK ("noButtonDigest" ~ '^[a-f0-9]{64}$' AND "noButtonDigest"<>"yesButtonDigest"),
  "createdAt" timestamptz NOT NULL,
  "expiresAt" timestamptz NOT NULL CHECK ("expiresAt">"createdAt" AND "expiresAt"-"createdAt"<=interval '24 hours')
);

CREATE TABLE IF NOT EXISTS public."CrmFinancialConsentDispatch" (
  "consentRef" text PRIMARY KEY REFERENCES public."CrmFinancialConsentChallenge"("consentRef") ON DELETE RESTRICT,
  "originalWamidDigest" text NOT NULL UNIQUE CHECK ("originalWamidDigest" ~ '^[a-f0-9]{64}$'),
  "acceptedAt" timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public."CrmFinancialConsentDecision" (
  "consentRef" text PRIMARY KEY REFERENCES public."CrmFinancialConsentDispatch"("consentRef") ON DELETE RESTRICT,
  "eventRef" text NOT NULL UNIQUE CHECK ("eventRef" ~ '^MFIN-E-[a-f0-9]{32}$'),
  "decision" text NOT NULL CHECK ("decision" IN ('granted','denied')),
  "buttonDigest" text NOT NULL CHECK ("buttonDigest" ~ '^[a-f0-9]{64}$'),
  "contextWamidDigest" text NOT NULL CHECK ("contextWamidDigest" ~ '^[a-f0-9]{64}$'),
  "inboundWamidDigest" text NOT NULL UNIQUE CHECK ("inboundWamidDigest" ~ '^[a-f0-9]{64}$' AND "inboundWamidDigest"<>"contextWamidDigest"),
  "occurredAt" timestamptz NOT NULL,
  "recordedAt" timestamptz NOT NULL CHECK ("recordedAt">="occurredAt"),
  "authorizationDigest" text NOT NULL CHECK ("authorizationDigest" ~ '^[a-f0-9]{64}$')
);

CREATE OR REPLACE FUNCTION public.crm_financial_consent_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Financial consent ledger does not permit mutation' USING ERRCODE='23514';
END $$;

DROP TRIGGER IF EXISTS financial_consent_challenge_immutable ON public."CrmFinancialConsentChallenge";
CREATE TRIGGER financial_consent_challenge_immutable BEFORE UPDATE OR DELETE ON public."CrmFinancialConsentChallenge" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_consent_immutable();
DROP TRIGGER IF EXISTS financial_consent_dispatch_immutable ON public."CrmFinancialConsentDispatch";
CREATE TRIGGER financial_consent_dispatch_immutable BEFORE UPDATE OR DELETE ON public."CrmFinancialConsentDispatch" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_consent_immutable();
DROP TRIGGER IF EXISTS financial_consent_decision_immutable ON public."CrmFinancialConsentDecision";
CREATE TRIGGER financial_consent_decision_immutable BEFORE UPDATE OR DELETE ON public."CrmFinancialConsentDecision" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_consent_immutable();

REVOKE ALL ON public."CrmFinancialConsentChallenge",public."CrmFinancialConsentDispatch",public."CrmFinancialConsentDecision" FROM PUBLIC;
