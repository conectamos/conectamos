// La prepublicación de CONECTAMOS llama este paso después de los esquemas existentes.
// No se conecta a ningún servicio externo de facturación ni crea documentos.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const entorno = "89a6df5d-934e-4a08-849f-604387c7927d";
const aplicacion = "2b347e3f-00ee-4ffe-b572-73ffa6c426ba";
const migraciones = ["apply-iva.sql", "apply-iva-compras.sql", "apply-iva-siigo.sql"];
const tablas = ["ReglaIva", "VentaFiscal", "ReversionFiscal", "IvaCompra",
  "SiigoEventoFiscal", "SiigoLoteFiscal", "IvaFacturado"];

export function esDestino(env) {
  return env.RAILWAY_ENVIRONMENT_ID === entorno && env.RAILWAY_SERVICE_ID === aplicacion;
}

function leerMigracion(nombre) {
  const sql = readFileSync(new URL(nombre, import.meta.url), "utf8");
  const inicio = /^BEGIN;\s*$/m.exec(sql);
  if (!inicio || !/COMMIT;\s*$/.test(sql)) throw new Error("Transacción inválida en " + nombre);
  const cuerpo = sql.slice(inicio.index + inicio[0].length).replace(/COMMIT;\s*$/, "");
  if (/^\s*(?:BEGIN|COMMIT|ROLLBACK);/im.test(cuerpo)) throw new Error("Transacción anidada en " + nombre);
  return cuerpo;
}

async function corte(db) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*) FROM "Venta") AS ventas,
    (SELECT sum(utilidad) FROM "Venta") AS utilidad,
    (SELECT count("numeroFactura") FROM "RegistroVendedorVenta") AS facturas,
    (SELECT count("siigoInvoiceId") FROM "RegistroVendedorVenta") AS documentos,
    (SELECT sum(costo::numeric) FROM "InventarioSede") AS costo_sedes,
    (SELECT sum(costo::numeric) FROM "InventarioPrincipal") AS costo_principal,
    (SELECT sum(costo::numeric) FROM "BodegaIphoneEquipo") AS costo_iphone,
    (SELECT count(*) FROM "ArqueoDiario") AS arqueos,
    (SELECT sum(amount) FROM "CierreCredito") AS cierre,
    (SELECT count(*) FROM "CierreEvento") AS eventos`);
  return JSON.stringify(rows[0]);
}

async function comprobarReglas(db) {
  const { rows } = await db.query(`SELECT count(*)::int AS correctas FROM "ReglaIva"
    WHERE "categoria" IN ('TELEFONIA','ELECTRODOMESTICO') AND "desde" = DATE '2027-01-01'
    AND "tratamiento" = 'GRAVADO' AND porcentaje = 19 AND "codigoSiigo" = '001' AND "impuestoSiigoId" = 2131`);
  if (rows[0].correctas !== 2) throw new Error("Existen reglas iniciales ausentes o incompatibles");
}

// Usa una sola conexión. Si falla una comprobación o una sentencia DDL, la versión anterior sigue activa.
export async function instalarIva(db, revision) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '45s'");
    await db.query("SET LOCAL search_path = public, pg_catalog");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos:iva:2027-01-01',0))");
    const { rows: [estado] } = await db.query(`SELECT
      (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date >= DATE '2027-01-01' AS vigente,
      (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'public'::regnamespace
        AND relname = ANY($1::text[]) AND relkind = 'r') AS presentes`, [tablas]);
    if (!estado.vigente) throw new Error("La fecha de entrada en vigencia aún no ha llegado");
    if (estado.presentes === tablas.length) {
      await comprobarReglas(db);
      await db.query("COMMIT");
      return { estado: "ya_instalado" };
    }
    if (estado.presentes !== 0) throw new Error("Esquema de IVA parcial. Revisar antes de publicar");
    const { rows: [sedes] } = await db.query(`SELECT count(*)::int AS cantidad,
      count(*) FILTER (WHERE "siigoItemCode" = '001' AND "siigoInvoiceDocumentId" > 0
        AND "siigoCostCenterId" > 0 AND "siigoPaymentTypeId" > 0 AND "siigoSellerId" > 0)::int AS listas
      FROM "Sede" WHERE "eliminadoEn" IS NULL AND "siigoEnabled"`);
    if (sedes.cantidad !== 15 || sedes.listas !== sedes.cantidad) {
      throw new Error("Revisar perfiles Siigo antes de publicar: " + sedes.listas + "/" + sedes.cantidad);
    }
    const antes = await corte(db);
    for (const nombre of migraciones) await db.query(leerMigracion(nombre));
    await db.query(`INSERT INTO "ReglaIva"
        (categoria, desde, tratamiento, porcentaje, "impuestoSiigoId", "codigoSiigo", autor, motivo)
      SELECT categoria, DATE '2027-01-01', 'GRAVADO', 19, 2131, '001', $1,
        'Inicio IVA 2027. Ley 2646 de 2026, art. 166.4.a y ET art. 468. Solo nuevas operaciones.'
      FROM (VALUES ('TELEFONIA'), ('ELECTRODOMESTICO')) AS bienes(categoria)`,
    ["Despliegue CONECTAMOS " + revision]);
    await comprobarReglas(db);
    if (antes !== await corte(db)) throw new Error("Diferencia en los saldos de control");
    for (const nombre of tablas.slice(1)) {
      const { rows } = await db.query('SELECT 1 FROM "' + nombre + '" LIMIT 1');
      if (rows.length) throw new Error("Se detectaron altas fiscales no esperadas");
    }
    await db.query("COMMIT");
    return { estado: "instalado", sedes: sedes.listas, reglas: 2, historicos: "sin diferencias" };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function ejecutar(env) {
  if (!esDestino(env)) {
    if (env.RAILWAY_SERVICE_NAME === "conectamos" && env.RAILWAY_ENVIRONMENT_NAME === "production") {
      throw new Error("El servicio o entorno de Railway no coincide con el autorizado");
    }
    return;
  }
  if (!env.DATABASE_URL || !env.RAILWAY_DEPLOYMENT_ID) throw new Error("Faltan datos del despliegue de IVA");
  const db = new Client({ connectionString: env.DATABASE_URL, application_name: "conectamos-instalacion-iva", connectionTimeoutMillis: 10000 });
  try {
    await db.connect();
    console.log("CONECTAMOS_IVA", JSON.stringify(await instalarIva(db, env.RAILWAY_GIT_COMMIT_SHA || env.RAILWAY_DEPLOYMENT_ID)));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  ejecutar(process.env).catch(error => {
    console.error("CONECTAMOS_IVA no completado", error.code || error.message);
    process.exitCode = 1;
  });
}
