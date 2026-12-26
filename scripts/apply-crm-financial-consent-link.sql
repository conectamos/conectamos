-- Optional dedicated handoff of the single FINSER capture link. No raw URL or token in this ledger.
CREATE TABLE IF NOT EXISTS public."CrmFinancialConsentLinkDelivery" (
  "caseRef" text PRIMARY KEY REFERENCES public."CrmFinancialConsentChallenge"("caseRef") ON DELETE RESTRICT,
  "consentRef" text NOT NULL UNIQUE REFERENCES public."CrmFinancialConsentDecision"("consentRef") ON DELETE RESTRICT,
  "formRef" text NOT NULL UNIQUE CHECK ("formRef" ~ '^MFIN-F-[a-f0-9]{32}$'),
  "deliveryRef" text NOT NULL UNIQUE CHECK ("deliveryRef" ~ '^MFIN-D-[a-f0-9]{32}$'),
  "actDigest" text NOT NULL CHECK ("actDigest" ~ '^[a-f0-9]{64}$'),
  "authorizationDigest" text NOT NULL CHECK ("authorizationDigest" ~ '^[a-f0-9]{64}$'),
  "linkDigest" text NOT NULL UNIQUE CHECK ("linkDigest" ~ '^[a-f0-9]{64}$'),
  "reservedAt" timestamptz NOT NULL,
  "expiresAt" timestamptz NOT NULL CHECK ("expiresAt">"reservedAt")
);
DROP TRIGGER IF EXISTS financial_consent_link_delivery_immutable ON public."CrmFinancialConsentLinkDelivery";
CREATE TRIGGER financial_consent_link_delivery_immutable BEFORE UPDATE OR DELETE ON public."CrmFinancialConsentLinkDelivery" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_consent_immutable();
REVOKE ALL ON public."CrmFinancialConsentLinkDelivery" FROM PUBLIC;
