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
        // Bare PUBLIC USAGE is harmless; test that exact fixture row isolation still holds.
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
test('schema-only installer and runtime permit PUBLIC USAGE but reject effective app data/DDL/definer privileges', async () => {
    const db = new PGlite();
    try {
        const install = await readFile(new URL('../scripts/whatsapp-flow-fixture/install-flow-fixture.mjs', import.meta.url), 'utf8');
        const runtime = await readFile(new URL('../lib/flow-fixture-server-runtime.ts', import.meta.url), 'utf8');
        const installerSql = install.match(/const rights=await admin\.query\(`([\s\S]*?)`,\[\[group,login\]\]\)/)?.[1];
        const runtimeSql = runtime.match(/const rights=await client\.query\(`([\s\S]*?)`\)/)?.[1];
        assert.ok(installerSql && runtimeSql);
        const group = 'crm_whatsapp_flow_fixture_runtime', login = 'crm_whatsapp_flow_fixture_login';
        await db.exec(`CREATE ROLE ${group} NOLOGIN NOINHERIT NOBYPASSRLS; CREATE ROLE ${login} LOGIN NOINHERIT NOBYPASSRLS;
    GRANT ${group} TO ${login} WITH INHERIT FALSE, SET TRUE;
    CREATE TABLE public.fixture_real_data(id int,secret text);
    CREATE SEQUENCE public.fixture_real_sequence;
    CREATE FUNCTION public.fixture_invoker() RETURNS integer LANGUAGE sql SECURITY INVOKER AS 'SELECT 1';`);
        const usage = await db.query("SELECT has_schema_privilege($1,'public','USAGE') AS usage,has_schema_privilege($1,'public','CREATE') AS creation", [group]);
        assert.deepEqual(usage.rows[0], { usage: true, creation: false });
        async function checks(expected) {
            assert.deepEqual((await db.query(installerSql, [[group, login]])).rows[0], expected);
            await db.exec(`SET SESSION AUTHORIZATION ${login}; SET ROLE ${group};`);
            try {
                assert.deepEqual((await db.query(runtimeSql)).rows[0], expected);
            }
            finally {
                await db.exec("RESET ROLE; SET SESSION AUTHORIZATION DEFAULT");
            }
        }
        const none = { schema_grant: false, relation_grant: false, sequence_grant: false, routine_grant: false };
        await checks(none);
        // Default USAGE never confers data access. Detect effective grants to both
        // roles, even one granted to the LOGIN but not inherited by SET ROLE.
        await db.exec("GRANT SELECT ON public.fixture_real_data TO PUBLIC");
        await checks({ ...none, relation_grant: true });
        await db.exec("REVOKE SELECT ON public.fixture_real_data FROM PUBLIC");
        await db.exec(`GRANT SELECT(secret) ON public.fixture_real_data TO ${login}`);
        await checks({ ...none, relation_grant: true });
        await db.exec(`REVOKE SELECT(secret) ON public.fixture_real_data FROM ${login}`);
        await db.exec("GRANT USAGE ON SEQUENCE public.fixture_real_sequence TO PUBLIC");
        await checks({ ...none, sequence_grant: true });
        await db.exec("REVOKE USAGE ON SEQUENCE public.fixture_real_sequence FROM PUBLIC");
        await db.exec("ALTER FUNCTION public.fixture_invoker() SECURITY DEFINER");
        await checks({ ...none, routine_grant: true });
        await db.exec("REVOKE EXECUTE ON FUNCTION public.fixture_invoker() FROM PUBLIC");
        await checks(none);
        await db.exec("GRANT CREATE ON SCHEMA public TO PUBLIC");
        await checks({ ...none, schema_grant: true });
    }
    finally {
        await db.close();
    }
});
