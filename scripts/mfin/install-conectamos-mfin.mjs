import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { conectamosRootFingerprint, normalizeCaFingerprint, openBootstrapConectamosDatabase, openMaterialVerifiedDatabaseTls, privateDatabaseTarget } from "./database-ca.mjs";

export const sourceRevision = "d9927769b6d7f6190ebc6ae637a70ea43ea2b33e";
export const migrations = Object.freeze([
  ["apply-crm-financial-consent.sql", "821aadcdab4f453cb242bf888f84cc4ebf9e7e14a4461d341c102c58fe299a10"],
  ["apply-crm-financial-consent-link.sql", "bdaf65df502f4cbbd2c225f7dd9c0ace874149208fbc1483f3dbfe09581772aa"],
  ["apply-crm-financial-continuation.sql", "6ea6fe89d9c35290ae8af06b29fbc8f1af35dbcd00035110470d56f4abf48b00"],
  ["apply-crm-financial-transport-binding.sql", "ec4621f2afe47c5acac97803f19d0e1796cd7990b18da0e1b86a1e5fd17310fd"],
  ["apply-crm-financial-authority.sql", "74f1e4d590c1f88127052d00fdc2aa943139bcbd116ec32da894f02825934c68"],
  ["grant-crm-financial-roles.sql", "fbb89957b9c70721788a9533b48b1d76063d5b84bb20f5d2950d0ce2fbba656a"],
  ["apply-crm-financial-reuse-consent.sql", "548ee10f7fc32849ffc4a26eb2fd9ffa042e57af48b364159ff16b0bae42f1cf"],
  ["apply-crm-financial-authority-admission.sql", "958bb8316c8711d818129a026aa7078bc38ed95efa2a60187b1470e9004ee95a"],
]);
const sha = value => createHash("sha256").update(value).digest("hex");
const manifest = sha(JSON.stringify([sourceRevision, migrations]));
const unavailable = code => new Error("Instalación MFIN CONECTAMOS no acreditada (" + code + ").");
const gates = [
  "CRM_FINANCIAL_CAPTURE_ENABLED", "CRM_FINANCIAL_REUSE_ACT_ENABLED", "CRM_FINANCIAL_AUTHORITY_ADMISSION_ENABLED", "CRM_FINANCIAL_INSTALLATION_APPROVED",
  "CRM_FINANCIAL_INSTITUTIONAL_APPROVED", "CRM_FINANCIAL_PRIVACY_APPROVED",
  "CRM_FINANCIAL_DISPATCH_APPROVED", "CRM_FINANCIAL_SOURCE_PROOF_APPROVED",
];
const roles = [
  ["crm_financial_runtime", "crm_financial_runtime_login"],
  ["crm_financial_webhook", "crm_financial_webhook_login"],
  ["crm_financial_authority_writer", "crm_financial_authority_writer_login"],
];
const loginEnvironment = [
  ["CRM_FINANCIAL_DATABASE_URL", "CRM_FINANCIAL_DATABASE_ROLE"],
  ["CRM_FINANCIAL_WEBHOOK_DATABASE_URL", "CRM_FINANCIAL_WEBHOOK_ROLE"],
  ["CRM_FINANCIAL_AUTHORITY_DATABASE_URL", "CRM_FINANCIAL_AUTHORITY_ROLE"],
];
const financialTables = [
  "CrmFinancialConsentChallenge", "CrmFinancialConsentDispatch", "CrmFinancialConsentDecision",
  "CrmFinancialConsentLinkDelivery", "CrmFinancialConsentContinuationDelivery",
  "CrmFinancialConsentTransport", "CrmFinancialAuthorityRevision",
];
const runtimeOrdinary = {
  CrmConversation: { select:true, update:["waitingSince", "lastContactAt", "updatedAt"] },
  CrmRoundRobin: { select:true },
  CrmMessage: { select:true, insert:true, update:["wamid", "deliveryStatus", "errorCode", "sentAt", "attachment"] },
  CrmReply: { select:true, insert:true, update:["wamid", "status", "sendStartedAt", "updatedAt", "acceptedAt", "leaseToken", "leaseUntil", "errorCode"] },
  CrmAudit: { select:true, insert:true },
  CrmResponseSample: { select:true, insert:true },
};
const webhookOrdinary = {
  CrmConversation: { select:true, insert:["scope","phoneNumberId","wabaId","contactId","phone","name","createdAt","updatedAt"],
    update:["name","phone","lastInboundAt","lastContactAt","waitingSince","status","closedAt","version","updatedAt","assigneeProfileId","assigneeName","sedeId"] },
  CrmRoundRobin: { select:true, update:["mode","version","updatedAt","lastProfileId"] },
  CrmMessage: { select:true, insert:["conversationId","scope","wamid","direction","text","author","sentAt","attachment","replyToWamid"],
    update:["wamid","deliveryStatus","errorCode","sentAt","attachment","deliveryAt"] },
  CrmReply: { select:true, update:["wamid","status","acceptedAt","leaseToken","leaseUntil","errorCode","updatedAt","deliveryAt"] },
  CrmAudit: { select:true, insert:["conversationId","actorKey","action","metadata","createdAt"] },
  CrmResponseSample: { select:true, insert:["conversationId","outboundMessageId","profileId","seconds"], delete:true },
  CrmContactAlias: { select:true, insert:["scope","contactId","conversationId"] },
  CrmDeletedEvent: { select:true },
};
const directoryTables = ["CrmAdvisor","PerfilVendedor","Usuario","Rol","Sede","PerfilVendedorSede"];
const ordinaryTables = [...new Set([...Object.keys(runtimeOrdinary), ...Object.keys(webhookOrdinary), ...directoryTables])];
const optionalTables = { MarketingCrmReferral: { select:["messageId"], insert:["messageId","adId","ctwaClid","headline","createdAt"] } };
const manifestTable = "CrmFinancialInstallManifest";
const qualified = name => 'public."' + name + '"';
const revision = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** Requires explicit release and environment accreditation and every operational switch off. */
export function verifyInstallContext(env, approved, stage = "schema") {
  if (!["schema", "logins", "combined"].includes(stage)) throw unavailable("stage");
  if (!approved || approved.sourceRevision !== sourceRevision || !revision.test(approved.commit) ||
      env.CRM_FINANCIAL_SCHEMA_INSTALL_COMMIT !== approved.commit || env.RAILWAY_GIT_COMMIT_SHA !== approved.commit ||
      normalizeCaFingerprint(env.CRM_FINANCIAL_EXPECTED_PG_CA_SHA256) !== conectamosRootFingerprint ||
      env.CRM_FINANCIAL_SCHEMA_INSTALL_ENABLED !== (stage === "logins" ? "false" : "true") ||
      env.CRM_FINANCIAL_SCHEMA_LOGIN_BOOTSTRAP_ENABLED !== (stage === "schema" ? "false" : "true") ||
      gates.some(gate => env[gate] !== "false")) throw unavailable("gate_or_release");
  if (stage !== "schema" && (approved.loginBootstrap !== true ||
      env.CRM_FINANCIAL_SCHEMA_LOGIN_BOOTSTRAP_COMMIT !== approved.commit)) throw unavailable("login_bootstrap_approval");
  for (const [field, key] of [
    ["projectId", "RAILWAY_PROJECT_ID"], ["environmentId", "RAILWAY_ENVIRONMENT_ID"], ["serviceId", "RAILWAY_SERVICE_ID"],
  ]) if (!uuid.test(approved[field]) || env[key] !== approved[field]) throw unavailable("deployment_scope");
  return approved.commit;
}

function privateTarget(value) {
  const target = privateDatabaseTarget(value);
  return { host: target.hostname, port: Number(target.port || "5432"), database: decodeURIComponent(target.pathname.slice(1)),
    user: decodeURIComponent(target.username), password: decodeURIComponent(target.password) };
}

/** Preview only. Never creates LOGIN roles, generates secrets or returns passwords. */
export function previewDedicatedLoginPlan(ownerUrl, proposed) {
  const owner = privateTarget(ownerUrl);
  const passwords = new Set([owner.password]);
  return roles.map(([group, login]) => {
    const target = privateTarget(proposed?.[login]);
    if (target.host !== owner.host || target.port !== owner.port || target.database !== owner.database ||
        target.user !== login || !/^[A-Za-z0-9_-]{43}$/.test(target.password) || passwords.has(target.password)) {
      throw unavailable("dedicated_login_scope");
    }
    passwords.add(target.password);
    return { group, login, host: target.host, database: target.database, required: "separate-authorization", created: false };
  });
}

function dedicatedLoginEnvironment(env, ownerUrl) {
  const proposed = Object.fromEntries(roles.map(([,login],index) => {
    const [urlKey,roleKey] = loginEnvironment[index];
    if (env[roleKey] !== login) throw unavailable("dedicated_login_scope");
    return [login,env[urlKey]];
  }));
  previewDedicatedLoginPlan(ownerUrl,proposed);
  return proposed;
}

async function tablesPresent(tx, names) {
  const result = await tx.query(`SELECT count(*)::int AS count FROM unnest($1::text[]) AS names(name)
    WHERE to_regclass(format('public.%I',name)) IS NOT NULL`, [names]);
  return result.rows[0].count;
}

/** Explicit table and column privilege comparison. A table-wide grant cannot impersonate a whitelist. */
async function verifyTableAccess(tx, group, table, expected, failure) {
  const result = await tx.query(`SELECT has_table_privilege($1,$2,'SELECT') AS readable,
    has_table_privilege($1,$2,'INSERT') AS insertable,has_table_privilege($1,$2,'UPDATE') AS updatable,
    has_table_privilege($1,$2,'DELETE') AS deletable,has_table_privilege($1,$2,'TRUNCATE,TRIGGER,REFERENCES') AS extra,
    has_any_column_privilege($1,$2,'REFERENCES') AS references_extra`, [group, qualified(table)]);
  const row = result.rows[0];
  if (row?.readable !== (expected.select === true) || row.insertable !== (expected.insert === true) ||
      row.updatable !== (expected.update === true) || row.deletable !== (expected.delete === true) || row.extra !== false ||
      row.references_extra !== false) throw unavailable(failure);
  for (const [kind, value] of [["SELECT",expected.select],["INSERT",expected.insert],["UPDATE",expected.update]]) {
    if (value === true) continue;
    const columns = await tx.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$3
      AND has_column_privilege($1,$2,column_name,$4) ORDER BY column_name`, [group, qualified(table), table, kind]);
    const actual = columns.rows.map(row => row.column_name).sort();
    if (JSON.stringify(actual) !== JSON.stringify([...(value ?? [])].sort())) throw unavailable(failure);
  }
}

async function verifyDefinerAccess(tx, signature, exclusiveGroup, searchPath = "pg_catalog,public") {
  const result = await tx.query(`SELECT p.prosecdef AS definer,
    EXISTS(SELECT 1 FROM unnest(p.proconfig) config WHERE replace(config,' ','')='search_path='||$3) AS fixed_path,
    p.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AS administrative_owner,
    NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
      WHERE acl.privilege_type='EXECUTE' AND acl.grantee<>p.proowner AND
      (acl.grantee<>(SELECT oid FROM pg_roles WHERE rolname=$2) OR acl.is_grantable)) AS exclusive_execute,
    has_function_privilege('crm_financial_webhook',p.oid,'EXECUTE') AS webhook,
    has_function_privilege('crm_financial_runtime',p.oid,'EXECUTE') AS runtime,
    has_function_privilege('crm_financial_authority_writer',p.oid,'EXECUTE') AS writer
    FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature,exclusiveGroup,searchPath]);
  const row = result.rows[0];
  if (row?.definer!==true || row.fixed_path!==true || row.administrative_owner!==true || row.exclusive_execute!==true ||
      row.webhook!==(exclusiveGroup==="crm_financial_webhook") ||
      row.runtime!==(exclusiveGroup==="crm_financial_runtime") || row.writer!==(exclusiveGroup==="crm_financial_authority_writer")) {
    throw unavailable(exclusiveGroup==="crm_financial_webhook"?"unsafe_assignment_function":"unsafe_admission_function");
  }
}

async function verifyInstalled(tx) {
  if (await tablesPresent(tx, financialTables) !== financialTables.length) throw unavailable("missing_ledger");
  for (const [group, login] of roles) {
    const status = await tx.query(`SELECT NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT has_schema_privilege(rolname,'public','CREATE')
      AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid) AS limited
      FROM pg_roles WHERE rolname=$1`, [group]);
    if (status.rows[0]?.limited !== true) throw unavailable("unsafe_group");
    const members = await tx.query(`SELECT r.rolname,m.admin_option FROM pg_auth_members m
      JOIN pg_roles r ON r.oid=m.member JOIN pg_roles g ON g.oid=m.roleid WHERE g.rolname=$1`, [group]);
    if (members.rows.some(member => member.rolname !== login || member.admin_option !== false)) throw unavailable("unsafe_group_member");
    for (const table of financialTables) {
      const allowedInsert = group === "crm_financial_authority_writer" ? table === "CrmFinancialAuthorityRevision" :
        group === "crm_financial_webhook" ? table === "CrmFinancialConsentDecision" :
        !["CrmFinancialAuthorityRevision", "CrmFinancialConsentDecision"].includes(table);
      const allowedRead = group !== "crm_financial_authority_writer" || allowedInsert;
      await verifyTableAccess(tx,group,table,{select:allowedRead || undefined,insert:allowedInsert || undefined},"unsafe_ledger_privilege");
    }
    const profile = group === "crm_financial_runtime" ? runtimeOrdinary : group === "crm_financial_webhook" ? webhookOrdinary : {};
    for (const table of ordinaryTables) await verifyTableAccess(tx,group,table,profile[table] ?? {},"unsafe_ordinary_privilege");
    for (const table of Object.keys(optionalTables)) {
      if (await tablesPresent(tx,[table]) === 1) {
        await verifyTableAccess(tx,group,table,group === "crm_financial_webhook" ? optionalTables[table] : {},"unsafe_ordinary_privilege");
      }
    }
    const extras = await tx.query(`SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND NOT (c.relname=ANY($2::text[]))
      AND (has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))`, [group,[...financialTables,...ordinaryTables,...Object.keys(optionalTables)]]);
    if (extras.rows[0]?.count !== 0) throw unavailable("unsafe_additional_tables");
    const sequences = await tx.query(`SELECT c.relname,has_sequence_privilege($1,c.oid,'USAGE') AS usable,
      has_sequence_privilege($1,c.oid,'SELECT') AS readable,has_sequence_privilege($1,c.oid,'UPDATE') AS writable
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S'`, [group]);
    const expectedSequences = group === "crm_financial_authority_writer" ? [] : ["CrmMessage_readSequence_seq","CrmAudit_id_seq"];
    for (const sequence of sequences.rows) {
      const expected = expectedSequences.includes(sequence.relname);
      if (sequence.usable !== expected || sequence.readable !== expected || sequence.writable !== false) throw unavailable("unsafe_sequence_privilege");
    }
  }
  const immutable = await tx.query(`SELECT count(*)::int AS count FROM pg_trigger
    WHERE NOT tgisinternal AND tgenabled IN ('O','A') AND tgrelid=ANY(
      ARRAY(SELECT to_regclass(format('public.%I',name)) FROM unnest($1::text[]) AS names(name)))
      AND tgname IN ('financial_consent_challenge_immutable','financial_consent_dispatch_immutable',
        'financial_consent_decision_immutable','financial_consent_link_delivery_immutable','financial_continuation_immutable',
        'financial_transport_immutable','financial_authority_immutable','financial_authority_append')`, [financialTables]);
  if (immutable.rows[0]?.count !== 8) throw unavailable("missing_ledger_trigger");
  const reuse = await tx.query(`SELECT public.crm_financial_reuse_ready() AS ready,
    has_function_privilege('crm_financial_runtime','public.crm_financial_reuse_ready()','EXECUTE') AS runtime,
    has_function_privilege('crm_financial_webhook','public.crm_financial_reuse_ready()','EXECUTE') AS webhook,
    has_function_privilege('crm_financial_authority_writer','public.crm_financial_reuse_ready()','EXECUTE') AS writer,
    NOT EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
      WHERE p.oid='public.crm_financial_reuse_ready()'::regprocedure AND acl.privilege_type='EXECUTE' AND acl.grantee<>p.proowner
      AND (acl.grantee NOT IN (SELECT oid FROM pg_roles WHERE rolname=ANY($1::text[])) OR acl.is_grantable)) AS exact_acl`,[roles.map(([group])=>group)]);
  if (reuse.rows[0]?.ready !== true || reuse.rows[0].runtime !== true || reuse.rows[0].webhook !== true ||
      reuse.rows[0].writer !== true || reuse.rows[0].exact_acl !== true) throw unavailable("reuse_guard_missing");
  for(const signature of ["public.crm_financial_webhook_assignment_target(integer)","public.crm_financial_webhook_assignment_advisors(timestamptz,timestamptz,boolean)"]) {
    await verifyDefinerAccess(tx,signature,"crm_financial_webhook");
  }
  await verifyDefinerAccess(tx,"public.crm_financial_authority_admission_source(uuid,text,text,timestamptz)","crm_financial_authority_writer","pg_catalog,pg_temp");
}

async function readExactSql(sqlDir) {
  const files = [];
  for (const [file, expected] of migrations) {
    const sql = (await readFile(join(sqlDir, file), "utf8")).replaceAll("\r\n", "\n");
    if (sha(sql) !== expected) throw unavailable("sql_source_mismatch");
    files.push(sql);
  }
  return files;
}

async function verifyExistingManifest(tx, commit) {
  if (await tablesPresent(tx, [manifestTable]) !== 1) throw unavailable("manifest_missing");
  const record = await tx.query(`SELECT manifest,source_revision,release_commit FROM ${qualified(manifestTable)} WHERE id=1`);
  if (record.rows[0]?.manifest !== manifest || record.rows[0].source_revision !== sourceRevision ||
      record.rows[0].release_commit !== commit) throw unavailable("manifest_mismatch");
  await verifyInstalled(tx);
}

/** All statements execute in the caller's single transaction. No login roles or memberships are created. */
export async function installConectamosFinancialSchema(tx, { sqlDir, commit }) {
  if (!revision.test(commit)) throw unavailable("release_commit");
  const files = await readExactSql(sqlDir);
  if (await tablesPresent(tx, ordinaryTables) !== ordinaryTables.length) throw unavailable("crm_prerequisite");
  const existing = await tablesPresent(tx, financialTables);
  const hasManifest = await tablesPresent(tx, [manifestTable]);
  if (hasManifest) {
    if (existing !== financialTables.length) throw unavailable("manifest_mismatch");
    await verifyExistingManifest(tx, commit);
    return { installed: false, verified: true, manifest, gate: "disabled" };
  }
  const existingGroups = await tx.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname=ANY($1::text[])", [roles.flat()]);
  if (existing !== 0 || existingGroups.rows[0]?.count !== 0) throw unavailable("partial_installation");
  for (const sql of files) await tx.exec(sql);
  await tx.exec(`CREATE TABLE ${qualified(manifestTable)} (
    id integer PRIMARY KEY CHECK(id=1), manifest text NOT NULL, source_revision text NOT NULL, release_commit text NOT NULL,
    installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
  ); REVOKE ALL ON ${qualified(manifestTable)} FROM PUBLIC`);
  await tx.query(`INSERT INTO ${qualified(manifestTable)}(id,manifest,source_revision,release_commit) VALUES(1,$1,$2,$3)`,
    [manifest, sourceRevision, commit]);
  await verifyInstalled(tx);
  return { installed: true, verified: true, manifest, gate: "disabled" };
}

function scramVerifier(password, salt = randomBytes(16)) {
  const salted = pbkdf2Sync(password, salt, 4096, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest("base64");
  const serverKey = createHmac("sha256", salted).update("Server Key").digest("base64");
  salted.fill(0);
  clientKey.fill(0);
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${storedKey}:${serverKey}`;
}

/** Separated authorized stage, using the same gate-off deployment and verified fresh schema.
 * The caller owns the transaction. Existing credentials require independent reconciliation. */
export async function installConectamosDedicatedLogins(tx, { env, approved, ownerUrl, sqlDir, combined = false }) {
  const commit = verifyInstallContext(env, approved, combined ? "combined" : "logins");
  const proposed = dedicatedLoginEnvironment(env,ownerUrl);
  await readExactSql(sqlDir);
  await verifyExistingManifest(tx, commit);
  const existing = await tx.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname=ANY($1::text[])", [roles.map(([,login]) => login)]);
  const existingCount = existing.rows[0]?.count;
  if (existingCount !== 0 && existingCount !== roles.length) throw unavailable("login_reconciliation_required");
  for (const [group, login] of roles) {
    if(existingCount === 0) {
      const verifier = scramVerifier(privateTarget(proposed[login]).password);
      // PostgreSQL accepts SCRAM verifiers, so no plaintext password enters the statement.
      await tx.exec(`CREATE ROLE ${login} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`);
      await tx.exec(`GRANT ${group} TO ${login}`);
    }
    const check = await tx.query(`SELECT r.rolcanlogin AND NOT (r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND pg_has_role(r.rolname,$2,'MEMBER') AND (SELECT count(*) FROM pg_auth_members WHERE member=r.oid)=1
      AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid AND admin_option) AS valid
      FROM pg_roles r WHERE r.rolname=$1`, [login, group]);
    if (check.rows[0]?.valid !== true) throw unavailable("login_permissions");
  }
  await verifyInstalled(tx);
  return { created: existingCount === 0 ? roles.length : 0, roleMembershipVerified: true, gate: "disabled" };
}

/** No data query: authenticate each supplied credential and prove SET ROLE on the matching group. */
export async function verifyDedicatedLoginConnections(env, ownerUrl, material, createClient) {
  const proposed = dedicatedLoginEnvironment(env,ownerUrl);
  for(const [group,login] of roles) {
    const {client} = await openMaterialVerifiedDatabaseTls(proposed[login],createClient,material);
    try {
      await client.query("BEGIN READ ONLY");
      await client.query(`SET LOCAL ROLE ${group}`);
      const [identity] = (await client.query("SELECT session_user AS login,current_user AS role")).rows;
      if(identity?.login!==login || identity.role!==group)throw unavailable("login_effective_role");
      await client.query("COMMIT");
    } catch {
      await client.query("ROLLBACK").catch(()=>undefined);
      throw unavailable("login_effective_role");
    } finally {
      await client.end();
    }
  }
  return { loginConnectionsVerified: roles.length };
}

/** Callable gate-off candidate. No command line, environment auto-read, secrets or client traffic. */
export async function installConectamosGateOff({ env, approved, ownerUrl, sqlDir, createClient }) {
  const combined = env.CRM_FINANCIAL_SCHEMA_LOGIN_BOOTSTRAP_ENABLED === "true";
  const commit = verifyInstallContext(env, approved, combined ? "combined" : "schema");
  if(combined)dedicatedLoginEnvironment(env,ownerUrl);
  const { client, ...material } =
    await openBootstrapConectamosDatabase(ownerUrl, createClient, conectamosRootFingerprint);
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos-mfin-schema-install',0))");
    const tx = { query: (sql, params) => client.query(sql, params), exec: sql => client.query(sql) };
    const result = await installConectamosFinancialSchema(tx, { sqlDir, commit });
    const logins = combined ? await installConectamosDedicatedLogins(tx,{env,approved,ownerUrl,sqlDir,combined:true}) : null;
    await client.query("COMMIT");
    committed = true;
    const loginProof = combined ? await verifyDedicatedLoginConnections(env,ownerUrl,material,createClient) : null;
    const { caPem, caFingerprint, leafFingerprint, hostnameVerified, encrypted } = material;
    return { ...result, logins, loginProof, caPem, caFingerprint, leafFingerprint, hostnameVerified, encrypted };
  } catch {
    if(!committed)await client.query("ROLLBACK").catch(() => undefined);
    throw unavailable(committed ? "login_reconciliation_required" : "transaction_failed");
  } finally {
    await client.end();
  }
}

/** Dedicated login creation is deliberately a different, opt-in gate-off stage. */
export async function bootstrapConectamosDedicatedLoginsGateOff({ env, approved, ownerUrl, sqlDir, createClient }) {
  verifyInstallContext(env, approved, "logins");
  dedicatedLoginEnvironment(env,ownerUrl);
  const { client, ...material } =
    await openBootstrapConectamosDatabase(ownerUrl, createClient, conectamosRootFingerprint);
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos-mfin-schema-install',0))");
    const tx = { query: (sql, params) => client.query(sql, params), exec: sql => client.query(sql) };
    const result = await installConectamosDedicatedLogins(tx, { env, approved, ownerUrl, sqlDir });
    await client.query("COMMIT");
    committed = true;
    const loginProof = await verifyDedicatedLoginConnections(env,ownerUrl,material,createClient);
    const { caPem, caFingerprint, leafFingerprint, hostnameVerified, encrypted } = material;
    return { ...result, ...loginProof, caPem, caFingerprint, leafFingerprint, hostnameVerified, encrypted };
  } catch {
    if(!committed)await client.query("ROLLBACK").catch(() => undefined);
    throw unavailable(committed ? "login_reconciliation_required":"login_transaction_failed");
  } finally {
    await client.end();
  }
}
