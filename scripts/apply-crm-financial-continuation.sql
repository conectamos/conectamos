-- Candidate dedicated continuation handoff. No identification fields, raw link or token.
CREATE TABLE IF NOT EXISTS public."CrmFinancialConsentContinuationDelivery" (
  "continuationRef" text PRIMARY KEY CHECK ("continuationRef" ~ '^MFIN-N-[a-f0-9]{32}$'),
  "draftRef" text NOT NULL UNIQUE CHECK ("draftRef" ~ '^MFIN-B-[a-f0-9]{32}$'),
  "caseRef" text NOT NULL REFERENCES public."CrmFinancialConsentChallenge"("caseRef") ON DELETE RESTRICT,
  "consentRef" text NOT NULL REFERENCES public."CrmFinancialConsentDecision"("consentRef") ON DELETE RESTRICT,
  "deliveryRef" text NOT NULL UNIQUE CHECK ("deliveryRef" ~ '^MFIN-D-[a-f0-9]{32}$'),
  "actDigest" text NOT NULL CHECK ("actDigest" ~ '^[a-f0-9]{64}$'),
  "authorizationDigest" text NOT NULL CHECK ("authorizationDigest" ~ '^[a-f0-9]{64}$'),
  "linkDigest" text NOT NULL UNIQUE CHECK ("linkDigest" ~ '^[a-f0-9]{64}$'),
  source text NOT NULL CHECK (source IN ('capture-flow','institutional-existing')),
  "draftBindingDigest" text NOT NULL CHECK ("draftBindingDigest" ~ '^[a-f0-9]{64}$'),
  "holderBindingDigest" text NOT NULL CHECK ("holderBindingDigest" ~ '^[a-f0-9]{64}$'),
  "assessmentBindingDigest" text NOT NULL CHECK ("assessmentBindingDigest" ~ '^[a-f0-9]{64}$'),
  "reservedAt" timestamptz NOT NULL,
  "expiresAt" timestamptz NOT NULL CHECK ("expiresAt">"reservedAt")
);
DROP TRIGGER IF EXISTS financial_continuation_immutable ON public."CrmFinancialConsentContinuationDelivery";
CREATE TRIGGER financial_continuation_immutable BEFORE UPDATE OR DELETE ON public."CrmFinancialConsentContinuationDelivery"
FOR EACH ROW EXECUTE FUNCTION public.crm_financial_consent_immutable();
REVOKE ALL ON public."CrmFinancialConsentContinuationDelivery" FROM PUBLIC;
