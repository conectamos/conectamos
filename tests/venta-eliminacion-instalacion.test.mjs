import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { esDestinoEliminacion, instalarEliminacionVentas } from "../scripts/instalar-eliminacion-ventas-railway.mjs";

const destino = {
  RAILWAY_ENVIRONMENT_ID: "89a6df5d-934e-4a08-849f-604387c7927d",
  RAILWAY_SERVICE_ID: "2b347e3f-00ee-4ffe-b572-73ffa6c426ba",
};
const marca = "ventas.eliminacion.v1";

async function preparar(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Sede" (id integer PRIMARY KEY);
    CREATE TABLE "Usuario" (id integer PRIMARY KEY);
    CREATE TABLE "Venta" (
      id integer PRIMARY KEY, "idVenta" text NOT NULL UNIQUE,
      fecha timestamptz NOT NULL, serial text NOT NULL,
      utilidad numeric(16,2), "cajaOficina" numeric(16,2),
      "sedeId" integer NOT NULL REFERENCES "Sede"(id),
      "usuarioId" integer NOT NULL REFERENCES "Usuario"(id),
      "inventarioSedeId" integer, "financierasDetalle" jsonb,
      "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE "RegistroVendedorVenta" (
      id integer PRIMARY KEY, "siigoInvoiceId" text,
      "ventaIdRelacionada" integer, "estadoVentaRegistro" text
    );
    CREATE TABLE "InventarioSede" (id integer PRIMARY KEY, costo numeric);
    CREATE TABLE "InventarioPrincipal" (id integer PRIMARY KEY, costo numeric);
    CREATE TABLE "ArqueoDiario" (id integer PRIMARY KEY, saldo numeric);
    CREATE TABLE "CierreCredito" (id integer PRIMARY KEY, amount numeric);
    CREATE TABLE "CierreEvento" (id integer PRIMARY KEY, snapshot jsonb);
    CREATE TABLE "ConfiguracionSistema" (
      clave text PRIMARY KEY, valor jsonb NOT NULL,
      "updatedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedBy" text
    );
    INSERT INTO "Sede" VALUES (1);
    INSERT INTO "Usuario" VALUES (7);
    INSERT INTO "Venta" VALUES
      (1,'VTA-HISTORICA','2027-01-01T17:00:00Z','000000000000001',
       418571.43,200000,1,7,11,'[{"nombre":"ADDI","valorBruto":1500000,"valorNeto":1380000}]',
       '2027-01-01T17:00:00Z','2027-01-01T17:00:00Z'),
      (2,'VTA-LEGADA','2026-12-15T17:00:00Z','000000000000002',
       50000,100000,1,7,12,null,'2026-12-15T17:00:00Z','2026-12-15T17:00:00Z');
    INSERT INTO "RegistroVendedorVenta" VALUES (101,'FV-HISTORICA',1,'CONVERTIDO_EN_VENTA');
    INSERT INTO "InventarioSede" VALUES (11,890000),(12,500000);
    INSERT INTO "InventarioPrincipal" VALUES (21,1190000);
    INSERT INTO "ArqueoDiario" VALUES (1,200000);
    INSERT INTO "CierreCredito" VALUES (1,1500000);
    INSERT INTO "CierreEvento" VALUES (1,'{"importe":1500000,"estado":"EFECTIVO"}');
  `);
  await pg.exec(readFileSync(new URL("../scripts/apply-iva.sql", import.meta.url), "utf8"));
  await pg.query(`INSERT INTO "VentaFiscal"
    ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
    VALUES (1,101,1,'2027-01-01',1700000,1428571.43,271428.57,418571.43,
      '{"lineas":[{"total":1700000,"iva":271428.57}],"fecha":"2027-01-01"}','QA histórico')`);
  const db = { query: async (sql, args) => args?.length
    ? pg.query(sql, args) : (await pg.exec(sql)).at(-1) ?? { rows: [] } };
  const historicos = async () => Promise.all([
    'SELECT * FROM "Venta" ORDER BY id',
    'SELECT * FROM "RegistroVendedorVenta" ORDER BY id',
    'SELECT * FROM "VentaFiscal" ORDER BY "ventaId"',
    'SELECT * FROM "ReversionFiscal" ORDER BY "ventaId"',
    'SELECT * FROM "InventarioSede" ORDER BY id',
    'SELECT * FROM "InventarioPrincipal" ORDER BY id',
    'SELECT * FROM "ArqueoDiario" ORDER BY id',
    'SELECT * FROM "CierreCredito" ORDER BY id',
    'SELECT * FROM "CierreEvento" ORDER BY id',
  ].map(async sql => (await pg.query(sql)).rows));
  const infraestructura = async () => (await pg.query(`SELECT
    to_regclass('public."IdentidadVenta"')::text AS identidades,
    to_regclass('public."VentaEliminada"')::text AS archivo,
    (SELECT count(*)::int FROM pg_constraint WHERE contype='f'
      AND conrelid='"VentaFiscal"'::regclass AND confrelid='"Venta"'::regclass) AS fk_original`)).rows[0];
  const archivar = async (id = 1, extra = "") => pg.query(`INSERT INTO "VentaEliminada"
      ("ventaId","idVenta","copiaVenta","usuarioId",autor,motivo,"solicitudId","facturaId","notaCreditoId")
    SELECT v.id,v."idVenta",to_jsonb(v)${extra},7,'Administrador QA','Corrección autorizada',
      'solicitud-qa-'||v.id,'FV-HISTORICA','NC-HISTORICA' FROM "Venta" v WHERE v.id=$1`, [id]);
  return { pg, db, historicos, infraestructura, archivar };
}

test("el instalador de eliminación reconoce exclusivamente el servicio y ambiente autorizados", () => {
  assert.equal(esDestinoEliminacion(destino), true);
  assert.equal(esDestinoEliminacion({ ...destino, RAILWAY_SERVICE_ID: "ajeno" }), false);
  assert.equal(esDestinoEliminacion({ ...destino, RAILWAY_ENVIRONMENT_ID: "pruebas" }), false);
  assert.equal(esDestinoEliminacion({}), false);
});

test("la instalación conserva cada fila histórica y traslada la FK fiscal a la identidad permanente", async t => {
  const { pg, db, historicos } = await preparar(t);
  const antes = await historicos();
  assert.deepEqual(await instalarEliminacionVentas(db, "revision-qa"),
    { estado: "instalado", ventasEliminadas: 0, historicos: "sin diferencias" });
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual((await pg.query('SELECT id,"idVenta" FROM "IdentidadVenta" ORDER BY id')).rows, [
    { id: 1, idVenta: "VTA-HISTORICA" }, { id: 2, idVenta: "VTA-LEGADA" },
  ]);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM "VentaEliminada"')).rows[0].n, 0);
  const fk = (await pg.query(`SELECT confrelid::regclass::text AS destino, convalidated
    FROM pg_constraint WHERE conrelid='"VentaFiscal"'::regclass AND contype='f'
      AND conname='VentaFiscal_identidadVenta_fkey'`)).rows[0];
  assert.deepEqual(fk, { destino: '"IdentidadVenta"', convalidated: true });
  const control = (await pg.query('SELECT valor,"updatedBy" FROM "ConfiguracionSistema" WHERE clave=$1', [marca])).rows[0];
  assert.deepEqual(control.valor, { version: 1, revision: "revision-qa" });
  assert.equal(control.updatedBy, "Despliegue CONECTAMOS revision-qa");
});

test("repetir el instalador es idempotente y conserva su marca, archivo vacío y saldos", async t => {
  const { pg, db, historicos } = await preparar(t);
  await instalarEliminacionVentas(db, "primera");
  const antes = await historicos();
  const marcaAntes = (await pg.query('SELECT * FROM "ConfiguracionSistema" WHERE clave=$1', [marca])).rows;
  assert.deepEqual(await instalarEliminacionVentas(db, "segunda"), { estado: "ya_instalado" });
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual((await pg.query('SELECT * FROM "ConfiguracionSistema" WHERE clave=$1', [marca])).rows, marcaAntes);
});

test("se instalan exactamente las cinco protecciones de identidad, archivo y retiro", async t => {
  const { pg, db } = await preparar(t);
  await instalarEliminacionVentas(db, "protecciones");
  assert.deepEqual((await pg.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal
    AND tgname IN ('identidad_venta_inmutable','venta_eliminada_inmutable',
      'identidad_nueva_venta','proteger_retiro_venta','validar_archivo_venta')
    AND tgenabled='O' ORDER BY tgname`)).rows.map(row => row.tgname),
  ["identidad_nueva_venta", "identidad_venta_inmutable", "proteger_retiro_venta",
    "validar_archivo_venta", "venta_eliminada_inmutable"]);
  await assert.rejects(pg.query('UPDATE "IdentidadVenta" SET "idVenta"=$1 WHERE id=1', ["CAMBIO"]), /inmutables/);
  await assert.rejects(pg.query('DELETE FROM "IdentidadVenta" WHERE id=1'), /inmutables/);
  await assert.rejects(pg.query('UPDATE "Venta" SET "idVenta"=$1 WHERE id=1', ["CAMBIO"]), /identidad/);
  await assert.rejects(pg.query('UPDATE "Venta" SET id=19 WHERE id=1'), /identidad/);
});

test("el archivo SQL exacto permite retirar la venta operativa preservando su fiscal y toda evidencia", async t => {
  const { pg, db, archivar } = await preparar(t);
  await instalarEliminacionVentas(db, "archivo");
  const fiscalAntes = (await pg.query('SELECT * FROM "VentaFiscal"')).rows;
  const cierreAntes = (await pg.query('SELECT * FROM "CierreCredito"')).rows;
  const ventaAntes = (await pg.query('SELECT to_jsonb(v) AS copia FROM "Venta" v WHERE id=1')).rows[0].copia;
  await archivar();
  assert.deepEqual((await pg.query('SELECT "copiaVenta" FROM "VentaEliminada" WHERE "ventaId"=1')).rows[0].copiaVenta, ventaAntes);
  await pg.query('DELETE FROM "Venta" WHERE id=1');
  assert.deepEqual((await pg.query('SELECT * FROM "VentaFiscal"')).rows, fiscalAntes);
  assert.deepEqual((await pg.query('SELECT * FROM "CierreCredito"')).rows, cierreAntes);
  assert.deepEqual((await pg.query('SELECT id,"idVenta" FROM "IdentidadVenta" WHERE id=1')).rows,
    [{ id: 1, idVenta: "VTA-HISTORICA" }]);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM "Venta" WHERE id=1')).rows[0].n, 0);
  await assert.rejects(pg.query('DELETE FROM "VentaFiscal" WHERE "ventaId"=1'), /inmutable/);
  await assert.rejects(pg.query('UPDATE "VentaFiscal" SET utilidad=0 WHERE "ventaId"=1'), /inmutable/);
  await assert.rejects(pg.query('UPDATE "VentaEliminada" SET motivo=$1 WHERE "ventaId"=1', ["Otro motivo"]), /inmutables/);
  await assert.rejects(pg.query('DELETE FROM "VentaEliminada" WHERE "ventaId"=1'), /inmutables/);
  assert.deepEqual(await instalarEliminacionVentas(db, "después-del-retiro"), { estado: "ya_instalado" });
});

test("el borrado sin archivo y una copia manipulada u obsoleta se rechazan", async t => {
  const { pg, db, archivar } = await preparar(t);
  await instalarEliminacionVentas(db, "rechazo");
  await assert.rejects(pg.query('DELETE FROM "Venta" WHERE id=1'), /archivo exacto/);
  await assert.rejects(archivar(1, " || '{\"utilidad\":0}'::jsonb"), /coincidir/);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM "VentaEliminada"')).rows[0].n, 0);
  await archivar();
  await pg.query('UPDATE "Venta" SET utilidad=utilidad+1 WHERE id=1');
  await assert.rejects(pg.query('DELETE FROM "Venta" WHERE id=1'), /archivo exacto/);
});

test("las ventas nuevas reciben identidad única y una identidad archivada no se puede reutilizar", async t => {
  const { pg, db, archivar } = await preparar(t);
  await instalarEliminacionVentas(db, "identidades");
  await archivar();
  await pg.query('DELETE FROM "Venta" WHERE id=1');
  const insertar = (id, idVenta) => pg.query(`INSERT INTO "Venta"
    (id,"idVenta",fecha,serial,utilidad,"cajaOficina","sedeId","usuarioId")
    VALUES ($1,$2,'2027-01-01T18:00:00Z','000000000000003',0,0,1,7)`, [id, idVenta]);
  await assert.rejects(insertar(1, "VTA-OTRA"), /ya fue utilizada/);
  await assert.rejects(insertar(3, "VTA-HISTORICA"), /ya fue utilizada/);
  await insertar(3, "VTA-NUEVA");
  assert.deepEqual((await pg.query('SELECT id,"idVenta" FROM "IdentidadVenta" WHERE id=3')).rows,
    [{ id: 3, idVenta: "VTA-NUEVA" }]);
  await assert.rejects(pg.query('DELETE FROM "Venta" WHERE id=3'), /archivo exacto/);
});

test("una FK ajena a Venta impide la instalación y revierte tablas, triggers y marca", async t => {
  const { pg, db, historicos, infraestructura } = await preparar(t);
  await pg.exec('CREATE TABLE "ReferenciaAjena" (id integer PRIMARY KEY, "ventaId" integer REFERENCES "Venta"(id))');
  const antes = await historicos();
  const esquemaAntes = await infraestructura();
  await assert.rejects(instalarEliminacionVentas(db, "fk-ajena"), /otra relación a Venta/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await infraestructura(), esquemaAntes);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM "ConfiguracionSistema" WHERE clave=$1', [marca])).rows[0].n, 0);
});

test("una avería de instalación revierte toda la migración y los datos originales", async t => {
  const { pg, db, historicos, infraestructura } = await preparar(t);
  const antes = await historicos();
  const esquemaAntes = await infraestructura();
  const fallido = { query: async (sql, args) => {
    if (sql.startsWith('INSERT INTO "ConfiguracionSistema"')) throw Error("Fallo de confirmación QA");
    return db.query(sql, args);
  } };
  await assert.rejects(instalarEliminacionVentas(fallido, "fallo"), /Fallo de confirmación QA/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await infraestructura(), esquemaAntes);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM "ConfiguracionSistema"')).rows[0].n, 0);
});

test("la marca incompatible o una protección retirada detiene la repetición sin reparar a ciegas", async t => {
  const { pg, db, historicos } = await preparar(t);
  await pg.query('INSERT INTO "ConfiguracionSistema" (clave,valor) VALUES ($1,$2::jsonb)', [marca, '{"version":2}']);
  const antes = await historicos();
  await assert.rejects(instalarEliminacionVentas(db, "marca-ajena"), /marca de eliminación/);
  assert.deepEqual(await historicos(), antes);
  await pg.query('DELETE FROM "ConfiguracionSistema" WHERE clave=$1', [marca]);
  await instalarEliminacionVentas(db, "buena");
  await pg.exec('DROP TRIGGER validar_archivo_venta ON "VentaEliminada"');
  await assert.rejects(instalarEliminacionVentas(db, "protección-ausente"), /no superaron la verificación/);
});

test("una diferencia en los saldos de control impide confirmar y revierte el DDL y la modificación", async t => {
  const { pg, db, historicos, infraestructura } = await preparar(t);
  const antes = await historicos();
  const esquemaAntes = await infraestructura();
  const alterado = { query: async (sql, args) => {
    const resultado = await db.query(sql, args);
    if (sql.includes("CREATE TABLE IF NOT EXISTS \"IdentidadVenta\""))
      await pg.query('UPDATE "Venta" SET utilidad=0 WHERE id=1');
    return resultado;
  } };
  await assert.rejects(instalarEliminacionVentas(alterado, "saldo-alterado"), /saldos de control/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await infraestructura(), esquemaAntes);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM "ConfiguracionSistema"')).rows[0].n, 0);
});
