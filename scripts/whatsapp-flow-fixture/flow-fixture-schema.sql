-- Candidate, isolated fixture only. Never apply to existing CRM without explicit authorization.
CREATE SCHEMA movil_flow_fixture;
CREATE TABLE movil_flow_fixture.attempt (
  case_ref text PRIMARY KEY CHECK (case_ref ~ '^LAB-WF-[A-F0-9]{12}$'),
  request_ref text NOT NULL UNIQUE CHECK (request_ref ~ '^LAB-FLOW-REQ-[a-f0-9]{32}$'),
  recipient_ref text NOT NULL UNIQUE CHECK (recipient_ref ~ '^LAB-RECIPIENT-[a-f0-9]{32}$'),
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[a-f0-9]{64}$'),
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[a-f0-9]{64}$'),
  source_digest text NOT NULL CHECK (source_digest ~ '^[a-f0-9]{64}$'),
  attempt_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at+interval '20 minutes'),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','accepted','uncertain','received','held')),
  outbound_digest text UNIQUE CHECK (outbound_digest ~ '^[a-f0-9]{64}$'),
  event_digest text UNIQUE CHECK (event_digest ~ '^[a-f0-9]{64}$'),
  completion_source_digest text CHECK (completion_source_digest ~ '^[a-f0-9]{64}$'),
  completion_at timestamptz,
  link_state text NOT NULL DEFAULT 'none' CHECK (link_state IN ('none','reserved','accepted','uncertain')),
  link_attempt_id uuid UNIQUE CHECK (link_attempt_id<>attempt_id),
  link_outbound_digest text UNIQUE CHECK (link_outbound_digest ~ '^[a-f0-9]{64}$'),
  received_count int,
  remaining_count int,
  required_count int,
  CHECK ((state IN ('reserved','uncertain') AND outbound_digest IS NULL AND event_digest IS NULL)
    OR (state='accepted' AND outbound_digest IS NOT NULL AND event_digest IS NULL)
    OR (state IN ('received','held') AND outbound_digest IS NOT NULL AND event_digest IS NOT NULL)),
  CHECK ((event_digest IS NULL AND completion_source_digest IS NULL AND completion_at IS NULL)
    OR (event_digest IS NOT NULL AND completion_source_digest IS NOT NULL AND completion_at IS NOT NULL
      AND completion_at >= created_at-interval '1 second' AND completion_at<expires_at)),
  CHECK ((link_state='none' AND link_attempt_id IS NULL AND link_outbound_digest IS NULL)
    OR (state='received' AND link_state IN ('reserved','uncertain') AND link_attempt_id IS NOT NULL AND link_outbound_digest IS NULL)
    OR (state='received' AND link_state='accepted' AND link_attempt_id IS NOT NULL AND link_outbound_digest IS NOT NULL)),
  CHECK ((state IN ('reserved','accepted','uncertain') AND received_count IS NULL AND remaining_count IS NULL AND required_count IS NULL)
    OR (state IN ('received','held') AND received_count IS NOT NULL AND remaining_count IS NOT NULL AND required_count IS NOT NULL
      AND received_count>=0 AND remaining_count>=0 AND required_count=14 AND received_count+remaining_count=required_count))
);
CREATE FUNCTION movil_flow_fixture.guard_attempt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'reserved' OR NEW.link_state<>'none' THEN RAISE EXCEPTION 'flow-fixture state invalid'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.case_ref<>OLD.case_ref OR NEW.request_ref<>OLD.request_ref OR NEW.recipient_ref<>OLD.recipient_ref
    OR NEW.scope_digest<>OLD.scope_digest OR NEW.token_digest<>OLD.token_digest OR NEW.source_digest<>OLD.source_digest
    OR NEW.attempt_id<>OLD.attempt_id OR NEW.created_at<>OLD.created_at OR NEW.expires_at<>OLD.expires_at
    OR NOT (((OLD.state='reserved' AND NEW.state IN ('accepted','uncertain'))
      OR (OLD.state='accepted' AND NEW.state IN ('received','held') AND NEW.outbound_digest=OLD.outbound_digest))
      AND NEW.link_state='none'
      OR (OLD.state='received' AND NEW.state='received'
        AND NEW.outbound_digest=OLD.outbound_digest AND NEW.event_digest=OLD.event_digest
        AND NEW.completion_source_digest=OLD.completion_source_digest AND NEW.completion_at=OLD.completion_at
        AND NEW.received_count=OLD.received_count AND NEW.remaining_count=OLD.remaining_count AND NEW.required_count=OLD.required_count
        AND ((OLD.link_state='none' AND NEW.link_state='reserved')
          OR (OLD.link_state='reserved' AND NEW.link_state IN ('accepted','uncertain') AND NEW.link_attempt_id=OLD.link_attempt_id))))
  THEN RAISE EXCEPTION 'flow-fixture transition blocked'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER flow_fixture_guard BEFORE INSERT OR UPDATE ON movil_flow_fixture.attempt
FOR EACH ROW EXECUTE PROCEDURE movil_flow_fixture.guard_attempt();
REVOKE ALL ON SCHEMA movil_flow_fixture FROM PUBLIC;
REVOKE ALL ON TABLE movil_flow_fixture.attempt FROM PUBLIC;
REVOKE ALL ON FUNCTION movil_flow_fixture.guard_attempt() FROM PUBLIC;
-- A dedicated NOLOGIN role must be created and granted only via the approved installer.
-- Grant schema USAGE + table SELECT/INSERT and UPDATE(state,outbound_digest,event_digest,completion_source_digest,completion_at,received_count,remaining_count,required_count,link_state,link_attempt_id,link_outbound_digest),
-- restricted to exactly the approved fixed synthetic case via FORCE RLS; no DELETE/TRUNCATE.
-- Do not grant this table to existing CRM, financial, or pilot roles.

-- Separate additive fixture-only durable guard. Do not run against a live DB
-- until the exact release, manifest, and initial fixture schema are verified.
CREATE TABLE movil_flow_fixture.encryption_registration (
 case_ref text PRIMARY KEY CHECK (case_ref ~ '^LAB-WF-[A-F0-9]{12}$'),
 phone_digest text NOT NULL UNIQUE CHECK (phone_digest ~ '^[a-f0-9]{64}$'),
 flow_digest text NOT NULL CHECK (flow_digest ~ '^[a-f0-9]{64}$'),
 approval_digest text NOT NULL CHECK (approval_digest ~ '^[a-f0-9]{64}$'),
 spki_sha256 text NOT NULL CHECK (spki_sha256 ~ '^[a-f0-9]{64}$'),
 state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','verified','uncertain','existing-blocked')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,
 CHECK ((state='reserved' AND finished_at IS NULL) OR (state<>'reserved' AND finished_at IS NOT NULL AND finished_at>=created_at))
);
CREATE FUNCTION movil_flow_fixture.guard_encryption_registration() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'reserved' OR NEW.finished_at IS NOT NULL THEN RAISE EXCEPTION 'fixture encryption registration blocked'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.state<>'reserved' OR NEW.state='reserved' OR NEW.case_ref<>OLD.case_ref OR NEW.phone_digest<>OLD.phone_digest
   OR NEW.flow_digest<>OLD.flow_digest OR NEW.approval_digest<>OLD.approval_digest OR NEW.spki_sha256<>OLD.spki_sha256
   OR NEW.created_at<>OLD.created_at THEN RAISE EXCEPTION 'fixture encryption registration blocked'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fixture_encryption_registration_guard BEFORE INSERT OR UPDATE ON movil_flow_fixture.encryption_registration
 FOR EACH ROW EXECUTE PROCEDURE movil_flow_fixture.guard_encryption_registration();
REVOKE ALL ON TABLE movil_flow_fixture.encryption_registration FROM PUBLIC;
REVOKE ALL ON FUNCTION movil_flow_fixture.guard_encryption_registration() FROM PUBLIC;
ALTER TABLE movil_flow_fixture.encryption_registration ENABLE ROW LEVEL SECURITY;
ALTER TABLE movil_flow_fixture.encryption_registration FORCE ROW LEVEL SECURITY;
