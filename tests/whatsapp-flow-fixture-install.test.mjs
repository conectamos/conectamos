import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
test('fixture SQL role case isolation and same-cluster privilege detector', async () => {
    const db = new PGlite();
    try {
        const schema = await readFile(new URL('../scripts/whatsapp-flow-fixture/flow-fixture-schema.sql', import.meta.url), 'utf8');
        const grants = await readFile(new URL('../scripts/whatsapp-flow-fixture/flow-fixture-role.candidate.sql', import.meta.url), 'utf8');
        const caseRef = 'LAB-WF-ABCDEF012345';
        await db.exec(schema.replace(/^\uFEFF/, ''));
        await db.exec(grants.replace(/^\uFEFF/, '').replaceAll(":'fixture_case_ref'", "'" + caseRef + "'"));
        await db.exec("CREATE ROLE crm_whatsapp_flow_fixture_login LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS");
        await db.exec("GRANT crm_whatsapp_flow_fixture_runtime TO crm_whatsapp_flow_fixture_login WITH INHERIT FALSE, SET TRUE");
        const rights = await db.query("SELECT has_schema_privilege('crm_whatsapp_flow_fixture_runtime','public','USAGE') AS public_usage");
        assert.equal(rights.rows[0].public_usage, true);
        // Existing PUBLIC USAGE would block the installer same-cluster mode; this
        // disposable database keeps it unmodified. Test the fixture privileges too.
        await db.exec("SET ROLE crm_whatsapp_flow_fixture_runtime");
        const probe = await db.query("SELECT row_security_active('movil_flow_fixture.attempt'::regclass) AS rls,has_table_privilege('movil_flow_fixture.attempt','DELETE') AS can_delete");
        assert.equal(probe.rows[0].rls, true);
        assert.equal(probe.rows[0].can_delete, false);
        const insert = `INSERT INTO movil_flow_fixture.attempt (case_ref,request_ref,recipient_ref,scope_digest,token_digest,source_digest,attempt_id,created_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`;
        const params = [caseRef, 'LAB-FLOW-REQ-' + 'a'.repeat(32), 'LAB-RECIPIENT-' + 'a'.repeat(32), 'a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64),
            '8c90337f-5266-4d51-a4ea-113831c41131', '2026-12-27T17:30:00.000Z', '2026-12-27T17:40:00.000Z'];
        await db.query(insert, params);
        await assert.rejects(db.query(insert, ['LAB-WF-000000000000', ...params.slice(1)]), /row-level security/);
        await assert.rejects(db.query("DELETE FROM movil_flow_fixture.attempt"), /permission denied/);
        const encryptionInsert = `INSERT INTO movil_flow_fixture.encryption_registration(case_ref,phone_digest,flow_digest,approval_digest,spki_sha256) VALUES ($1,$2,$3,$4,$5)`;
        const encryptionParams = [caseRef, 'd'.repeat(64), 'e'.repeat(64), 'f'.repeat(64), '0'.repeat(64)];
        await db.query(encryptionInsert, encryptionParams);
        await assert.rejects(db.query(encryptionInsert, ['LAB-WF-000000000000', ...encryptionParams.slice(1)]), /row-level security/);
        await assert.rejects(db.query("DELETE FROM movil_flow_fixture.encryption_registration"), /permission denied/);
        await db.exec("RESET ROLE");
    }
    finally {
        await db.close();
    }
});
