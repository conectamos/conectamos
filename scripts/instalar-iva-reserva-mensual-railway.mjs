import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { esDestinoPagosIva } from "./instalar-iva-pagos-railway.mjs";
import { corteReservaIva, validarVistaReservaIva } from "./instalar-iva-reserva-operativa-railway.mjs";

const marca = "iva.reserva.mensual.v1";

async function saldoActual(db) {
  const { rows } = await db.query(`
    SELECT "sedeId", round(saldo,2)::text AS saldo
    FROM "IvaSaldoAcumulado" ORDER BY "sedeId" NULLS FIRST
  `);
  return JSON.stringify(rows);
}

async function validar(db) {
  await validarVistaReservaIva(db, true);
  await db.query('SELECT "ventaId","sedeId",fecha,"ivaFiscal","ivaOperativo",excluida FROM "IvaVentaReservaOperativa" LIMIT 1');
  await db.query('SELECT "sedeId",fecha,valor,tipo FROM "IvaMovimientosReservaOperativa" LIMIT 1');
}

export async function instalarReservaMensualIva(db, revision) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '45s'");
    await db.query("SET LOCAL search_path = public, pg_catalog");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos:iva:pago-cartera',0))");
    const { rows: [previo] } = await db.query(
      'SELECT valor FROM "ConfiguracionSistema" WHERE clave=$1 FOR UPDATE', [marca]);
    if (previo) {
      if (previo.valor?.version !== 1) throw new Error("La marca de reserva mensual requiere revisión.");
      await validar(db);
      await db.query("COMMIT");
      return { estado: "ya_instalado" };
    }

    const antes = await corteReservaIva(db);
    const saldoAntes = await saldoActual(db);
    await db.query(readFileSync(new URL("apply-iva-reserva-mensual.sql", import.meta.url), "utf8"));
    await validar(db);
    if (antes !== await corteReservaIva(db))
      throw new Error("Se alteraron ventas, datos fiscales, caja o cartera.");
    if (saldoAntes !== await saldoActual(db))
      throw new Error("El nuevo criterio compartido cambió el saldo financiero preexistente.");
    await db.query(`INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedAt","updatedBy")
      VALUES ($1,$2::jsonb,CURRENT_TIMESTAMP,$3)`,
      [marca, JSON.stringify({ version: 1, revision }), "Despliegue CONECTAMOS " + revision]);
    await db.query("COMMIT");
    return { estado: "instalado", historicos: "sin diferencias", saldoFinanciero: "sin diferencias" };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function ejecutar(env) {
  if (!esDestinoPagosIva(env)) {
    if (env.RAILWAY_SERVICE_NAME === "conectamos" && env.RAILWAY_ENVIRONMENT_NAME === "production")
      throw new Error("El servicio o ambiente no coincide con el autorizado.");
    return;
  }
  if (!env.DATABASE_URL || !env.RAILWAY_DEPLOYMENT_ID) throw new Error("Faltan los datos del despliegue.");
  const db = new Client({ connectionString: env.DATABASE_URL,
    application_name: "conectamos-reserva-iva-mensual", connectionTimeoutMillis: 10000 });
  try {
    await db.connect();
    console.log("CONECTAMOS_IVA_RESERVA_MENSUAL", JSON.stringify(await instalarReservaMensualIva(
      db, env.RAILWAY_GIT_COMMIT_SHA || env.RAILWAY_DEPLOYMENT_ID)));
  } finally { await db.end(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  ejecutar(process.env).catch(error => {
    console.error("CONECTAMOS_IVA_RESERVA_MENSUAL no completado", error.code || error.message);
    process.exitCode = 1;
  });

