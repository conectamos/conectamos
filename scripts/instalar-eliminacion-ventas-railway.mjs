import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const entorno = "89a6df5d-934e-4a08-849f-604387c7927d";
const aplicacion = "2b347e3f-00ee-4ffe-b572-73ffa6c426ba";
const marca = "ventas.eliminacion.v1";

export function esDestinoEliminacion(env) {
  return env.RAILWAY_ENVIRONMENT_ID === entorno && env.RAILWAY_SERVICE_ID === aplicacion;
}

async function corte(db) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*) FROM "Venta") AS ventas,
    (SELECT sum(utilidad) FROM "Venta") AS utilidad,
    (SELECT sum("cajaOficina") FROM "Venta") AS caja,
    (SELECT count(*) FROM "RegistroVendedorVenta") AS registros,
    (SELECT count("siigoInvoiceId") FROM "RegistroVendedorVenta") AS documentos,
    (SELECT count(*) FROM "VentaFiscal") AS fiscales,
    (SELECT sum(total) FROM "VentaFiscal") AS total_fiscal,
    (SELECT count(*) FROM "ReversionFiscal") AS reversiones,
    (SELECT sum(costo::numeric) FROM "InventarioSede") AS costo_sedes,
    (SELECT sum(costo::numeric) FROM "InventarioPrincipal") AS costo_principal,
    (SELECT count(*) FROM "ArqueoDiario") AS arqueos,
    (SELECT sum(amount) FROM "CierreCredito") AS cierre,
    (SELECT count(*) FROM "CierreEvento") AS eventos`);
  return JSON.stringify(rows[0]);
}

async function validarInstalacion(db) {
  const { rows: [control] } = await db.query(`SELECT
    (SELECT count(*)::int FROM "Venta" v WHERE NOT EXISTS (
      SELECT 1 FROM "IdentidadVenta" i WHERE i.id=v.id AND i."idVenta"=v."idVenta")) AS faltantes,
    (SELECT count(*)::int FROM pg_constraint
      WHERE conrelid='"VentaFiscal"'::regclass AND confrelid='"IdentidadVenta"'::regclass
        AND contype='f' AND convalidated) AS relacion,
    (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O'
      AND tgname IN ('identidad_venta_inmutable','venta_eliminada_inmutable',
        'identidad_nueva_venta','proteger_retiro_venta','validar_archivo_venta')) AS protecciones`);
  if (control.faltantes !== 0 || control.relacion !== 1 || control.protecciones !== 5)
    throw new Error("El archivo y sus relaciones no superaron la verificación.");
}

export async function instalarEliminacionVentas(db, revision) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '45s'");
    await db.query("SET LOCAL search_path = public, pg_catalog");
    // Tomar el bloqueo antes de la primera lectura evita que una inserción
    // concurrente quede entre la copia de identidades y la instalación del trigger.
    await db.query('LOCK TABLE "Venta" IN SHARE ROW EXCLUSIVE MODE');
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos:eliminacion-ventas:v1',0))");
    const antes = await corte(db);
    const { rows: [previo] } = await db.query(
      'SELECT valor FROM "ConfiguracionSistema" WHERE clave=$1 FOR UPDATE', [marca]);
    if (previo) {
      if (previo.valor?.version !== 1) throw new Error("La marca de eliminación requiere revisión.");
      await validarInstalacion(db);
      await db.query("COMMIT");
      return { estado: "ya_instalado" };
    }
    const { rows: [archivo] } = await db.query(`SELECT to_regclass('public."VentaEliminada"') AS tabla`);
    const eliminadasAntes = archivo.tabla
      ? (await db.query('SELECT count(*)::int AS cantidad FROM "VentaEliminada"')).rows[0].cantidad : 0;
    await db.query(readFileSync(new URL("apply-venta-eliminacion.sql", import.meta.url), "utf8"));
    await validarInstalacion(db);
    const { rows: [eliminadas] } = await db.query('SELECT count(*)::int AS cantidad FROM "VentaEliminada"');
    if (eliminadas.cantidad !== eliminadasAntes || antes !== await corte(db))
      throw new Error("La instalación alteró registros o saldos de control.");
    await db.query(`INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedAt","updatedBy")
      VALUES ($1,$2::jsonb,CURRENT_TIMESTAMP,$3)`,
    [marca, JSON.stringify({ version: 1, revision }), "Despliegue CONECTAMOS " + revision]);
    await db.query("COMMIT");
    return { estado: "instalado", ventasEliminadas: 0, historicos: "sin diferencias" };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function ejecutar(env) {
  if (!esDestinoEliminacion(env)) {
    if (env.RAILWAY_SERVICE_NAME === "conectamos" && env.RAILWAY_ENVIRONMENT_NAME === "production")
      throw new Error("El servicio o ambiente no coincide con el autorizado.");
    return;
  }
  if (!env.DATABASE_URL || !env.RAILWAY_DEPLOYMENT_ID)
    throw new Error("Faltan datos del despliegue de eliminación.");
  const db = new Client({ connectionString: env.DATABASE_URL,
    application_name: "conectamos-eliminacion-ventas", connectionTimeoutMillis: 10000 });
  try {
    await db.connect();
    console.log("CONECTAMOS_ELIMINACION", JSON.stringify(await instalarEliminacionVentas(
      db, env.RAILWAY_GIT_COMMIT_SHA || env.RAILWAY_DEPLOYMENT_ID)));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  ejecutar(process.env).catch(error => {
    console.error("CONECTAMOS_ELIMINACION no completado", error.code || error.message);
    process.exitCode = 1;
  });
