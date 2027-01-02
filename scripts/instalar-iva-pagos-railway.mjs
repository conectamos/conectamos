import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const entorno = "89a6df5d-934e-4a08-849f-604387c7927d";
const aplicacion = "2b347e3f-00ee-4ffe-b572-73ffa6c426ba";
const marca = "iva.pagos.cartera.v1";

export function esDestinoPagosIva(env) {
  return env.RAILWAY_ENVIRONMENT_ID === entorno && env.RAILWAY_SERVICE_ID === aplicacion;
}

async function corte(db) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*) FROM "Venta") AS ventas,
    (SELECT sum(utilidad) FROM "Venta") AS utilidad,
    (SELECT sum("cajaOficina") FROM "Venta") AS caja_ventas,
    (SELECT count(*) FROM "VentaFiscal") AS ventas_fiscales,
    (SELECT sum(iva) FROM "VentaFiscal") AS iva_generado,
    (SELECT count(*) FROM "ReversionFiscal") AS reversiones,
    (SELECT count(*) FROM "IvaCompra") AS compras,
    (SELECT sum("ivaDescontable") FROM "IvaCompra") AS iva_descontable,
    (SELECT count(*) FROM "IvaFacturado") AS documentos,
    (SELECT sum(iva) FROM "IvaFacturado") AS iva_documentos,
    (SELECT count(*) FROM "GastoCartera") AS gastos,
    (SELECT sum(valor::numeric) FROM "GastoCartera") AS cartera,
    (SELECT count(*) FROM "CajaMovimiento") AS movimientos_caja,
    (SELECT sum(valor::numeric) FROM "CajaMovimiento") AS caja_movimientos,
    (SELECT sum(costo::numeric) FROM "InventarioSede") AS costo_sedes,
    (SELECT sum(costo::numeric) FROM "InventarioPrincipal") AS costo_principal,
    (SELECT count(*) FROM "ArqueoDiario") AS arqueos,
    (SELECT count(*) FROM "CierreCredito") AS cierres,
    (SELECT count(*) FROM "CierreEvento") AS eventos`);
  return JSON.stringify(rows[0]);
}

async function validarInstalacion(db) {
  const { rows: [control] } = await db.query(`SELECT
    (SELECT count(*)::int FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname IN ('IvaPago','IvaPagoCartera') AND relkind='r') AS tablas,
    (SELECT count(*)::int FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname='IvaSaldoAcumulado' AND relkind='v') AS vista,
    (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O'
      AND (tgrelid,tgname) IN (
        ('"IvaPago"'::regclass,'IvaPago_inmutable'),
        ('"IvaPagoCartera"'::regclass,'IvaPagoCartera_inmutable'),
        ('"GastoCartera"'::regclass,'GastoCartera_proteger_pago_iva'),
        ('"IvaPago"'::regclass,'IvaPago_comprobar_total'),
        ('"IvaPagoCartera"'::regclass,'IvaPagoCartera_comprobar_total'))) AS protecciones,
    (SELECT count(*)::int FROM pg_constraint WHERE contype='f' AND convalidated
      AND conrelid IN ('"IvaPago"'::regclass,'"IvaPagoCartera"'::regclass)
      AND confrelid IN ('"IvaPago"'::regclass,'"GastoCartera"'::regclass,'"Sede"'::regclass)) AS relaciones,
    (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O'
      AND tgname IN ('IvaPago_comprobar_total','IvaPagoCartera_comprobar_total')
      AND tgdeferrable AND tginitdeferred) AS diferidas`);
  if (control.tablas !== 2 || control.vista !== 1 || control.protecciones !== 5 ||
    control.relaciones !== 4 || control.diferidas !== 2) {
    throw new Error("La infraestructura del abono de IVA no superó sus controles.");
  }
  await db.query('SELECT "sedeId", saldo FROM "IvaSaldoAcumulado" LIMIT 1');
}

export async function instalarPagosIva(db, revision) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '45s'");
    await db.query("SET LOCAL search_path = public, pg_catalog");
    await db.query('LOCK TABLE "GastoCartera" IN SHARE ROW EXCLUSIVE MODE');
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos:iva-pagos-cartera:v1',0))");
    const antes = await corte(db);
    const { rows: [previo] } = await db.query(
      'SELECT valor FROM "ConfiguracionSistema" WHERE clave=$1 FOR UPDATE', [marca]);
    if (previo) {
      if (previo.valor?.version !== 1) throw new Error("La marca de pagos de IVA requiere revisión.");
      await validarInstalacion(db);
      await db.query("COMMIT");
      return { estado: "ya_instalado" };
    }
    const { rows: [estado] } = await db.query(`SELECT
      (SELECT count(*)::int FROM pg_class WHERE relnamespace='public'::regnamespace
       AND relname IN ('IvaPago','IvaPagoCartera','IvaSaldoAcumulado')) AS objetos`);
    if (estado.objetos !== 0) throw new Error("El esquema de pagos de IVA ya existe sin marca. Requiere conciliación.");
    await db.query(readFileSync(new URL("apply-iva-pagos.sql", import.meta.url), "utf8"));
    await validarInstalacion(db);
    const { rows: [pagos] } = await db.query(`SELECT
      (SELECT count(*)::int FROM "IvaPago") AS pagos,
      (SELECT count(*)::int FROM "IvaPagoCartera") AS abonos`);
    if (pagos.pagos !== 0 || pagos.abonos !== 0 || antes !== await corte(db))
      throw new Error("La instalación modificó registros o saldos históricos.");
    await db.query(`INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedAt","updatedBy")
      VALUES ($1,$2::jsonb,CURRENT_TIMESTAMP,$3)`,
      [marca, JSON.stringify({ version: 1, revision }), "Despliegue CONECTAMOS " + revision]);
    await db.query("COMMIT");
    return { estado: "instalado", pagosRegistrados: 0, gastosCreados: 0, historicos: "sin diferencias" };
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
  if (!env.DATABASE_URL || !env.RAILWAY_DEPLOYMENT_ID)
    throw new Error("Faltan los datos del despliegue de pagos de IVA.");
  const db = new Client({ connectionString: env.DATABASE_URL,
    application_name: "conectamos-iva-pagos", connectionTimeoutMillis: 10000 });
  try {
    await db.connect();
    console.log("CONECTAMOS_IVA_PAGOS", JSON.stringify(await instalarPagosIva(
      db, env.RAILWAY_GIT_COMMIT_SHA || env.RAILWAY_DEPLOYMENT_ID)));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  ejecutar(process.env).catch(error => {
    console.error("CONECTAMOS_IVA_PAGOS no completado", error.code || error.message);
    process.exitCode = 1;
  });

