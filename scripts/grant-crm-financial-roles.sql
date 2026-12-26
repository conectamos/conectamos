-- Candidate group roles only; the database administrator grants them to distinct approved login principals.
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='crm_financial_authority_writer') THEN CREATE ROLE crm_financial_authority_writer NOLOGIN; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='crm_financial_runtime') THEN CREATE ROLE crm_financial_runtime NOLOGIN; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='crm_financial_webhook') THEN CREATE ROLE crm_financial_webhook NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO crm_financial_authority_writer,crm_financial_runtime,crm_financial_webhook;
GRANT SELECT,INSERT ON public."CrmFinancialAuthorityRevision" TO crm_financial_authority_writer;
GRANT SELECT ON public."CrmFinancialAuthorityRevision" TO crm_financial_runtime,crm_financial_webhook;
GRANT SELECT,INSERT ON public."CrmFinancialConsentChallenge",public."CrmFinancialConsentDispatch",
  public."CrmFinancialConsentLinkDelivery",public."CrmFinancialConsentContinuationDelivery",public."CrmFinancialConsentTransport" TO crm_financial_runtime;
GRANT SELECT ON public."CrmFinancialConsentDecision" TO crm_financial_runtime;
GRANT SELECT ON public."CrmFinancialConsentChallenge",public."CrmFinancialConsentDispatch",
  public."CrmFinancialConsentTransport",public."CrmFinancialConsentLinkDelivery",public."CrmFinancialConsentContinuationDelivery" TO crm_financial_webhook;
GRANT SELECT,INSERT ON public."CrmFinancialConsentDecision" TO crm_financial_webhook;
-- Dedicated dispatch uses only the shared normal outbox, quota reads, locks and audit.
GRANT SELECT ON public."CrmConversation",public."CrmRoundRobin",public."CrmMessage",public."CrmReply",public."CrmAudit",public."CrmResponseSample" TO crm_financial_runtime;
GRANT UPDATE ("waitingSince","lastContactAt","updatedAt") ON public."CrmConversation" TO crm_financial_runtime;
GRANT INSERT ON public."CrmMessage",public."CrmReply",public."CrmAudit",public."CrmResponseSample" TO crm_financial_runtime;
GRANT UPDATE (wamid,"deliveryStatus","errorCode","sentAt",attachment) ON public."CrmMessage" TO crm_financial_runtime;
GRANT UPDATE (wamid,status,"sendStartedAt","updatedAt","acceptedAt","leaseToken","leaseUntil","errorCode") ON public."CrmReply" TO crm_financial_runtime;
GRANT USAGE,SELECT ON SEQUENCE public."CrmMessage_readSequence_seq",public."CrmAudit_id_seq" TO crm_financial_runtime;
-- The webhook login keeps its separately approved normal CRM ingest permissions.
