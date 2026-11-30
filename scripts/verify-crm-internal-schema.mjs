import { pathToFileURL } from "node:url";
import pg from "pg";

const columns = {
  id: "uuid", sequence: "bigint", senderId: "integer", recipientId: "integer", requestId: "uuid", text: "text",
  createdAt: "timestamp with time zone", readAt: "timestamp with time zone", attachment: "jsonb", attachmentBytes: "bytea",
};
const nullableColumns = new Set(["readAt", "attachment", "attachmentBytes"]);
const indexes = ["CrmInternalMessage_pkey", "CrmInternalMessage_sequence_key", "CrmInternalMessage_senderId_requestId_key",
  "CrmInternalMessage_senderId_recipientId_sequence_idx", "CrmInternalMessage_recipientId_readAt_senderId_sequence_idx"];
const constraints = ["CrmInternalMessage_distinct_participants", "CrmInternalMessage_content", "CrmInternalMessage_read_order",
  "CrmInternalMessage_senderId_fkey", "CrmInternalMessage_recipientId_fkey"];

export async function verifyCrmInternalSchema(client) {
  const { rows } = await client.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns
    WHERE table_schema='public' AND table_name='CrmInternalMessage'`);
  for (const [name, type] of Object.entries(columns)) {
    if (!rows.some(column => column.column_name === name && column.data_type === type
      && (column.is_nullable === "YES") === nullableColumns.has(name))) {
      throw new Error(`Columna de mensajes internos ausente o incompatible: ${name}`);
    }
  }

  const { rows: relationRows } = await client.query(`SELECT indexname AS name FROM pg_indexes
    WHERE schemaname='public' AND tablename='CrmInternalMessage'
    UNION ALL SELECT conname FROM pg_constraint WHERE conrelid='public."CrmInternalMessage"'::regclass AND convalidated`);
  const relationNames = new Set(relationRows.map(row => row.name));
  if ([...indexes, ...constraints].some(name => !relationNames.has(name))) throw new Error("Índices o restricciones de mensajes internos incompletos.");
  const { rows: [state] } = await client.query(`SELECT pg_get_serial_sequence('public."CrmInternalMessage"','sequence') IS NOT NULL AS ready`);
  if (!state?.ready) throw new Error("Falta la secuencia del historial de mensajes internos.");
  const { rows: [mobile] } = await client.query(`SELECT count(*)::int AS columns FROM information_schema.columns
    WHERE table_schema='public' AND table_name='crm_internal_mobile_sessions'
      AND column_name IN ('profileId','userId','sessionKey','credentialTag','issuedAt','lastSeenAt','expiresAt')`);
  if (mobile?.columns !== 7) throw new Error("Falta el almacenamiento de sesiones móviles de Mensajes internos.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error("Falta la configuración de base de datos de CONECTAMOS.");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
  try {
    await client.connect();
    await verifyCrmInternalSchema(client);
    console.log("CRM CONECTAMOS: almacenamiento de mensajes internos verificado.");
  } catch {
    console.error("No se pudo verificar el almacenamiento de mensajes internos del CRM.");
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}
