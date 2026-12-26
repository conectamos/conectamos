-- Candidate authority registry. Provisioning comes only from the approved institutional issuer.
CREATE TABLE IF NOT EXISTS public."CrmFinancialAuthorityRevision" (
  "caseRef" text NOT NULL CHECK ("caseRef" ~ '^MFIN-[a-f0-9]{32}$'),
  revision integer NOT NULL CHECK (revision>0),
  "conversationId" uuid NOT NULL REFERENCES public."CrmConversation"(id) ON DELETE RESTRICT,
  "issuerKeyId" text NOT NULL CHECK ("issuerKeyId" ~ '^[A-Za-z0-9_-]{1,64}$'),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
  signature text NOT NULL CHECK (signature ~ '^[a-f0-9]{128}$'),
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY("caseRef",revision),
  CHECK (snapshot->>'caseRef'="caseRef" AND snapshot->>'conversationId'="conversationId"::text AND (snapshot->>'revision')::integer=revision)
);
CREATE INDEX IF NOT EXISTS "CrmFinancialAuthority_conversation" ON public."CrmFinancialAuthorityRevision"("conversationId","caseRef",revision DESC);
CREATE OR REPLACE FUNCTION public.crm_financial_authority_append()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior integer; previous_conversation uuid;
BEGIN
  -- Same order as the outbox: CRM conversation before authority lock.
  PERFORM 1 FROM public."CrmConversation" WHERE id=NEW."conversationId" FOR KEY SHARE;
  PERFORM pg_advisory_xact_lock(hashtextextended('crm-financial-authority:'||NEW."conversationId"::text,0));
  -- A case cannot be reassigned to a different CRM customer.
  PERFORM pg_advisory_xact_lock(hashtextextended('crm-financial-case:'||NEW."caseRef",0));
  SELECT revision,"conversationId" INTO prior,previous_conversation FROM public."CrmFinancialAuthorityRevision" WHERE "caseRef"=NEW."caseRef" ORDER BY revision DESC LIMIT 1;
  IF (prior IS NULL AND NEW.revision<>1) OR (prior IS NOT NULL AND (NEW.revision<>prior+1 OR previous_conversation<>NEW."conversationId")) THEN
    RAISE EXCEPTION 'Financial authority revision invalid' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.crm_financial_authority_append() FROM PUBLIC;
DROP TRIGGER IF EXISTS financial_authority_append ON public."CrmFinancialAuthorityRevision";
CREATE TRIGGER financial_authority_append BEFORE INSERT ON public."CrmFinancialAuthorityRevision" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_authority_append();
DROP TRIGGER IF EXISTS financial_authority_immutable ON public."CrmFinancialAuthorityRevision";
CREATE TRIGGER financial_authority_immutable BEFORE UPDATE OR DELETE ON public."CrmFinancialAuthorityRevision" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_consent_immutable();
REVOKE ALL ON public."CrmFinancialAuthorityRevision" FROM PUBLIC;
