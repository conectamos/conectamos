-- Candidate only. Apply after the seven financial schema/role scripts, with admission disabled.
-- The issuer service receives only one locked source observation. No direct directory grants.
CREATE OR REPLACE FUNCTION public.crm_financial_authority_admission_source(
  p_conversation uuid,p_waba text,p_line text,p_pilot_start timestamptz
) RETURNS TABLE ("conversationId" uuid,"sourceVersion" integer,"inboundId" uuid,"recipient" text,"lastInboundAt" timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_conversation IS NULL OR p_waba !~ '^[0-9]{5,30}$' OR p_line !~ '^[0-9]{5,30}$' OR
     p_pilot_start IS NULL OR p_pilot_start>clock_timestamp() OR p_pilot_start<=clock_timestamp()-interval '7 days' THEN
    RETURN;
  END IF;
  -- The normal financial authority and outbox use this order: conversation, then advisory authority.
  PERFORM 1 FROM public."CrmConversation" c WHERE c.id=p_conversation AND c."wabaId"=p_waba AND c."phoneNumberId"=p_line
    AND c."deletedAt" IS NULL AND c.status<>'closed' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crm-financial-authority:'||p_conversation::text,0));
  RETURN QUERY SELECT c.id,c.version,i.id,c."contactId",c."lastInboundAt"
    FROM public."CrmConversation" c
    JOIN LATERAL (SELECT m.id,m."sentAt",m."createdAt",m.scope,m.wamid FROM public."CrmMessage" m
      WHERE m."conversationId"=c.id AND m.direction='inbound' ORDER BY m."readSequence" DESC LIMIT 1) i ON true
    WHERE c.id=p_conversation AND c.scope=p_waba||':'||p_line AND c."wabaId"=p_waba AND c."phoneNumberId"=p_line
      AND c."deletedAt" IS NULL AND c.status<>'closed' AND c."closedAt" IS NULL AND c.version>0
      AND c."contactId" ~ '^([1-9][0-9]{6,14}|[A-Z]{2}\.[A-Za-z0-9]{1,128})$'
      AND i.scope=c.scope AND length(i.wamid) BETWEEN 7 AND 506 AND i.wamid ~ '^wamid\.[A-Za-z0-9_+/=.-]+$'
      AND i."sentAt">=p_pilot_start AND i."createdAt">=p_pilot_start
      AND c."lastInboundAt"=i."sentAt" AND c."lastInboundAt"<=clock_timestamp()
      AND c."lastInboundAt"+interval '24 hours'>clock_timestamp()+interval '2 minutes'
      AND NOT EXISTS(SELECT 1 FROM public."CrmConversation" other WHERE other.id<>c.id AND other."deletedAt" IS NULL
        AND other."wabaId"=p_waba AND other."phoneNumberId"=p_line AND other."contactId"=c."contactId")
      AND EXISTS(SELECT 1 FROM public."CrmContactAlias" alias WHERE alias.scope=c.scope AND alias."contactId"=c."contactId" AND alias."conversationId"=c.id)
      AND NOT EXISTS(SELECT 1 FROM public."CrmContactAlias" alias WHERE alias.scope=c.scope AND alias."contactId"=c."contactId" AND alias."conversationId"<>c.id)
      AND NOT EXISTS(SELECT 1 FROM public."CrmMessage" hold WHERE hold."conversationId"=c.id AND hold.direction='inbound'
        AND hold."createdAt">=p_pilot_start AND hold."sentAt">=p_pilot_start
        AND translate(lower(hold.text),'áéíóúñü','aeiounu')~'(^|[^a-z])(stop|salir|basta|rechazar|no autorizo|no me interesa|no me (escriban|escribas|contacten|contactes|llamen|llames)|no quiero (mensajes|que me escriban|que me contacten|continuar|seguir)|retiro (mi )?consentimiento|revoco (mi )?consentimiento|atencion humana|asesor humano|hablar con (una )?persona|hablar con (un )?humano)([^a-z]|$)');
END $$;
REVOKE ALL ON FUNCTION public.crm_financial_authority_admission_source(uuid,text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_financial_authority_admission_source(uuid,text,text,timestamptz) TO crm_financial_authority_writer;
GRANT EXECUTE ON FUNCTION public.crm_financial_reuse_ready() TO crm_financial_authority_writer;
