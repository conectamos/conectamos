-- Additive candidate only. Install after the six existing financial schema/role scripts with all operational gates off.
-- Preserve historic risk records, signatures and immutable decisions. Reuse identifies an independent, narrowly typed act.
ALTER TABLE public."CrmFinancialConsentChallenge" DROP CONSTRAINT IF EXISTS "CrmFinancialConsentChallenge_consentVersion_check";
ALTER TABLE public."CrmFinancialConsentChallenge" DROP CONSTRAINT IF EXISTS "CrmFinancialConsentChallenge_act_check";
ALTER TABLE public."CrmFinancialConsentChallenge" DROP CONSTRAINT IF EXISTS financial_consent_act_pair;
ALTER TABLE public."CrmFinancialConsentChallenge" ADD CONSTRAINT financial_consent_act_pair CHECK (
  ("consentVersion"='risk-finser-v1' AND act='evaluate-financial-risk') OR
  ("consentVersion"='reuse-finser-v1' AND act='continue-existing-financing'
   AND "actDigest"='e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128'
   AND "policyText"='¿Autorizas a FINSER PAY S.A.S. a utilizar tu evaluación de financiación vigente y los datos que nos suministres para completar tu solicitud de compra de celular? Tu decisión es voluntaria. Esta etapa no implica una nueva consulta a DataCrédito Experian')
);

-- The reuse issuer and MOVIL use canonical 64-byte Ed25519 base64url; legacy risk rows keep their hex signatures.
ALTER TABLE public."CrmFinancialAuthorityRevision" DROP CONSTRAINT IF EXISTS "CrmFinancialAuthorityRevision_signature_check";
ALTER TABLE public."CrmFinancialAuthorityRevision" DROP CONSTRAINT IF EXISTS financial_authority_signature_format;
ALTER TABLE public."CrmFinancialAuthorityRevision" ADD CONSTRAINT financial_authority_signature_format CHECK (
  CASE WHEN snapshot->>'actDigest'='e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128'
  THEN signature ~ '^[A-Za-z0-9_-]{85}[AQgw]$'
  ELSE signature ~ '^[a-f0-9]{128}$' END
);

CREATE OR REPLACE FUNCTION public.crm_financial_authority_reuse_binding()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior_act text;
  prior_operation text;
  prior_historical text;
  act_digest text:=NEW.snapshot->>'actDigest';
  operation text:=NEW.snapshot->'operation'->>'kind';
  historical text:=NEW.snapshot->>'historicalRiskConsentDigest';
  new_authorization text;
BEGIN
  -- The existing append trigger has already locked the conversation and exact case.
  SELECT snapshot->>'actDigest',snapshot->'operation'->>'kind',snapshot->>'historicalRiskConsentDigest' INTO prior_act,prior_operation,prior_historical
    FROM public."CrmFinancialAuthorityRevision" WHERE "caseRef"=NEW."caseRef" ORDER BY revision DESC LIMIT 1;
  IF prior_act IS NOT NULL AND prior_act IS DISTINCT FROM act_digest THEN
    RAISE EXCEPTION 'Financial consent act cannot change on an existing case' USING ERRCODE='23514';
  END IF;
  IF act_digest='e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128' THEN
    IF (NEW.snapshot?'consentVersion' AND NEW.snapshot->>'consentVersion' IS DISTINCT FROM 'reuse-finser-v1')
      OR operation IS NULL OR operation NOT IN ('consent','continuation-link','return','revoked')
      OR (operation='continuation-link' AND NEW.snapshot->'operation'->'permit'->>'source' IS DISTINCT FROM 'institutional-existing') THEN
      RAISE EXCEPTION 'Financial reuse authority cannot initiate new capture or evaluation' USING ERRCODE='23514';
    END IF;
    IF prior_operation='revoked' AND operation<>'revoked' THEN RAISE EXCEPTION 'Financial reuse authority is revoked' USING ERRCODE='23514'; END IF;
    IF prior_operation IN ('continuation-link','return') AND operation='consent' THEN RAISE EXCEPTION 'Financial reuse consent cannot be reopened' USING ERRCODE='23514'; END IF;
    IF operation IN ('continuation-link','return') THEN
      new_authorization:=CASE operation WHEN 'continuation-link' THEN NEW.snapshot->'operation'->'permit'->>'authorizationDigest'
        ELSE NEW.snapshot->'operation'->'evidence'->>'authorizationDigest' END;
      IF historical IS NULL OR historical !~ '^[a-f0-9]{64}$' OR new_authorization IS NULL OR historical=new_authorization
        OR historical IN ('f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7','e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128')
        OR (prior_historical IS NOT NULL AND prior_historical IS DISTINCT FROM historical)
        OR (operation='return' AND NOT EXISTS(SELECT 1 FROM public."CrmFinancialAuthorityRevision" a WHERE a."caseRef"=NEW."caseRef"
          AND a.snapshot->'operation'->>'kind'='continuation-link' AND a.snapshot->>'historicalRiskConsentDigest'=historical)) THEN
        RAISE EXCEPTION 'Financial reuse requires separately verified historical risk consent' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.snapshot?'historicalRiskConsentDigest' THEN
      RAISE EXCEPTION 'Consent request cannot invent historical authorization' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.snapshot?'consentVersion' OR NEW.snapshot?'historicalRiskConsentDigest' THEN
    RAISE EXCEPTION 'Legacy authority format cannot claim a different consent version' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.crm_financial_authority_reuse_binding() FROM PUBLIC;
DROP TRIGGER IF EXISTS financial_authority_reuse_binding ON public."CrmFinancialAuthorityRevision";
CREATE TRIGGER financial_authority_reuse_binding BEFORE INSERT ON public."CrmFinancialAuthorityRevision" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_authority_reuse_binding();

CREATE UNIQUE INDEX IF NOT EXISTS financial_reuse_one_continuation ON public."CrmFinancialConsentContinuationDelivery"("caseRef")
  WHERE "actDigest"='e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128';

CREATE OR REPLACE FUNCTION public.crm_financial_reuse_transport_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE version text;
BEGIN
  SELECT "consentVersion" INTO version FROM public."CrmFinancialConsentChallenge"
    WHERE "caseRef"=NEW."caseRef" AND "consentRef"=NEW."consentRef";
  IF version IS DISTINCT FROM 'reuse-finser-v1' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='CrmFinancialConsentLinkDelivery' THEN
    RAISE EXCEPTION 'Financial reuse cannot access initial capture' USING ERRCODE='23514';
  ELSIF TG_TABLE_NAME='CrmFinancialConsentContinuationDelivery' THEN
    IF NEW.source IS DISTINCT FROM 'institutional-existing' THEN
      RAISE EXCEPTION 'Financial reuse requires an existing institutional draft' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='CrmFinancialConsentTransport' THEN
    IF NEW.kind='financial-capture-link' THEN
      RAISE EXCEPTION 'Financial reuse cannot access initial capture' USING ERRCODE='23514';
    ELSIF NEW.kind='financial-return' AND NOT EXISTS(
      SELECT 1 FROM public."CrmFinancialConsentTransport" t
      JOIN public."CrmFinancialConsentContinuationDelivery" x ON x."continuationRef"=t."continuationRef" AND x."deliveryRef"=t."continuationDeliveryRef"
      JOIN public."CrmReply" r ON r.id=t."replyId"
      WHERE t."caseRef"=NEW."caseRef" AND t."consentRef"=NEW."consentRef" AND t.kind='financial-continuation-link'
        AND x."caseRef"=t."caseRef" AND x."consentRef"=t."consentRef" AND x.source='institutional-existing'
        AND r.wamid IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r.status IN ('accepted','sent','delivered','read')
    ) THEN
      RAISE EXCEPTION 'Financial reuse return requires the existing draft continuation receipt' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.crm_financial_reuse_transport_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS financial_reuse_link_guard ON public."CrmFinancialConsentLinkDelivery";
CREATE TRIGGER financial_reuse_link_guard BEFORE INSERT ON public."CrmFinancialConsentLinkDelivery" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_reuse_transport_guard();
DROP TRIGGER IF EXISTS financial_reuse_continuation_guard ON public."CrmFinancialConsentContinuationDelivery";
CREATE TRIGGER financial_reuse_continuation_guard BEFORE INSERT ON public."CrmFinancialConsentContinuationDelivery" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_reuse_transport_guard();
DROP TRIGGER IF EXISTS financial_reuse_transport_guard ON public."CrmFinancialConsentTransport";
CREATE TRIGGER financial_reuse_transport_guard BEFORE INSERT ON public."CrmFinancialConsentTransport" FOR EACH ROW EXECUTE FUNCTION public.crm_financial_reuse_transport_guard();

CREATE OR REPLACE FUNCTION public.crm_financial_reuse_ready()
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT (SELECT count(*)=2 FROM pg_constraint WHERE convalidated AND (
    (conrelid='public."CrmFinancialConsentChallenge"'::regclass AND conname='financial_consent_act_pair') OR
    (conrelid='public."CrmFinancialAuthorityRevision"'::regclass AND conname='financial_authority_signature_format'))
    AND strpos(pg_get_constraintdef(oid),'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128')>0)
  AND (SELECT count(*)=4 FROM pg_trigger WHERE tgenabled IN ('O','A') AND (
    (tgrelid='public."CrmFinancialAuthorityRevision"'::regclass AND tgname='financial_authority_reuse_binding' AND tgfoid='public.crm_financial_authority_reuse_binding()'::regprocedure) OR
    (tgrelid='public."CrmFinancialConsentLinkDelivery"'::regclass AND tgname='financial_reuse_link_guard' AND tgfoid='public.crm_financial_reuse_transport_guard()'::regprocedure) OR
    (tgrelid='public."CrmFinancialConsentContinuationDelivery"'::regclass AND tgname='financial_reuse_continuation_guard' AND tgfoid='public.crm_financial_reuse_transport_guard()'::regprocedure) OR
    (tgrelid='public."CrmFinancialConsentTransport"'::regclass AND tgname='financial_reuse_transport_guard' AND tgfoid='public.crm_financial_reuse_transport_guard()'::regprocedure)))
  AND EXISTS(SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='financial_reuse_one_continuation'
    AND i.indrelid='public."CrmFinancialConsentContinuationDelivery"'::regclass AND i.indisvalid AND i.indisunique
    AND strpos(pg_get_expr(i.indpred,i.indrelid),'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128')>0)
  AND (SELECT count(*)=2 FROM pg_proc WHERE oid IN (to_regprocedure('public.crm_financial_webhook_assignment_target(integer)'),
      to_regprocedure('public.crm_financial_webhook_assignment_advisors(timestamptz,timestamptz,boolean)')) AND prosecdef
    AND proconfig @> ARRAY['search_path=pg_catalog, public'] AND has_function_privilege('crm_financial_webhook',oid,'EXECUTE')
    AND NOT has_function_privilege('crm_financial_runtime',oid,'EXECUTE') AND NOT has_function_privilege('crm_financial_authority_writer',oid,'EXECUTE'))
$$;
REVOKE ALL ON FUNCTION public.crm_financial_reuse_ready() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_financial_reuse_ready() TO crm_financial_runtime,crm_financial_webhook;

-- The segregated webhook principal runs the existing signed CRM ingest transaction,
-- including ordinary messages in the same provider batch. Its scope is ingress only.
GRANT SELECT ON public."CrmConversation",public."CrmMessage",public."CrmContactAlias",public."CrmDeletedEvent",public."CrmReply",
  public."CrmAudit",public."CrmResponseSample",public."CrmRoundRobin" TO crm_financial_webhook;
GRANT INSERT (scope,"phoneNumberId","wabaId","contactId",phone,name,"createdAt","updatedAt") ON public."CrmConversation" TO crm_financial_webhook;
GRANT INSERT (scope,"contactId","conversationId") ON public."CrmContactAlias" TO crm_financial_webhook;
GRANT INSERT ("conversationId",scope,wamid,direction,text,author,"sentAt",attachment,"replyToWamid") ON public."CrmMessage" TO crm_financial_webhook;
GRANT INSERT ("conversationId","actorKey",action,metadata,"createdAt") ON public."CrmAudit" TO crm_financial_webhook;
GRANT INSERT ("conversationId","outboundMessageId","profileId",seconds),DELETE ON public."CrmResponseSample" TO crm_financial_webhook;
GRANT UPDATE (name,phone,"lastInboundAt","lastContactAt","waitingSince",status,"closedAt",version,"updatedAt","assigneeProfileId","assigneeName","sedeId") ON public."CrmConversation" TO crm_financial_webhook;
GRANT UPDATE (wamid,"deliveryStatus","errorCode","sentAt",attachment,"deliveryAt") ON public."CrmMessage" TO crm_financial_webhook;
GRANT UPDATE (wamid,status,"acceptedAt","leaseToken","leaseUntil","errorCode","updatedAt","deliveryAt") ON public."CrmReply" TO crm_financial_webhook;
GRANT UPDATE (mode,version,"updatedAt","lastProfileId") ON public."CrmRoundRobin" TO crm_financial_webhook;
GRANT USAGE,SELECT ON SEQUENCE public."CrmMessage_readSequence_seq",public."CrmAudit_id_seq" TO crm_financial_webhook;
-- Exact existing assignment reads and row locks. No direct directory or session
-- SELECT/UPDATE grants are needed by the webhook login.
CREATE OR REPLACE FUNCTION public.crm_financial_webhook_assignment_target(p_profile integer)
RETURNS TABLE(id integer,name text,"sedeId" integer) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT p.id,p.nombre::text,site."sedeId" FROM public."CrmAdvisor" a JOIN public."PerfilVendedor" p ON p.id=a."profileId"
  JOIN LATERAL(SELECT ps."sedeId" FROM public."PerfilVendedorSede" ps JOIN public."Sede" s ON s.id=ps."sedeId"
    WHERE ps."perfilVendedorId"=p.id AND s.activa=true AND s."eliminadoEn" IS NULL ORDER BY ps."sedeId" LIMIT 1 FOR SHARE OF ps,s) site ON true
  WHERE p.id=p_profile AND a.enabled=true AND p.tipo::text='VENDEDOR' AND p.activo=true AND p."eliminadoEn" IS NULL FOR SHARE OF a,p
$$;
CREATE OR REPLACE FUNCTION public.crm_financial_webhook_assignment_advisors(p_presence timestamptz,p_session timestamptz,p_offline boolean)
RETURNS TABLE("profileId" integer,name text,"sedeId" integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_offline THEN
    RETURN QUERY SELECT a."profileId",p.nombre::text,site."sedeId" FROM public."CrmAdvisor" a
      JOIN public."PerfilVendedor" p ON p.id=a."profileId"
      JOIN LATERAL(SELECT ps."sedeId" FROM public."PerfilVendedorSede" ps JOIN public."Sede" s ON s.id=ps."sedeId"
        WHERE ps."perfilVendedorId"=p.id AND (a."sedeId" IS NULL OR ps."sedeId"=a."sedeId")
        AND s.activa=true AND s."eliminadoEn" IS NULL ORDER BY ps."sedeId" LIMIT 1 FOR SHARE OF ps,s) site ON true
      WHERE a.enabled=true AND p.activo=true AND p."eliminadoEn" IS NULL AND p.tipo::text='VENDEDOR'
      AND (a."userId" IS NULL OR EXISTS(SELECT 1 FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
        WHERE u.id=a."userId" AND u.activo=true AND u."sedeId"=site."sedeId" AND upper(trim(r.nombre)) NOT IN ('BODEGA','FACTURADOR') FOR SHARE OF u,r))
      AND (a."lastSeenAt">p_presence AND p."activeSessionKey"=a."sessionKey" AND p."activeSessionLastSeenAt">p_session) IS NOT TRUE
      ORDER BY a."profileId" FOR SHARE OF a,p;
  ELSE
    RETURN QUERY SELECT a."profileId",p.nombre::text,a."sedeId" FROM public."CrmAdvisor" a
      JOIN public."PerfilVendedor" p ON p.id=a."profileId" JOIN public."Usuario" u ON u.id=a."userId" JOIN public."Sede" s ON s.id=a."sedeId"
      JOIN public."Rol" r ON r.id=u."rolId" JOIN public."PerfilVendedorSede" ps ON ps."perfilVendedorId"=p.id AND ps."sedeId"=a."sedeId"
      WHERE a.enabled=true AND a.available=true AND a."lastSeenAt">p_presence
      AND p.activo=true AND p."eliminadoEn" IS NULL AND p.tipo::text='VENDEDOR' AND p."activeSessionKey"=a."sessionKey"
      AND p."activeSessionLastSeenAt">p_session AND u.activo=true AND u."sedeId"=a."sedeId"
      AND upper(trim(r.nombre)) NOT IN ('BODEGA','FACTURADOR') AND s.activa=true AND s."eliminadoEn" IS NULL
      ORDER BY a."profileId" FOR SHARE OF a,p,u,s,r,ps;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.crm_financial_webhook_assignment_target(integer),public.crm_financial_webhook_assignment_advisors(timestamptz,timestamptz,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_financial_webhook_assignment_target(integer),public.crm_financial_webhook_assignment_advisors(timestamptz,timestamptz,boolean) TO crm_financial_webhook;
DO $$ BEGIN
  IF to_regclass('public."MarketingCrmReferral"') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ("messageId"),INSERT ("messageId","adId","ctwaClid",headline,"createdAt") ON public."MarketingCrmReferral" TO crm_financial_webhook';
  END IF;
END $$;
