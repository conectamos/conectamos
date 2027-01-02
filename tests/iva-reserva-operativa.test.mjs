import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

const script = nombre => readFileSync(new URL(`../scripts/${nombre}.sql`, import.meta.url), "utf8");
const reserva = script("apply-iva-reserva-operativa");

async function preparar(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    SET TIME ZONE 'Pacific/Kiritimati';
    CREATE TABLE "Sede" (id int PRIMARY KEY);
    CREATE TABLE "Venta" (id int PRIMARY KEY, "inventarioSedeId" int, descripcion text);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY, "plataformaCredito" text);
    CREATE TABLE "InventarioPrincipal" (id int, imei text, costo float8);
    CREATE TABLE "BodegaIphoneEquipo" (id int, imei text, costo float8);
    CREATE TABLE "InventarioSede" (id int PRIMARY KEY, referencia text, origen text, "tipoProducto" text,
      imei text, costo float8, "sedeId" int, "estadoActual" text);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede", valor float8, observacion text);
    INSERT INTO "Sede" SELECT generate_series(1,100);
  `);
  for (const nombre of ["apply-iva", "apply-iva-compras", "apply-iva-pagos"]) await db.exec(script(nombre));
  return db;
}

test("la reserva conserva ventas financiadas sin factura, compras y abonos previos sin reescribir hechos fiscales", async t => {
  const db = await preparar(t);
  await db.exec(`
    INSERT INTO "InventarioSede" (id,referencia,origen,"tipoProducto") VALUES
      (1,'SAMSUNG A37','PRINCIPAL','TELEFONIA'), (2,'IPHONE 14','PRINCIPAL','TELEFONIA');
    INSERT INTO "Venta" SELECT id, CASE WHEN id=7 THEN NULL WHEN id=6 THEN 2 ELSE 1 END,
      'iPhone escrito por el vendedor' FROM generate_series(1,12) AS id;
    INSERT INTO "RegistroVendedorVenta" SELECT id, CASE WHEN id IN (4,6) THEN ' contado libres ' ELSE 'ADDI' END FROM "Venta";
    CREATE TEMP VIEW corte AS SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date AS hoy;
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
    SELECT id,id,sede,CASE WHEN id=8 THEN DATE '2026-12-31' WHEN id=9 THEN hoy+1 ELSE DATE '2027-01-01' END,
      2500000+iva,2500000,iva,50000,'{"lineas":[{}]}'::jsonb || flags::jsonb,'QA'
    FROM corte CROSS JOIN (VALUES
      (1,1,475000,'{"contado":false,"esIphone":false,"pausaFacturacion":"Total superior a $2.500.000","facturacion":{"iva":100}}'),
      (2,1,19000,'{"contado":true,"esIphone":false}'),
      (3,2,38000,'{"contado":false,"esIphone":true}'),
      (4,1,57000,'{}'),
      (5,1,76000,'{"ajusteUtilidad":{"motivo":"IPHONE"}}'),
      (6,1,19,'{"contado":false,"esIphone":false,"ajusteUtilidad":{"motivo":"CONTADO_IPHONE"}}'),
      (7,1,3.01,'{}'),
      (8,1,50,'{"contado":true}'),
      (9,1,9999,'{}'),
      (10,1,100,'{}'),
      (11,1,1900,'{}'),
      (12,1,77,'{"ajusteUtilidad":{"motivo":"CONTADO"}}')
    ) AS v(id,sede,iva,flags);
    INSERT INTO "ReversionFiscal" ("ventaId",fecha,autor,motivo)
    SELECT 10,hoy,'QA','actual' FROM corte UNION ALL SELECT 11,hoy+1,'QA','posterior' FROM corte;
    INSERT INTO "IvaCompra" (origen,"origenId",imei,"sedeId","fechaAdquisicion",tratamiento,proveedor,soporte,
      base,"ivaProveedor","ivaDescontable","usuarioId") VALUES
      ('SEDE',1,'123456789012345',1,'2027-01-01','GRAVADA','QA','F1',100000,19000,1000,7),
      ('PRINCIPAL',2,'123456789012346',NULL,'2027-01-01','GRAVADA','QA','F2',100000,19000,19000,7);
    BEGIN;
    INSERT INTO "GastoCartera" ("sedeId",valor) VALUES (1,375000),(2,25);
    INSERT INTO "IvaPago" ("requestId","usuarioId",importe)
      VALUES ('0abc3b2d-9910-45d9-823c-afe61a377091',7,375025);
    INSERT INTO "IvaPagoCartera" ("pagoId","sedeId","gastoId",valor) VALUES (1,1,1,375000),(1,2,2,25);
    COMMIT;
  `);
  const historico = async () => {
    const datos = {};
    for (const tabla of ["Venta", "VentaFiscal", "ReversionFiscal", "IvaCompra", "IvaPago", "IvaPagoCartera", "GastoCartera"]) {
      datos[tabla] = (await db.query(`SELECT * FROM "${tabla}" ORDER BY 1,2`)).rows;
    }
    return datos;
  };
  const antes = await historico();
  await db.exec(reserva);
  await db.exec(reserva);
  assert.deepEqual(await historico(), antes);
  const saldos = await db.query('SELECT "sedeId", saldo::text FROM "IvaSaldoAcumulado" ORDER BY "sedeId" NULLS LAST');
  assert.deepEqual(saldos.rows, [
    { sedeId: 1, saldo: "100972.01" }, { sedeId: 2, saldo: "-25.00" }, { sedeId: null, saldo: "-19000.00" },
  ]);
  const vacio = { findMany: async () => [] };
  const adaptador = cliente => ({
    $queryRaw: async (partes, ...valores) => (await cliente.query(
      partes.reduce((q, parte, i) => q + (i ? "$" + i : "") + parte, ""), valores,
    )).rows,
    $transaction: fn => db.transaction(tx => fn(adaptador(tx))),
    sede: { findFirst: async () => null },
    venta: vacio, cajaMovimiento: vacio, prestamoSede: vacio, abonoFinanciero: vacio, inventarioSede: vacio,
  });
  const { load } = modules(adaptador(db), { mocks: {
    "next/server": { NextResponse: Response },
    "@/lib/financial-access": { requireFinancialAccess: async () => ({ ok: true, user: admin, esAdmin: true }) },
    "@/lib/bodega-iphone-balance": { obtenerCobroIphoneParaBalance: async () => ({
      inventariosInternos: new Set(), porCobrar: 0, porPagar: 0,
    }) },
  } });
  const { GET } = load("app/api/financiero/route.ts");
  const { POST } = load("app/api/financiero/iva/cartera/route.ts");
  const url = "https://qa.local/api/financiero";
  const panel = async query => (await (await GET(new Request(url + query))).json()).resumen;
  const global = await panel("");
  assert.equal(global.ivaEstimadoPorPagar, 81947.01);
  assert.equal(global.totalGastosCartera, 375025);
  assert.equal((await panel("?sedeId=1")).ivaDisponibleParaAbono, 81947.01);
  assert.equal((await panel("?sedeId=2")).ivaSaldoAFavor, 25);
  const registrar = datos => POST(new Request(url + "/iva/cartera", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(datos),
  }));
  const exceso = await registrar({ requestId: "4abc3b2d-9910-45d9-823c-afe61a377091", importe: 81947.02 });
  assert.equal(exceso.status, 409);
  assert.equal((await exceso.json()).codigo, "SALDO_INSUFICIENTE");
  const previo = await registrar({ requestId: "0abc3b2d-9910-45d9-823c-afe61a377091", importe: 375025 });
  assert.equal((await previo.json()).replayed, true);
  assert.deepEqual(await historico(), antes);
});

test("la clasificación de iPhone antiguo por inventario coincide con la del servidor", async t => {
  const db = await preparar(t);
  const { esIphoneParaUtilidad } = modules({}).load("lib/iva-utilidad-equipo.ts");
  const codigo = readFileSync(new URL("../lib/iva-utilidad-equipo.ts", import.meta.url), "utf8");
  for (const nombre of ["OTRO_PRODUCTO", "OTRO_TELEFONO", "MODELO_IPHONE"]) {
    const patron = codigo.match(new RegExp(`const ${nombre} = /(.*)/;`))[1].replaceAll("\\b", "\\y");
    assert.ok(reserva.includes(`$rx$${patron}$rx$`), "Actualizar el patrón SQL de " + nombre);
  }
  const referencias = ["IPHONE 13 128GB NUEVO", "APPLE IPHONE 14 PRO MAX", "IPHONE13", "IPHONE13PROMAX",
    "IPHONE13128GB", "IPHONE XR", "IPHONE XSMAX 256GB", "IPHONE SE3", "  ｉＰｈｏｎｅ  16  PRO  ",
    "16 PRO MAX DE EXHIBICIÓN", "13 PRO MAX 256GB", "SAMSUNG A37", "SAMSUNGA37", "MOTO G85",
    "INFINIXNOTE17", "GOOGLE PIXEL 9", "PROVEEDOR IPHONE ANGIE", "IPHONE13CASE", "IPHONE13PROTECTOR",
    "FUNDA IPHONE 13", "IPHONE 13 CASE", "APPLE IPAD PRO", "MACBOOKM1", "APPLE WATCH", "TABLET IPHONE 13",
    "IPHONE-13 128GB", "APPLE 13", "IPHONE XS MAX", "IPHONE SE", "CABLE APPLE IPHONE 14", null];
  const equipos = referencias.flatMap(referencia => ["TRASLADO", "BODEGA_IPHONE"].map(origen =>
    ({ referencia, origen, tipoProducto: "TELEFONIA" })));
  equipos.push({ referencia: "IPHONE 13", origen: "BODEGA_IPHONE", tipoProducto: "ELECTRODOMESTICO" });
  await db.query(`
    INSERT INTO "InventarioSede" (id,referencia,origen,"tipoProducto")
    SELECT id, ficha->>'referencia', ficha->>'origen', ficha->>'tipoProducto'
    FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS equipos(ficha,id)
  `, [JSON.stringify(equipos)]);
  await db.exec(`
    INSERT INTO "Venta" SELECT id,id,'texto libre' FROM "InventarioSede";
    INSERT INTO "RegistroVendedorVenta" SELECT id,'FINANCIERA' FROM "Venta";
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
    SELECT id,id,id,'2027-01-01',119,100,19,1,'{"lineas":[{}]}','QA' FROM "Venta";
    ${reserva}
  `);
  const saldos = new Map((await db.query('SELECT "sedeId", saldo::float8 FROM "IvaSaldoAcumulado"'))
    .rows.map(fila => [fila.sedeId, fila.saldo]));
  equipos.forEach((equipo, indice) => {
    assert.equal(saldos.get(indice + 1) ?? 0, esIphoneParaUtilidad(equipo) ? 0 : 19, JSON.stringify(equipo));
  });
});
