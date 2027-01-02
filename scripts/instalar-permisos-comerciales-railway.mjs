import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const entorno = "89a6df5d-934e-4a08-849f-604387c7927d";
const aplicacion = "2b347e3f-00ee-4ffe-b572-73ffa6c426ba";
const clave = "PAYJOY_PERFILES_OCULTOS";
const marca = "permisosComerciales.adminLaura.v1";

export function esDestinoPermisos(env) {
  return env.RAILWAY_ENVIRONMENT_ID === entorno && env.RAILWAY_SERVICE_ID === aplicacion;
}

async function corte(db) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*) FROM "RegistroVendedorVenta") AS registros,
    (SELECT sum("perfilVendedorId"::bigint) FROM "RegistroVendedorVenta") AS perfiles,
    (SELECT count("siigoInvoiceId") FROM "RegistroVendedorVenta") AS facturas,
    (SELECT count(*) FROM "Venta") AS ventas,
    (SELECT sum(utilidad) FROM "Venta") AS utilidad,
    (SELECT sum(costo::numeric) FROM "InventarioSede") AS inventario,
    (SELECT count(*) FROM "ArqueoDiario") AS arqueos,
    (SELECT sum(amount) FROM "CierreCredito") AS cierres`);
  return JSON.stringify(rows[0]);
}

export async function instalarPermisosComerciales(db, revision) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '45s'");
    await db.query("SET LOCAL search_path = public, pg_catalog");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('conectamos:permisos-comerciales:2027-01',0))");
    const antes = await corte(db);
    await db.query(readFileSync(new URL("apply-registro-admin-actor.sql", import.meta.url), "utf8"));
    await db.query(`CREATE TABLE IF NOT EXISTS "ConfiguracionSistema" (
      "clave" TEXT PRIMARY KEY, "valor" JSONB NOT NULL,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedBy" TEXT)`);
    const { rows: [previo] } = await db.query('SELECT valor FROM "ConfiguracionSistema" WHERE clave=$1 FOR UPDATE', [marca]);
    if (previo) {
      if (previo.valor?.version !== 1 || !Number.isSafeInteger(previo.valor.perfilPayjoyId))
        throw new Error("La marca de permisos requiere conciliación.");
      if (antes !== await corte(db)) throw new Error("Diferencia en los saldos de control.");
      await db.query("COMMIT");
      return { estado: "ya_instalado", perfilPayjoyId: previo.valor.perfilPayjoyId };
    }

    // Resolver una sola vez el nombre indicado por administración. El permiso
    // persistente usa su ID y sigue vigente aunque después cambie el nombre.
    const { rows: perfiles } = await db.query(`SELECT id FROM "PerfilVendedor"
      WHERE activo AND "eliminadoEn" IS NULL AND tipo::text = 'AUDITOR'
        AND regexp_replace(upper(translate(nombre, 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')),
          '[^A-Z0-9]', '', 'g') = 'LAURAGOMEZ'`);
    if (perfiles.length !== 1)
      throw new Error("No se identificó un único perfil auditor Laura Gómez. Coincidencias " + perfiles.length);
    const perfilPayjoyId = perfiles[0].id;
    const { rows: [config] } = await db.query('SELECT valor FROM "ConfiguracionSistema" WHERE clave=$1 FOR UPDATE', [clave]);
    const ids = config?.valor ?? [];
    if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id <= 0))
      throw new Error("La configuración de visibilidad de PayJoy requiere revisión.");
    const autor = "Despliegue CONECTAMOS " + revision;
    await db.query(`INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedAt","updatedBy")
      VALUES ($1,$2::jsonb,CURRENT_TIMESTAMP,$3)
      ON CONFLICT (clave) DO UPDATE SET valor=EXCLUDED.valor, "updatedAt"=EXCLUDED."updatedAt", "updatedBy"=EXCLUDED."updatedBy"`,
    [clave, JSON.stringify([...new Set([...ids, perfilPayjoyId])]), autor]);
    await db.query(`INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedAt","updatedBy")
      VALUES ($1,$2::jsonb,CURRENT_TIMESTAMP,$3)`,
    [marca, JSON.stringify({ version: 1, perfilPayjoyId, revision }), autor]);
    if (antes !== await corte(db)) throw new Error("Diferencia en los saldos de control.");
    await db.query("COMMIT");
    return { estado: "instalado", perfilPayjoyId, historicos: "sin diferencias" };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function ejecutar(env) {
  if (!esDestinoPermisos(env)) {
    if (env.RAILWAY_SERVICE_NAME === "conectamos" && env.RAILWAY_ENVIRONMENT_NAME === "production")
      throw new Error("El servicio o ambiente no coincide con el autorizado.");
    return;
  }
  if (!env.DATABASE_URL || !env.RAILWAY_DEPLOYMENT_ID)
    throw new Error("Faltan los datos del despliegue.");
  const db = new Client({ connectionString: env.DATABASE_URL,
    application_name: "conectamos-permisos-comerciales", connectionTimeoutMillis: 10000 });
  try {
    await db.connect();
    console.log("CONECTAMOS_PERMISOS", JSON.stringify(await instalarPermisosComerciales(
      db, env.RAILWAY_GIT_COMMIT_SHA || env.RAILWAY_DEPLOYMENT_ID)));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  ejecutar(process.env).catch(error => {
    console.error("CONECTAMOS_PERMISOS no completado", error.code || error.message);
    process.exitCode = 1;
  });
