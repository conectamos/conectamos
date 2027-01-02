import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { esDestinoPagosIva } from "./instalar-iva-pagos-railway.mjs";

const marca = "iva.reserva.operativa.v1";

export async function corteReservaIva(db) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*) FROM "Venta") AS ventas,
    (SELECT sum(utilidad) FROM "Venta") AS utilidad,
    (SELECT count(*) FROM "VentaFiscal") AS ventas_fiscales,
    (SELECT sum(iva) FROM "VentaFiscal") AS iva_generado,
    (SELECT count(*) FROM "ReversionFiscal") AS reversiones,
    (SELECT count(*) FROM "IvaCompra") AS compras,
    (SELECT sum("ivaDescontable") FROM "IvaCompra") AS descontable,
    (SELECT count(*) FROM "IvaFacturado") AS documentos,
    (SELECT count(*) FROM "IvaPago") AS pagos,
    (SELECT sum(importe) FROM "IvaPago") AS importe_pagos,
    (SELECT count(*) FROM "IvaPagoCartera") AS abonos,
    (SELECT sum(valor) FROM "IvaPagoCartera") AS importe_abonos,
    (SELECT count(*) FROM "GastoCartera") AS gastos,
    (SELECT sum(valor::numeric) FROM "GastoCartera") AS cartera,
    (SELECT count(*) FROM "CajaMovimiento") AS movimientos,
    (SELECT sum(valor::numeric) FROM "CajaMovimiento") AS caja`);
  return JSON.stringify(rows[0]);
}

export async function validarVistaReservaIva(db, exigirMensual = false) {
  const { rows: [vista] } = await db.query(`SELECT
    pg_get_viewdef('"IvaSaldoAcumulado"'::regclass, true) AS definicion,
    pg_get_viewdef(to_regclass('public."IvaVentaReservaOperativa"'), true) AS ventas,
    pg_get_viewdef(to_regclass('public."IvaMovimientosReservaOperativa"'), true) AS movimientos`);
  const esMensual = vista?.definicion?.includes("IvaMovimientosReservaOperativa") &&
    vista?.ventas && vista?.movimientos && ["contado", "esIphone"].every(campo => vista.ventas.includes(campo)) &&
    ["IvaVentaReservaOperativa", "IvaPagoCartera", "IvaCompra", "ReversionFiscal"].every(campo => vista.movimientos.includes(campo));
  const esOriginal = vista?.definicion && ["contado", "esIphone", "IvaPagoCartera", "IvaCompra", "ReversionFiscal"]
    .every(campo => vista.definicion.includes(campo));
  if (!(esMensual || (!exigirMensual && esOriginal))) {
    throw new Error("La vista de reserva operativa de IVA requiere revisión.");
  }
  await db.query('SELECT "sedeId", saldo FROM "IvaSaldoAcumulado" LIMIT 1');
}

export async function instalarReservaOperativaIva(db, revision) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '45s'");
    await db.query("SET LOCAL search_path = public, pg_catalog");
    // El endpoint de abonos toma el mismo bloqueo. Se cambia la fórmula sin
    // permitir que una solicitud de abono use simultáneamente ambos criterios.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos:iva:pago-cartera',0))");
    const { rows: [previo] } = await db.query(
      'SELECT valor FROM "ConfiguracionSistema" WHERE clave=$1 FOR UPDATE', [marca]);
    if (previo) {
      if (previo.valor?.version !== 1) throw new Error("La marca de la reserva de IVA requiere revisión.");
      await validarVistaReservaIva(db);
      await db.query("COMMIT");
      return { estado: "ya_instalado" };
    }
    const antes = await corteReservaIva(db);
    await db.query(readFileSync(new URL("apply-iva-reserva-operativa.sql", import.meta.url), "utf8"));
    await validarVistaReservaIva(db);
    if (antes !== await corteReservaIva(db)) throw new Error("Se alteraron registros de IVA, ventas, caja o cartera.");
    await db.query(`INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedAt","updatedBy")
      VALUES ($1,$2::jsonb,CURRENT_TIMESTAMP,$3)`,
      [marca, JSON.stringify({ version: 1, revision }), "Despliegue CONECTAMOS " + revision]);
    await db.query("COMMIT");
    return { estado: "instalado", historicos: "sin diferencias", criterio: "excluye contado e iPhone" };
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
    application_name: "conectamos-reserva-iva", connectionTimeoutMillis: 10000 });
  try {
    await db.connect();
    console.log("CONECTAMOS_IVA_RESERVA", JSON.stringify(await instalarReservaOperativaIva(
      db, env.RAILWAY_GIT_COMMIT_SHA || env.RAILWAY_DEPLOYMENT_ID)));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  ejecutar(process.env).catch(error => {
    console.error("CONECTAMOS_IVA_RESERVA no completado", error.code || error.message);
    process.exitCode = 1;
  });

