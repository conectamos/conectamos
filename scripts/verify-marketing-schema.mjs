import pg from "pg";

const tables = [
  "MarketingAccess", "MarketingSettings", "MarketingSnapshot", "MarketingSync", "MarketingMedia",
  "MarketingDraft", "MarketingRequest", "MarketingAudit", "MarketingSimulation", "MarketingAnalysis", "MarketingCrmReferral",
];
if (!process.env.DATABASE_URL) throw new Error("Falta la configuración de base de datos de CONECTAMOS.");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
try {
  await client.connect();
  const { rows: [schema] } = await client.query(`SELECT bool_and(to_regclass('public.' || quote_ident(name)) IS NOT NULL) AS ready,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='conectamos_marketing_audit_immutable' AND NOT tgisinternal) AS audit
    FROM unnest($1::text[]) AS name`, [tables]);
  if (!schema?.ready || !schema.audit) throw new Error("Esquema de Marketing incompleto.");
  console.log("MARKETING IA CONECTAMOS: 11 tablas y auditoría verificadas.");
} catch {
  console.error("No se pudo verificar el esquema de MARKETING IA.");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
