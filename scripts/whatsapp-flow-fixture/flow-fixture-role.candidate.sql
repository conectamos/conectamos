-- Optional provisioning template. Run only as the separately authorized schema administrator,
-- with psql variable fixture_case_ref containing the exact synthetic case approved by the owner.
-- The service login/membership and CA are provisioned separately. No existing role is granted.
CREATE ROLE crm_whatsapp_flow_fixture_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER TABLE movil_flow_fixture.attempt ENABLE ROW LEVEL SECURITY;
ALTER TABLE movil_flow_fixture.attempt FORCE ROW LEVEL SECURITY;
CREATE POLICY fixture_exact_case ON movil_flow_fixture.attempt
  FOR ALL TO crm_whatsapp_flow_fixture_runtime
  USING (case_ref=:'fixture_case_ref')
  WITH CHECK (case_ref=:'fixture_case_ref');
GRANT USAGE ON SCHEMA movil_flow_fixture TO crm_whatsapp_flow_fixture_runtime;
GRANT SELECT,INSERT ON TABLE movil_flow_fixture.attempt TO crm_whatsapp_flow_fixture_runtime;
GRANT UPDATE (state,outbound_digest,event_digest,completion_source_digest,completion_at,received_count,remaining_count,required_count,link_state,link_attempt_id,link_outbound_digest)
  ON TABLE movil_flow_fixture.attempt TO crm_whatsapp_flow_fixture_runtime;
-- No DELETE, TRUNCATE, rights in CRM, or financial tables.

CREATE POLICY fixture_encryption_registration_exact_case ON movil_flow_fixture.encryption_registration
 FOR ALL TO crm_whatsapp_flow_fixture_runtime USING (case_ref=:'fixture_case_ref') WITH CHECK (case_ref=:'fixture_case_ref');
GRANT SELECT,INSERT ON TABLE movil_flow_fixture.encryption_registration TO crm_whatsapp_flow_fixture_runtime;
GRANT UPDATE(state,finished_at) ON TABLE movil_flow_fixture.encryption_registration TO crm_whatsapp_flow_fixture_runtime;
