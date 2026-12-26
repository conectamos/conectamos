-- Candidate for a dedicated extension of the normal CRM reply reservation.
-- Insert in the same transaction as CrmReply, never with a raw link or token.
CREATE TABLE IF NOT EXISTS public."CrmFinancialConsentTransport" (
  "caseRef" text NOT NULL REFERENCES public."CrmFinancialConsentChallenge"("caseRef") ON DELETE RESTRICT,
  "consentRef" text NOT NULL REFERENCES public."CrmFinancialConsentChallenge"("consentRef") ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('financial-consent','financial-capture-link','financial-continuation-link','financial-return')),
  "replyId" uuid PRIMARY KEY REFERENCES public."CrmReply"(id) ON DELETE RESTRICT,
  "inboundId" uuid NOT NULL REFERENCES public."CrmMessage"(id) ON DELETE RESTRICT,
  "payloadDigest" text NOT NULL CHECK ("payloadDigest" ~ '^[a-f0-9]{64}$'),
  "sourceVersion" integer NOT NULL CHECK ("sourceVersion">0),
  "linkDeliveryRef" text UNIQUE REFERENCES public."CrmFinancialConsentLinkDelivery"("deliveryRef") ON DELETE RESTRICT,
  "continuationRef" text UNIQUE REFERENCES public."CrmFinancialConsentContinuationDelivery"("continuationRef") ON DELETE RESTRICT,
  "continuationDeliveryRef" text UNIQUE REFERENCES public."CrmFinancialConsentContinuationDelivery"("deliveryRef") ON DELETE RESTRICT,
  "continuationEvidence" jsonb,
  "displayText" text NOT NULL CHECK (length("displayText") BETWEEN 1 AND 1024),
  "returnEvidence" jsonb,
  "resultRef" text UNIQUE CHECK ("resultRef" ~ '^MFIN-R-[a-f0-9]{32}$'),
  "resumeRef" text UNIQUE CHECK ("resumeRef" ~ '^MFIN-U-[a-f0-9]{32}$'),
  "receiptRef" text NOT NULL UNIQUE CHECK ("receiptRef" ~ '^MFIN-E-[a-f0-9]{32}$'),
  "messageRef" text NOT NULL UNIQUE CHECK ("messageRef" ~ '^MFIN-M-[a-f0-9]{32}$'),
  "createdAt" timestamptz NOT NULL,
  CHECK ((kind='financial-capture-link')=("linkDeliveryRef" IS NOT NULL)),
  CHECK ((kind='financial-continuation-link' AND "continuationRef" IS NOT NULL AND "continuationDeliveryRef" IS NOT NULL AND "continuationEvidence" IS NOT NULL)
      OR (kind<>'financial-continuation-link' AND "continuationRef" IS NULL AND "continuationDeliveryRef" IS NULL AND "continuationEvidence" IS NULL)),
  CHECK ((kind='financial-return')=("returnEvidence" IS NOT NULL AND "resultRef" IS NOT NULL AND "resumeRef" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "CrmFinancialTransport_case_kind_single" ON public."CrmFinancialConsentTransport"("caseRef",kind) WHERE kind<>'financial-continuation-link';
DROP TRIGGER IF EXISTS financial_transport_immutable ON public."CrmFinancialConsentTransport";
CREATE TRIGGER financial_transport_immutable BEFORE UPDATE OR DELETE ON public."CrmFinancialConsentTransport"
FOR EACH ROW EXECUTE FUNCTION public.crm_financial_consent_immutable();
REVOKE ALL ON public."CrmFinancialConsentTransport" FROM PUBLIC;
