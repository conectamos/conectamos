import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { instalarPagosIva } from "../scripts/instalar-iva-pagos-railway.mjs";
import { instalarReservaOperativaIva } from "../scripts/instalar-iva-reserva-operativa-railway.mjs";
import { instalarReservaMensualIva } from "../scripts/instalar-iva-reserva-mensual-railway.mjs";

const marca = "iva.reserva.operativa.v1";
const tablas = ["Venta", "RegistroVendedorVenta", "VentaFiscal", "ReversionFiscal", "IvaCompra",
  "IvaFacturado", "SiigoEventoFiscal", "SiigoLoteFiscal", "InventarioSede", "InventarioPrincipal",
  "BodegaIphoneEquipo", "GastoCartera", "CajaMovimiento", "ArqueoDiario", "CierreCredito", "CierreEvento",
  "IvaPago", "IvaPagoCartera"];

async function preparar(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-02-15T17:00:00Z") });
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Sede" (id integer PRIMARY KEY);
    CREATE TABLE "Venta" (id integer PRIMARY KEY, utilidad numeric, "cajaOficina" numeric, "inventarioSedeId" integer);
    CREATE TABLE "RegistroVendedorVenta" (id integer PRIMARY KEY, "plataformaCredito" text);
    CREATE TABLE "InventarioSede" (id integer PRIMARY KEY, imei text, costo float8,
      "sedeId" integer, referencia text, "tipoProducto" text, origen text);
    CREATE TABLE "InventarioPrincipal" (id integer PRIMARY KEY, imei text, costo float8);
    CREATE TABLE "BodegaIphoneEquipo" (id integer PRIMARY KEY, imei text, costo float8);
    CREATE TABLE "FacturaInventarioStand" (id integer PRIMARY KEY);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" integer REFERENCES "Sede", valor float8, observacion text);
    CREATE TABLE "CajaMovimiento" (id integer PRIMARY KEY, valor float8, detalle jsonb);
    CREATE TABLE "ArqueoDiario" (id integer PRIMARY KEY, saldo numeric);
    CREATE TABLE "CierreCredito" (id integer PRIMARY KEY, snapshot jsonb);
    CREATE TABLE "CierreEvento" (id integer PRIMARY KEY, snapshot jsonb);
    CREATE TABLE "ConfiguracionSistema" (clave text PRIMARY KEY, valor jsonb NOT NULL,
      "updatedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedBy" text);
    INSERT INTO "Sede" VALUES (1),(2);
    INSERT INTO "Venta" SELECT i,50+i,100+i,10+i FROM generate_series(1,5) i;
    INSERT INTO "RegistroVendedorVenta" VALUES (101,'PAYJOY'),(102,'CONTADO'),(103,'ADDI'),(104,'SUMASPAY'),(105,'PAYJOY');
    INSERT INTO "InventarioSede" SELECT 10+i,lpad(i::text,15,'0'),119,CASE WHEN i=1 THEN 1 ELSE 2 END,
      CASE WHEN i IN (3,4) THEN 'IPHONE13 128GB' ELSE 'SAMSUNG A37' END,'TELEFONIA','TRASLADO'
      FROM generate_series(1,5) i;
    INSERT INTO "InventarioPrincipal" VALUES (1,'000000000000101',119);
    INSERT INTO "BodegaIphoneEquipo" VALUES (1,'000000000000201',2500000);
    INSERT INTO "CajaMovimiento" VALUES (1,200000,'{"tipo":"INGRESO"}'),(2,-15000,'{"tipo":"EGRESO"}');
    INSERT INTO "ArqueoDiario" VALUES (1,185000);
    INSERT INTO "CierreCredito" VALUES (1,'{"historia":"sin cambios"}');
    INSERT INTO "CierreEvento" VALUES (1,'{"estado":"CERRADO"}');
    INSERT INTO "ConfiguracionSistema" (clave,valor,"updatedBy") VALUES ('previa','{"conservar":true}','QA');
  `);
  for (const script of ["apply-iva", "apply-iva-compras", "apply-iva-siigo"]) {
    await pg.exec(readFileSync(new URL(`../scripts/${script}.sql`, import.meta.url), "utf8"));
  }
  await pg.exec(`
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor) VALUES
      (1,101,1,'2027-01-01',1100,1000,100,51,'{"lineas":[{}],"contado":false,"esIphone":false}','QA'),
      (2,102,2,'2027-01-01',1200,1000,200,52,'{"lineas":[{}],"contado":true,"esIphone":false}','QA'),
      (3,103,2,'2027-01-01',1300,1000,300,53,'{"lineas":[{}],"contado":false,"esIphone":true}','QA'),
      (4,104,2,'2027-01-01',1400,1000,400,54,'{"lineas":[{}],"descripcion":"NOTE 17 editado"}','QA'),
      (5,105,1,'2027-01-01',1500,1000,500,55,'{"lineas":[{}]}','QA');
    INSERT INTO "ReversionFiscal" ("ventaId",fecha,autor,motivo) VALUES (5,'2027-01-02','QA','Reversión previa');
    INSERT INTO "IvaCompra" (origen,"origenId",imei,"sedeId","fechaAdquisicion",tratamiento,proveedor,soporte,
      base,"ivaProveedor","ivaDescontable","usuarioId") VALUES
      ('PRINCIPAL',1,'000000000000101',NULL,'2027-01-01','GRAVADA','QA','COMPRA-1',100,19,10,7),
      ('SEDE',11,'000000000000001',1,'2027-01-01','GRAVADA','QA','COMPRA-2',100,19,5,7);
    INSERT INTO "IvaFacturado" ("documentoId",tipo,fecha,"sedeId","ventaId",iva,autor)
      VALUES ('FV-HISTORICA','FV','2027-01-01',1,1,100,'QA');
    INSERT INTO "SiigoEventoFiscal" (clave,autor,accion,detalle) VALUES ('historia','QA','PAUSA','{"conservar":true}');
  `);
  const queries = [];
  const db = { query: async (sql, args) => {
    queries.push(sql);
    return args?.length ? pg.query(sql, args) : (await pg.exec(sql)).at(-1) ?? { rows: [] };
  } };
  await instalarPagosIva(db, "pagos-original");
  await pg.exec(`BEGIN;
    INSERT INTO "IvaPago" ("requestId","usuarioId","sedeId",importe,soporte,fecha)
      VALUES ('00000000-0000-4000-8000-000000000001',7,1,20,'PAGO-HISTORICO','2027-01-10');
    INSERT INTO "GastoCartera" ("sedeId",valor,observacion) VALUES (1,20,'Pago IVA previo');
    INSERT INTO "IvaPagoCartera" ("pagoId","sedeId","gastoId",valor) VALUES (1,1,1,20);
    COMMIT;`);
  queries.length = 0;
  const historicos = async () => Object.fromEntries(await Promise.all(tablas.map(async tabla =>
    [tabla, (await pg.query(`SELECT to_jsonb(f) AS fila FROM "${tabla}" f ORDER BY to_jsonb(f)::text`)).rows])));
  const marcas = async () => (await pg.query('SELECT * FROM "ConfiguracionSistema" ORDER BY clave')).rows;
  const vista = async () => (await pg.query(`SELECT pg_get_viewdef('"IvaSaldoAcumulado"'::regclass,true) AS definicion`)).rows[0].definicion;
  const saldo = async () => Number((await pg.query('SELECT coalesce(sum(saldo),0)::text AS saldo FROM "IvaSaldoAcumulado"')).rows[0].saldo);
  return { pg, db, queries, historicos, marcas, vista, saldo };
}

test("el nuevo instalador rechaza destino ajeno y configuración incompleta antes de conectar", () => {
  const script = fileURLToPath(new URL("../scripts/instalar-iva-reserva-operativa-railway.mjs", import.meta.url));
  const destino = { RAILWAY_ENVIRONMENT_ID: "89a6df5d-934e-4a08-849f-604387c7927d",
    RAILWAY_SERVICE_ID: "2b347e3f-00ee-4ffe-b572-73ffa6c426ba" };
  const ejecutar = env => spawnSync(process.execPath, [script], { encoding: "utf8", env: {
    ...process.env, DATABASE_URL: "", RAILWAY_DEPLOYMENT_ID: "", RAILWAY_GIT_COMMIT_SHA: "",
    RAILWAY_SERVICE_NAME: "conectamos", RAILWAY_ENVIRONMENT_NAME: "production", ...env,
  } });
  for (const env of [{ ...destino, RAILWAY_SERVICE_ID: "ajeno" }, { ...destino, RAILWAY_ENVIRONMENT_ID: "pruebas" }]) {
    const result = ejecutar(env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no coincide con el autorizado/);
  }
  const incompleto = ejecutar(destino);
  assert.equal(incompleto.status, 1);
  assert.match(incompleto.stderr, /Faltan los datos del despliegue/);
});

test("actualiza la vista original aunque pagos ya esté instalado y conserva cada fila histórica", async t => {
  const { pg, db, queries, historicos, marcas, vista, saldo } = await preparar(t);
  const antes = await historicos();
  const marcasAntes = await marcas();
  const vistaAntes = await vista();
  const columnasAntes = (await pg.query(`SELECT column_name,data_type FROM information_schema.columns
    WHERE table_name='IvaSaldoAcumulado' ORDER BY ordinal_position`)).rows;
  assert.equal(await saldo(), 965);
  assert.deepEqual(await instalarReservaOperativaIva(db, "reserva-qa"), {
    estado: "instalado", historicos: "sin diferencias", criterio: "excluye contado e iPhone",
  });
  assert.deepEqual(await historicos(), antes);
  assert.equal(await saldo(), 65);
  assert.notEqual(await vista(), vistaAntes);
  assert.deepEqual((await pg.query(`SELECT column_name,data_type FROM information_schema.columns
    WHERE table_name='IvaSaldoAcumulado' ORDER BY ordinal_position`)).rows, columnasAntes);
  const nuevas = await marcas();
  assert.deepEqual(nuevas.filter(fila => fila.clave !== marca), marcasAntes);
  assert.deepEqual(nuevas.find(fila => fila.clave === marca).valor, { version: 1, revision: "reserva-qa" });
  assert.equal(nuevas.find(fila => fila.clave === marca).updatedBy, "Despliegue CONECTAMOS reserva-qa");
  assert.ok(queries.findIndex(sql => sql.includes("conectamos:iva:pago-cartera")) <
    queries.findIndex(sql => sql.includes('SELECT valor FROM "ConfiguracionSistema"')));
});

test("repetir ambos instaladores conserva el criterio nuevo, las marcas y los pagos previos", async t => {
  const { db, queries, historicos, marcas, vista, saldo } = await preparar(t);
  await instalarReservaOperativaIva(db, "primera");
  const antes = await historicos();
  const marcasAntes = await marcas();
  const vistaAntes = await vista();
  queries.length = 0;
  assert.deepEqual(await instalarPagosIva(db, "despliegue-siguiente"), { estado: "ya_instalado" });
  assert.deepEqual(await instalarReservaOperativaIva(db, "segunda"), { estado: "ya_instalado" });
  assert.ok(!queries.some(sql => sql.includes('CREATE OR REPLACE VIEW "IvaSaldoAcumulado"')));
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcasAntes);
  assert.equal(await vista(), vistaAntes);
  assert.equal(await saldo(), 65);
});

test("un fallo al guardar la marca revierte la nueva vista y preserva fiscal, pagos, cartera y caja", async t => {
  const { db, historicos, marcas, vista, saldo } = await preparar(t);
  const antes = await historicos();
  const marcasAntes = await marcas();
  const vistaAntes = await vista();
  const fallido = { query: async (sql, args) => {
    if (sql.startsWith('INSERT INTO "ConfiguracionSistema"') && args?.[0] === marca) throw Error("Fallo de marca QA");
    return db.query(sql, args);
  } };
  await assert.rejects(instalarReservaOperativaIva(fallido, "fallo"), /Fallo de marca QA/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcasAntes);
  assert.equal(await vista(), vistaAntes);
  assert.equal(await saldo(), 965);
});

test("una diferencia histórica durante la migración impide confirmar y también se revierte", async t => {
  const { pg, db, historicos, marcas, vista, saldo } = await preparar(t);
  const antes = await historicos();
  const marcasAntes = await marcas();
  const vistaAntes = await vista();
  const alterado = { query: async (sql, args) => {
    const resultado = await db.query(sql, args);
    if (sql.includes('CREATE OR REPLACE VIEW "IvaSaldoAcumulado"')) await pg.query('UPDATE "CajaMovimiento" SET valor=valor+1 WHERE id=1');
    return resultado;
  } };
  await assert.rejects(instalarReservaOperativaIva(alterado, "alterado"), /Se alteraron registros/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcasAntes);
  assert.equal(await vista(), vistaAntes);
  assert.equal(await saldo(), 965);
});

test("una marca incompatible detiene la migración sin cambiar datos ni criterio", async t => {
  const { pg, db, historicos, marcas, vista } = await preparar(t);
  await pg.query('INSERT INTO "ConfiguracionSistema" (clave,valor) VALUES ($1,$2::jsonb)', [marca, '{"version":2}']);
  const antes = await historicos();
  const marcasAntes = await marcas();
  const vistaAntes = await vista();
  await assert.rejects(instalarReservaOperativaIva(db, "incompatible"), /marca de la reserva de IVA requiere revisión/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcasAntes);
  assert.equal(await vista(), vistaAntes);
});

test("la reserva mensual se instala sobre el saldo aprobado y los tres instaladores siguen siendo idempotentes", async t => {
  const { pg, db, historicos, marcas, vista, saldo } = await preparar(t);
  await instalarReservaOperativaIva(db, "anterior");
  const anteriores = await historicos();
  const marcasAntes = await marcas();
  assert.equal(await saldo(), 65);
  assert.deepEqual(await instalarReservaMensualIva(db, "mensual"), {
    estado: "instalado", historicos: "sin diferencias", saldoFinanciero: "sin diferencias",
  });
  assert.equal(await saldo(), 65);
  assert.deepEqual(await historicos(), anteriores);
  const nuevas = await marcas();
  assert.deepEqual(nuevas.filter(fila => fila.clave !== "iva.reserva.mensual.v1"), marcasAntes);
  assert.equal(nuevas.find(fila => fila.clave === "iva.reserva.mensual.v1").valor.revision, "mensual");
  const venta = (await pg.query(`SELECT "ivaOperativo"::float8, "ivaFiscal"::float8, excluida
    FROM "IvaVentaReservaOperativa" WHERE "ventaId"=3`)).rows[0];
  assert.deepEqual(venta, { ivaOperativo: 0, ivaFiscal: 300, excluida: true });
  const vistaNueva = await vista();
  assert.deepEqual(await instalarPagosIva(db, "siguiente"), { estado: "ya_instalado" });
  assert.deepEqual(await instalarReservaOperativaIva(db, "siguiente"), { estado: "ya_instalado" });
  assert.deepEqual(await instalarReservaMensualIva(db, "siguiente"), { estado: "ya_instalado" });
  assert.equal(await vista(), vistaNueva);
  assert.deepEqual(await historicos(), anteriores);
  assert.equal(await saldo(), 65);
});

test("la migración mensual revierte las vistas y los datos si no puede confirmar su marca", async t => {
  const { pg, db, historicos, marcas, vista, saldo } = await preparar(t);
  await instalarReservaOperativaIva(db, "anterior");
  const antes = await historicos();
  const marcasAntes = await marcas();
  const vistaAntes = await vista();
  const fallido = { query: async (sql, args) => {
    if (sql.startsWith('INSERT INTO "ConfiguracionSistema"') && args?.[0] === "iva.reserva.mensual.v1") throw Error("Fallo marca mensual QA");
    return db.query(sql, args);
  } };
  await assert.rejects(instalarReservaMensualIva(fallido, "fallo"), /Fallo marca mensual QA/);
  assert.deepEqual(await historicos(), antes);
  assert.deepEqual(await marcas(), marcasAntes);
  assert.equal(await vista(), vistaAntes);
  assert.equal(await saldo(), 65);
  assert.deepEqual((await pg.query(`SELECT to_regclass('public."IvaVentaReservaOperativa"') AS v,
    to_regclass('public."IvaMovimientosReservaOperativa"') AS m`)).rows[0], { v: null, m: null });
});
