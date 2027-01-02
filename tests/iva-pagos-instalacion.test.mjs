import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { esDestinoPagosIva, instalarPagosIva } from "../scripts/instalar-iva-pagos-railway.mjs";

const destino = {
  RAILWAY_ENVIRONMENT_ID: "89a6df5d-934e-4a08-849f-604387c7927d",
  RAILWAY_SERVICE_ID: "2b347e3f-00ee-4ffe-b572-73ffa6c426ba",
};
const marca = "iva.pagos.cartera.v1";
const tablasHistoricas = ["Venta", "RegistroVendedorVenta", "VentaFiscal", "ReversionFiscal",
  "IvaCompra", "IvaFacturado", "SiigoEventoFiscal", "SiigoLoteFiscal", "InventarioSede",
  "InventarioPrincipal", "BodegaIphoneEquipo", "GastoCartera", "CajaMovimiento", "ArqueoDiario",
  "CierreCredito", "CierreEvento", "Sede"];

async function preparar(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Sede" (id integer PRIMARY KEY, nombre text);
    CREATE TABLE "Venta" (id integer PRIMARY KEY, utilidad numeric, "cajaOficina" numeric, detalle jsonb);
    CREATE TABLE "RegistroVendedorVenta" (id integer PRIMARY KEY, "siigoInvoiceId" text);
    CREATE TABLE "InventarioSede" (id integer PRIMARY KEY, imei text, costo double precision, "sedeId" integer);
    CREATE TABLE "InventarioPrincipal" (id integer PRIMARY KEY, imei text, costo double precision, estado text);
    CREATE TABLE "BodegaIphoneEquipo" (id integer PRIMARY KEY, imei text, costo double precision);
    CREATE TABLE "FacturaInventarioStand" (id integer PRIMARY KEY, "sedeId" integer);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" integer REFERENCES "Sede"(id),
      valor double precision, descripcion text, fecha date);
    CREATE TABLE "CajaMovimiento" (id serial PRIMARY KEY, valor double precision, detalle jsonb);
    CREATE TABLE "ArqueoDiario" (id integer PRIMARY KEY, saldo numeric, detalle jsonb);
    CREATE TABLE "CierreCredito" (id integer PRIMARY KEY, importe numeric, snapshot jsonb);
    CREATE TABLE "CierreEvento" (id integer PRIMARY KEY, snapshot jsonb);
    CREATE TABLE "ConfiguracionSistema" (clave text PRIMARY KEY, valor jsonb NOT NULL,
      "updatedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedBy" text);
    INSERT INTO "Sede" VALUES (1,'SEDE QA 1'),(2,'SEDE QA 2');
    INSERT INTO "Venta" VALUES (1,418571.43,200000,'{"historico":"conservado"}'),(2,-35000.25,100000,'{"anulada":true}');
    INSERT INTO "RegistroVendedorVenta" VALUES (101,'FV-HISTORICA'),(102,'FV-REVERSADA');
    INSERT INTO "GastoCartera" ("sedeId",valor,descripcion,fecha) VALUES
      (1,25000.25,'Gasto previo','2020-01-01'),(2,19999.75,'Segundo gasto previo','2020-01-02');
    INSERT INTO "CajaMovimiento" (valor,detalle) VALUES (200000,'{"tipo":"INGRESO"}'),(-15000.50,'{"tipo":"EGRESO"}');
    INSERT INTO "ArqueoDiario" VALUES (1,184999.50,'{"cierre":"firme"}');
    INSERT INTO "CierreCredito" VALUES (1,1500000,'{"neto":1380000}');
    INSERT INTO "CierreEvento" VALUES (1,'{"importe":1500000,"estado":"EFECTIVO"}');
    INSERT INTO "InventarioPrincipal" VALUES (11,'000000000000011',1190000,'BODEGA');
    INSERT INTO "InventarioSede" VALUES (21,'000000000000021',595000,1),(22,'000000000000022',785000,2);
    INSERT INTO "BodegaIphoneEquipo" VALUES (31,'000000000000031',1700000);
    INSERT INTO "FacturaInventarioStand" VALUES (1,2);
    INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedBy") VALUES ('previa','{"conservar":true}','QA histórico');
  `);
  for (const script of ["apply-iva", "apply-iva-compras", "apply-iva-siigo"]) {
    await pg.exec(readFileSync(new URL(`../scripts/${script}.sql`, import.meta.url), "utf8"));
  }
  await pg.exec(`
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor) VALUES
      (1,101,1,'2020-01-01',1700000,1428571.43,271428.57,418571.43,'{"lineas":[{"iva":271428.57}]}','QA'),
      (2,102,2,'2020-01-01',119000,100000,19000,-35000.25,'{"lineas":[{"iva":19000}]}','QA');
    INSERT INTO "ReversionFiscal" ("ventaId",fecha,autor,motivo) VALUES (2,'2020-02-01','QA','Reversión previa');
    INSERT INTO "IvaCompra" (origen,"origenId",imei,"sedeId","fechaAdquisicion",tratamiento,proveedor,soporte,
      base,"ivaProveedor","ivaDescontable","usuarioId") VALUES
      ('PRINCIPAL',11,'000000000000011',NULL,'2020-01-01','GRAVADA','QA','FV-11',1000000,190000,190000,7),
      ('SEDE',21,'000000000000021',1,'2020-01-01','GRAVADA','QA','FV-21',500000,95000,95000,7),
      ('SEDE',22,'000000000000022',2,'2020-01-01','EXCLUIDA','QA','FV-22',785000,0,0,7);
    UPDATE "InventarioPrincipal" SET "ivaCompraId"=1 WHERE id=11;
    UPDATE "InventarioSede" SET "ivaCompraId"=2 WHERE id=21;
    UPDATE "InventarioSede" SET "ivaCompraId"=3 WHERE id=22;
    INSERT INTO "SiigoLoteFiscal" ("loteId",detalle,autor) VALUES (1,'{"iva":12345.67}','QA');
    INSERT INTO "SiigoEventoFiscal" (clave,autor,accion,detalle) VALUES ('historia','QA','PAUSA','{"iva":9000}');
    INSERT INTO "IvaFacturado" ("documentoId",tipo,fecha,"sedeId","ventaId","loteId",iva,autor) VALUES
      ('FV-HISTORICA','FV','2020-01-01',1,1,NULL,271428.57,'QA'),
      ('FV-REVERSADA','FV','2020-01-01',2,2,NULL,19000,'QA'),
      ('NC-HISTORICA','NC','2020-02-01',2,2,NULL,19000,'QA'),
      ('FV-STAND','FV','2020-02-01',2,NULL,1,12345.67,'QA');
  `);
  const queries = [];
  const db = { query: async (sql, args) => {
    queries.push(sql);
    return args?.length ? pg.query(sql, args) : (await pg.exec(sql)).at(-1) ?? { rows: [] };
  } };
  const historicos = async () => Object.fromEntries(await Promise.all(tablasHistoricas.map(async tabla =>
    [tabla, (await pg.query(`SELECT to_jsonb(fila) AS fila FROM "${tabla}" fila ORDER BY to_jsonb(fila)::text`)).rows])));
  const infraestructura = async () => (await pg.query(`SELECT
    to_regclass('public."IvaPago"')::text AS pagos,
    to_regclass('public."IvaPagoCartera"')::text AS abonos,
    to_regclass('public."IvaSaldoAcumulado"')::text AS saldo,
    (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal
      AND (tgname LIKE '%IvaPago%' OR tgname='GastoCartera_proteger_pago_iva')) AS protecciones`)).rows[0];
  const marcas = async () => (await pg.query('SELECT * FROM "ConfiguracionSistema" ORDER BY clave')).rows;
  return { pg, db, queries, historicos, infraestructura, marcas };
}

test("el instalador de pagos de IVA reconoce solo el servicio y ambiente autorizados", () => {
  assert.equal(esDestinoPagosIva(destino), true);
  for (const env of [{}, { ...destino, RAILWAY_SERVICE_ID: "ajeno" },
    { ...destino, RAILWAY_ENVIRONMENT_ID: "pruebas" }]) assert.equal(esDestinoPagosIva(env), false);
});

test("el ejecutable rechaza producción ajena y datos incompletos antes de abrir conexión", () => {
  const script = fileURLToPath(new URL("../scripts/instalar-iva-pagos-railway.mjs", import.meta.url));
  const ejecutar = env => spawnSync(process.execPath, [script], { encoding: "utf8", env: {
    ...process.env, DATABASE_URL: "", RAILWAY_DEPLOYMENT_ID: "", RAILWAY_GIT_COMMIT_SHA: "",
    RAILWAY_SERVICE_NAME: "conectamos", RAILWAY_ENVIRONMENT_NAME: "production", ...env,
  } });
  for (const env of [{ ...destino, RAILWAY_SERVICE_ID: "ajeno" }, { ...destino, RAILWAY_ENVIRONMENT_ID: "ajeno" }]) {
    const resultado = ejecutar(env);
    assert.equal(resultado.status, 1);
    assert.match(resultado.stderr, /no coincide con el autorizado/);
  }
  const incompleto = ejecutar(destino);
  assert.equal(incompleto.status, 1);
  assert.match(incompleto.stderr, /Faltan los datos del despliegue/);
});

test("instalar pagos de IVA es aditivo y conserva todas las filas históricas sin pagos ni gastos nuevos", async t => {
  const { pg, db, queries, historicos, marcas } = await preparar(t);
  const antes = await historicos();
  assert.deepEqual(await instalarPagosIva(db, "revision-qa"),
    { estado: "instalado", pagosRegistrados: 0, gastosCreados: 0, historicos: "sin diferencias" });
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual((await pg.query(`SELECT (SELECT count(*)::int FROM "IvaPago") AS pagos,
    (SELECT count(*)::int FROM "IvaPagoCartera") AS abonos`)).rows[0], { pagos: 0, abonos: 0 });
  assert.deepEqual((await marcas()).map(fila => [fila.clave, fila.valor, fila.updatedBy]), [
    [marca, { version: 1, revision: "revision-qa" }, "Despliegue CONECTAMOS revision-qa"],
    ["previa", { conservar: true }, "QA histórico"],
  ]);
  assert.ok(queries.findIndex(sql => sql.startsWith('LOCK TABLE "GastoCartera"')) <
    queries.findIndex(sql => sql.startsWith("SELECT\n")));
  assert.deepEqual((await pg.query('SELECT "sedeId",saldo::text FROM "IvaSaldoAcumulado" ORDER BY "sedeId" NULLS FIRST')).rows, [
    { sedeId: null, saldo: "-190000.00" }, { sedeId: 1, saldo: "176428.57" }, { sedeId: 2, saldo: "0.00" },
  ]);
});

test("repetir la instalación conserva marca y datos sin recrear ni insertar abonos", async t => {
  const { pg, db, queries, historicos, marcas } = await preparar(t);
  await instalarPagosIva(db, "primera");
  const antes = await historicos();
  const marcaAntes = await marcas();
  queries.length = 0;
  assert.deepEqual(await instalarPagosIva(db, "segunda"), { estado: "ya_instalado" });
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcaAntes);
  assert.ok(!queries.some(sql => sql.includes('CREATE TABLE IF NOT EXISTS "IvaPago"')));
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM "IvaPago"')).rows[0].n, 0);
});

test("falla al confirmar la marca revierte DDL, protecciones y todos los registros", async t => {
  const { db, historicos, infraestructura, marcas } = await preparar(t);
  const antes = await historicos();
  const esquemaAntes = await infraestructura();
  const marcasAntes = await marcas();
  const fallido = { query: async (sql, args) => {
    if (sql.startsWith('INSERT INTO "ConfiguracionSistema"')) throw Error("Fallo de confirmación QA");
    return db.query(sql, args);
  } };
  await assert.rejects(instalarPagosIva(fallido, "fallo"), /Fallo de confirmación QA/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await infraestructura(), esquemaAntes);
  assert.deepEqual(await marcas(), marcasAntes);
});

test("un esquema parcial sin marca detiene la instalación y conserva su estado sin reparación implícita", async t => {
  for (const ddl of ['CREATE TABLE "IvaPago" (id integer PRIMARY KEY)',
    'CREATE TABLE "IvaPagoCartera" (id integer PRIMARY KEY)',
    'CREATE VIEW "IvaSaldoAcumulado" AS SELECT NULL::integer AS "sedeId",0::numeric AS saldo']) {
    await t.test(ddl.split('"')[1], async t => {
      const { pg, db, historicos, infraestructura, marcas } = await preparar(t);
      await pg.exec(ddl);
      const antes = await historicos();
      const esquemaAntes = await infraestructura();
      const marcasAntes = await marcas();
      await assert.rejects(instalarPagosIva(db, "parcial"), /existe sin marca/);
      assert.deepEqual(await historicos(), antes);
      assert.deepEqual(await infraestructura(), esquemaAntes);
      assert.deepEqual(await marcas(), marcasAntes);
    });
  }
});

test("un prerrequisito fiscal ausente revierte incluso el DDL parcial ya ejecutado", async t => {
  const { pg, db, historicos, infraestructura, marcas } = await preparar(t);
  await pg.exec('DROP FUNCTION "impedirCambioFiscal"() CASCADE');
  const antes = await historicos();
  const esquemaAntes = await infraestructura();
  const marcasAntes = await marcas();
  await assert.rejects(instalarPagosIva(db, "prerrequisito-ausente"), error => error.code === "42883");
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await infraestructura(), esquemaAntes);
  assert.deepEqual(await marcas(), marcasAntes);
});

test("una diferencia de caja o cartera durante la instalación revierte también el cambio histórico", async t => {
  for (const tabla of ["CajaMovimiento", "GastoCartera"]) {
    await t.test(tabla, async t => {
      const { pg, db, historicos, infraestructura, marcas } = await preparar(t);
      const antes = await historicos();
      const esquemaAntes = await infraestructura();
      const marcasAntes = await marcas();
      const alterado = { query: async (sql, args) => {
        const resultado = await db.query(sql, args);
        if (sql.includes('CREATE TABLE IF NOT EXISTS "IvaPago"')) await pg.query(`UPDATE "${tabla}" SET valor=valor+1 WHERE id=1`);
        return resultado;
      } };
      await assert.rejects(instalarPagosIva(alterado, "saldo-alterado"), /modificó registros o saldos históricos/);
      assert.deepEqual(await historicos(), antes);
      assert.deepEqual(await infraestructura(), esquemaAntes);
      assert.deepEqual(await marcas(), marcasAntes);
    });
  }
});

test("una marca incompatible o protección ausente bloquea repetición sin recrear el esquema", async t => {
  const { pg, db, historicos, marcas } = await preparar(t);
  await pg.query('INSERT INTO "ConfiguracionSistema" (clave,valor) VALUES ($1,$2::jsonb)', [marca, '{"version":2}']);
  const antes = await historicos();
  const marcasAntes = await marcas();
  await assert.rejects(instalarPagosIva(db, "marca-incompatible"), /marca de pagos de IVA requiere revisión/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcasAntes);
  await pg.query('DELETE FROM "ConfiguracionSistema" WHERE clave=$1', [marca]);
  await instalarPagosIva(db, "correcta");
  await pg.exec('DROP TRIGGER "IvaPago_inmutable" ON "IvaPago"');
  const marcasCorrectas = await marcas();
  await assert.rejects(instalarPagosIva(db, "proteccion-ausente"), /no superó sus controles/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcasCorrectas);
});
