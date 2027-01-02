import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const script = nombre => readFileSync(new URL(`../scripts/${nombre}.sql`, import.meta.url), "utf8");
const mensual = script("apply-iva-reserva-mensual");
const anterior = script("apply-iva-reserva-operativa");

test("solo la vista de ventas clasifica equipos con el criterio comprobado de la reserva anterior", () => {
  const criterio = sql => sql.slice(sql.indexOf("(v.fecha < DATE '2027-01-01'"))
    .split(/\n\s*\)\)/)[0].replace(/\n +/g, "\n");
  assert.equal(criterio(mensual), criterio(anterior));
  const movimientos = mensual.slice(mensual.indexOf('CREATE OR REPLACE VIEW "IvaMovimientosReservaOperativa"'));
  assert.doesNotMatch(movimientos, /contado|esIphone|IPHONE|\$rx\$/);
  assert.doesNotMatch(mensual, /IvaFacturado|pausaFacturacion|\b(?:INSERT|UPDATE|DELETE|TRUNCATE)\b/);
});

test("mes, acumulado y abonos concilian por sede y central sin modificar ventas, compras ni pagos", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    SET TIME ZONE 'Pacific/Kiritimati';
    CREATE TABLE "Sede" (id int PRIMARY KEY);
    CREATE TABLE "Venta" (id int PRIMARY KEY, "inventarioSedeId" int);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY, "plataformaCredito" text);
    CREATE TABLE "InventarioPrincipal" (id int, imei text, costo float8);
    CREATE TABLE "BodegaIphoneEquipo" (id int, imei text, costo float8);
    CREATE TABLE "InventarioSede" (id int PRIMARY KEY, referencia text, origen text, "tipoProducto" text,
      imei text, costo float8, "sedeId" int, "estadoActual" text);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede", valor float8);
    INSERT INTO "Sede" VALUES (1),(2),(3);
    INSERT INTO "InventarioSede" (id,referencia,origen,"tipoProducto") VALUES
      (1,'SAMSUNG A37','BODEGA_IPHONE','TELEFONIA'), (2,'iPhone13ProMax','SEDE','TELEFONIA');
    INSERT INTO "Venta" SELECT id, CASE WHEN id IN (4,5) THEN 2 ELSE 1 END FROM generate_series(1,10) id;
    INSERT INTO "RegistroVendedorVenta"
      SELECT id, CASE WHEN id IN (4,6) THEN 'CONTADO CLARO' ELSE 'PAYJOY' END FROM "Venta";
    CREATE TEMP VIEW fechas AS
      SELECT hoy, date_trunc('month',hoy)::date AS inicio
      FROM (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date AS hoy) f;
  `);
  for (const nombre of ["apply-iva", "apply-iva-compras", "apply-iva-pagos"]) await db.exec(script(nombre));
  await db.exec(`
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
    SELECT id,id,sede,CASE WHEN id = 1 THEN inicio-1 WHEN id = 9 THEN hoy+1 ELSE hoy END,
      2500000+iva,2500000,iva,utilidad,'{"lineas":[{}]}'::jsonb || flags::jsonb,'QA'
    FROM fechas CROSS JOIN (VALUES
      (1,1,19000,10,'{}'),
      (2,1,1900,15,'{"contado":true}'),
      (3,1,200,20,'{"esIphone":true}'),
      (4,1,475000,50000,'{"esIphone":false,"contado":false,"pausaFacturacion":"Monto","facturacion":{"iva":100}}'),
      (5,2,100,10,'{}'),
      (6,2,200,30,'{}'),
      (7,2,190.15,30,'{}'),
      (8,3,1000,5,'{}'),
      (9,2,99000,20,'{}'),
      (10,2,500,20,'{"ajusteUtilidad":{"motivo":"CONTADO_IPHONE"}}')
    ) AS v(id,sede,iva,utilidad,flags);
    INSERT INTO "ReversionFiscal" ("ventaId",fecha,autor,motivo)
      SELECT id,hoy+desfase,'QA','Reversión' FROM fechas CROSS JOIN (VALUES (1,0),(3,0),(7,1),(8,0)) r(id,desfase);
    INSERT INTO "IvaCompra" (origen,"origenId",imei,"sedeId","fechaAdquisicion",tratamiento,proveedor,soporte,
      base,"ivaProveedor","ivaDescontable","usuarioId")
    SELECT origen,id,repeat(id::text,15),sede,CASE WHEN id=1 THEN inicio-1 ELSE hoy END,
      'GRAVADA','QA','F1',500000,95000,iva,7
    FROM fechas CROSS JOIN (VALUES (1,'SEDE',1,10000.20), (2,'SEDE',2,160.07),
      (3,'PRINCIPAL',NULL,31000.15)) AS compras(id,origen,sede,iva);
    BEGIN;
    INSERT INTO "GastoCartera" ("sedeId",valor) VALUES (1,1000.10),(1,100000);
    INSERT INTO "IvaPago" ("requestId","usuarioId",importe,fecha)
      SELECT '00000000-0000-4000-8000-000000000001'::uuid,7,1000.10,inicio-1 FROM fechas
      UNION ALL SELECT '00000000-0000-4000-8000-000000000002'::uuid,7,100000,hoy FROM fechas;
    INSERT INTO "IvaPagoCartera" ("pagoId","sedeId","gastoId",valor) VALUES (1,1,1,1000.10),(2,1,2,100000);
    COMMIT;
  `);
  const saldos = async () => (await db.query(
    'SELECT "sedeId", saldo::text FROM "IvaSaldoAcumulado" ORDER BY "sedeId" NULLS LAST',
  )).rows;
  const historico = async () => {
    const filas = {};
    for (const tabla of ["VentaFiscal", "ReversionFiscal", "IvaCompra", "IvaPago", "IvaPagoCartera", "GastoCartera"]) {
      filas[tabla] = (await db.query(`SELECT * FROM "${tabla}" ORDER BY 1,2`)).rows;
    }
    return filas;
  };
  await db.exec(anterior);
  const previo = await saldos();
  const datos = await historico();
  await db.exec(mensual);
  await db.exec(mensual);
  assert.deepEqual(await historico(), datos);
  assert.deepEqual(await saldos(), previo);
  assert.deepEqual(previo, [
    { sedeId: 1, saldo: "363999.70" }, { sedeId: 2, saldo: "30.08" }, { sedeId: null, saldo: "-31000.15" },
  ]);
  const clasificacion = await db.query(`
    SELECT v."ventaId", v."ivaFiscal"::float8 AS fiscal, v."ivaOperativo"::float8 AS operativo, v.excluida
    FROM "IvaVentaReservaOperativa" v ORDER BY 1
  `);
  assert.equal(clasificacion.rows.length, 10);
  assert.deepEqual(clasificacion.rows.filter(v => v.excluida).map(v => v.ventaId), [2,3,5,6,10]);
  assert.ok(clasificacion.rows.every(v => v.fiscal > 0 && v.operativo === (v.excluida ? 0 : v.fiscal)));
  const mes = await db.query(`
    SELECT "sedeId", sum(valor)::float8 AS saldo,
      coalesce(sum(valor) FILTER (WHERE tipo='REVERSION'),0)::float8 AS reversion,
      coalesce(sum(valor) FILTER (WHERE tipo='ABONO'),0)::float8 AS abono
    FROM "IvaMovimientosReservaOperativa" CROSS JOIN fechas
    WHERE fecha BETWEEN inicio AND hoy GROUP BY "sedeId" ORDER BY "sedeId" NULLS LAST
  `);
  assert.deepEqual(mes.rows, [
    { sedeId: 1, saldo: 356000, reversion: -19000, abono: -100000 },
    { sedeId: 2, saldo: 30.08, reversion: 0, abono: 0 },
    { sedeId: 3, saldo: 0, reversion: -1000, abono: 0 },
    { sedeId: null, saldo: -31000.15, reversion: 0, abono: 0 },
  ]);
  const acumulado = await db.query(`
    SELECT sum(valor)::float8 AS total,
      (sum(valor) FILTER (WHERE fecha < inicio))::float8 AS previo,
      (SELECT sum(saldo)::float8 FROM "IvaSaldoAcumulado") AS financiero
    FROM "IvaMovimientosReservaOperativa" CROSS JOIN fechas WHERE fecha <= hoy
  `);
  assert.deepEqual(acumulado.rows, [{ total: 333029.63, previo: 7999.70, financiero: 333029.63 }]);
});
