import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("Falta la configuración de base de datos de CONECTAMOS.");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
try {
  await client.connect();
  const { rows: [schema] } = await client.query(`SELECT
    to_regclass('public."CrmPhotoCapture"') IS NOT NULL AS captures,
    to_regclass('public."CrmCapturedPhoto"') IS NOT NULL AS photos,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmPhotoCapture'
      AND column_name='tokenHash' AND data_type='text' AND is_nullable='NO') AS token,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmCapturedPhoto'
      AND column_name='bytes' AND data_type='bytea' AND is_nullable='NO') AS binary`);
  if (!schema?.captures || !schema.photos || !schema.token || !schema.binary) throw new Error("Esquema de captura incompleto.");
  console.log("CRM CONECTAMOS: dos tablas de captura de fotos verificadas.");
} catch {
  console.error("No se pudo verificar el almacenamiento de las fotos capturadas del CRM.");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
