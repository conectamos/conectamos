import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { esDestinoPermisos, instalarPermisosComerciales } from "../scripts/instalar-permisos-comerciales-railway.mjs";

const clave = "PAYJOY_PERFILES_OCULTOS", marca = "permisosComerciales.adminLaura.v1";
const destino = { RAILWAY_ENVIRONMENT_ID: "89a6df5d-934e-4a08-849f-604387c7927d",
  RAILWAY_SERVICE_ID: "2b347e3f-00ee-4ffe-b572-73ffa6c426ba" };

async function preparar(t, { laura = true, duplicada = false, configuracion } = {}) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Usuario" (id integer PRIMARY KEY, nombre text NOT NULL);
    CREATE TABLE "PerfilVendedor" (id integer PRIMARY KEY, nombre text NOT NULL, tipo text NOT NULL,
      activo boolean NOT NULL DEFAULT true, "eliminadoEn" timestamptz);
    CREATE TABLE "RegistroVendedorVenta" (id integer PRIMARY KEY, "perfilVendedorId" integer NOT NULL
      REFERENCES "PerfilVendedor"(id), "siigoInvoiceId" text, "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP,
      "creditoAutorizado" numeric, observacion text);
    CREATE TABLE "Venta" (id integer PRIMARY KEY, utilidad numeric, total numeric);
    CREATE TABLE "InventarioSede" (id integer PRIMARY KEY, costo numeric);
    CREATE TABLE "ArqueoDiario" (id integer PRIMARY KEY, saldo numeric);
    CREATE TABLE "CierreCredito" (id integer PRIMARY KEY, amount numeric);
    INSERT INTO "Usuario" VALUES (7,'Administrador de prueba'),(8,'Asesor de prueba');
    INSERT INTO "PerfilVendedor" VALUES (5,'Asesor histórico','VENDEDOR',true,null),
      (18,'Otra auditora de prueba','AUDITOR',true,null),
      (20,'Laura Gomez','VENDEDOR',true,null),
      (21,'Laura Gomez','AUDITOR',false,null),
      (22,'Laura Gomez','AUDITOR',true,'2026-12-31T23:00:00Z');
    INSERT INTO "RegistroVendedorVenta" VALUES
      (1,5,'factura-historica','2026-12-15T12:00:00Z',1000000,'Histórico intacto');
    INSERT INTO "Venta" VALUES (1,124369.75,1100000);
    INSERT INTO "InventarioSede" VALUES (1,785000);
    INSERT INTO "ArqueoDiario" VALUES (1,85000);
    INSERT INTO "CierreCredito" VALUES (1,1000000);
  `);
  if (laura) await pg.query(`INSERT INTO "PerfilVendedor" VALUES (17,'  Laura   Gómez  ','AUDITOR',true,null)`);
  if (duplicada) await pg.query(`INSERT INTO "PerfilVendedor" VALUES (19,'LAURA GOMEZ','AUDITOR',true,null)`);
  if (configuracion) {
    await pg.exec(`CREATE TABLE "ConfiguracionSistema" (
      clave text PRIMARY KEY, valor jsonb NOT NULL, "updatedAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedBy" text)`);
    for (const [key, value] of Object.entries(configuracion))
      await pg.query(`INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedBy") VALUES ($1,$2::jsonb,'QA anterior')`,
        [key, JSON.stringify(value)]);
  }
  // Reproduce el protocolo simple de pg.Client al ejecutar un script con varias sentencias.
  const db = { query: async (sql, args) => args?.length
    ? pg.query(sql, args) : (await pg.exec(sql)).at(-1) ?? { rows: [] } };
  const historicos = () => Promise.all([
    `SELECT id,"perfilVendedorId","siigoInvoiceId","createdAt","creditoAutorizado",observacion
       FROM "RegistroVendedorVenta" WHERE id=1`,
    `SELECT * FROM "Venta"`, `SELECT * FROM "InventarioSede"`,
    `SELECT * FROM "ArqueoDiario"`, `SELECT * FROM "CierreCredito"`,
  ].map(async sql => (await pg.query(sql)).rows));
  const columnas = async () => (await pg.query(`SELECT column_name,is_nullable FROM information_schema.columns
    WHERE table_schema='public' AND table_name='RegistroVendedorVenta' ORDER BY ordinal_position`)).rows;
  const valor = async key => (await pg.query(`SELECT valor,"updatedBy","updatedAt" FROM "ConfiguracionSistema"
    WHERE clave=$1`, [key])).rows[0];
  return { pg, db, historicos, columnas, valor };
}

test("el instalador solo reconoce el servicio y el entorno autorizados", () => {
  assert.equal(esDestinoPermisos(destino), true);
  assert.equal(esDestinoPermisos({ ...destino, RAILWAY_SERVICE_ID: "otro-servicio" }), false);
  assert.equal(esDestinoPermisos({ ...destino, RAILWAY_ENVIRONMENT_ID: "otro-entorno" }), false);
  assert.equal(esDestinoPermisos({}), false);
});

test("la instalación identifica una auditora activa, conserva históricos y registra el ID estable", async t => {
  const { db, pg, valor, columnas, historicos } = await preparar(t);
  const antes = await historicos();
  assert.deepEqual(await instalarPermisosComerciales(db, "revision-qa-1"),
    { estado: "instalado", perfilPayjoyId: 17, historicos: "sin diferencias" });
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual((await valor(clave)).valor, [17]);
  assert.deepEqual((await valor(marca)).valor, { version: 1, perfilPayjoyId: 17, revision: "revision-qa-1" });
  assert.equal((await valor(clave)).updatedBy, "Despliegue CONECTAMOS revision-qa-1");
  const campos = await columnas();
  assert.equal(campos.find(c => c.column_name === "perfilVendedorId").is_nullable, "YES");
  assert.equal(campos.find(c => c.column_name === "usuarioRegistroId").is_nullable, "YES");
  assert.deepEqual((await pg.query(`SELECT "perfilVendedorId","usuarioRegistroId"
    FROM "RegistroVendedorVenta" WHERE id=1`)).rows, [{ perfilVendedorId: 5, usuarioRegistroId: null }]);
});

test("el administrador conserva su usuario real y la FK impide atribuirlo a una cuenta inexistente", async t => {
  const { db, pg } = await preparar(t);
  await instalarPermisosComerciales(db, "revision-qa-2");
  await pg.query(`INSERT INTO "RegistroVendedorVenta" (id,"perfilVendedorId","usuarioRegistroId")
    VALUES (2,null,7),(3,5,8)`);
  assert.deepEqual((await pg.query(`SELECT id,"perfilVendedorId","usuarioRegistroId"
    FROM "RegistroVendedorVenta" ORDER BY id`)).rows, [
    { id: 1, perfilVendedorId: 5, usuarioRegistroId: null },
    { id: 2, perfilVendedorId: null, usuarioRegistroId: 7 },
    { id: 3, perfilVendedorId: 5, usuarioRegistroId: 8 },
  ]);
  await assert.rejects(pg.query(`INSERT INTO "RegistroVendedorVenta" (id,"perfilVendedorId","usuarioRegistroId")
    VALUES (4,null,999)`), /foreign key|fkey/i);
  await pg.query(`DELETE FROM "Usuario" WHERE id=7`);
  assert.equal((await pg.query(`SELECT "usuarioRegistroId" FROM "RegistroVendedorVenta" WHERE id=2`)).rows[0].usuarioRegistroId, null);
});

test("repetir la instalación después de renombrar el perfil conserva su ID y la auditoría original", async t => {
  const { db, pg, valor, historicos } = await preparar(t);
  await instalarPermisosComerciales(db, "revision-original");
  const antes = await historicos(), configAntes = await valor(clave), marcaAntes = await valor(marca);
  await pg.query(`UPDATE "PerfilVendedor" SET nombre='Nombre actualizado' WHERE id=17`);
  assert.deepEqual(await instalarPermisosComerciales(db, "revision-posterior"),
    { estado: "ya_instalado", perfilPayjoyId: 17 });
  assert.deepEqual(await valor(clave), configAntes);
  assert.deepEqual(await valor(marca), marcaAntes);
  assert.deepEqual(await historicos(), antes);
});

test("la configuración existente de otros perfiles se conserva sin duplicar IDs", async t => {
  const { db, valor } = await preparar(t, { configuracion: { [clave]: [18, 17] } });
  await instalarPermisosComerciales(db, "revision-union");
  assert.deepEqual((await valor(clave)).valor, [18, 17]);
});

for (const [nombre, opciones, coincidencias] of [
  ["perfil ausente", { laura: false }, 0],
  ["nombre ambiguo entre dos auditoras", { duplicada: true }, 2],
]) test("la identificación de " + nombre + " revierte DDL y configuración", async t => {
  const { db, pg, columnas, historicos } = await preparar(t, opciones);
  const antes = await historicos(), esquemaAntes = await columnas();
  await assert.rejects(instalarPermisosComerciales(db, "revision-rechazada"),
    new RegExp("Coincidencias " + coincidencias));
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await columnas(), esquemaAntes);
  assert.equal((await pg.query(`SELECT to_regclass('public."ConfiguracionSistema"') AS tabla`)).rows[0].tabla, null);
});

test("una configuración inválida se conserva y revierte la migración completa", async t => {
  const { db, pg, valor, columnas, historicos } = await preparar(t, { configuracion: { [clave]: { id: 17 } } });
  const antes = await historicos(), esquemaAntes = await columnas(), configAntes = await valor(clave);
  await assert.rejects(instalarPermisosComerciales(db, "revision-invalida"), /configuración de visibilidad/i);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await columnas(), esquemaAntes);
  assert.deepEqual(await valor(clave), configAntes);
  assert.equal((await pg.query(`SELECT count(*)::int AS cantidad FROM "ConfiguracionSistema" WHERE clave=$1`, [marca])).rows[0].cantidad, 0);
});

test("una marca incompatible detiene la instalación antes de cambiar el permiso", async t => {
  const { db, valor, columnas } = await preparar(t, { configuracion: { [marca]: { version: 2, perfilPayjoyId: 17 }, [clave]: [18] } });
  const esquemaAntes = await columnas();
  await assert.rejects(instalarPermisosComerciales(db, "revision-incompatible"), /marca de permisos/i);
  assert.deepEqual(await columnas(), esquemaAntes);
  assert.deepEqual((await valor(clave)).valor, [18]);
});

test("una diferencia en una venta revierte también el permiso y la migración", async t => {
  const { db, pg, columnas, historicos } = await preparar(t);
  const antes = await historicos(), esquemaAntes = await columnas();
  const alterado = { query: async (sql, args) => {
    if (sql.startsWith("SELECT id FROM")) await pg.query(`UPDATE "Venta" SET utilidad=1 WHERE id=1`);
    return db.query(sql, args);
  } };
  await assert.rejects(instalarPermisosComerciales(alterado, "revision-diferencia"), /saldos de control/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await columnas(), esquemaAntes);
  assert.equal((await pg.query(`SELECT to_regclass('public."ConfiguracionSistema"') AS tabla`)).rows[0].tabla, null);
});
