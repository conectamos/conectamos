import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "./invoice-payments-test-helpers.mjs";

const {load} = modules({});
const {liquidarVenta, motivoPausaFactura, motivoPausaLoteInventario, motivoPausaVenta} = load("lib/iva.ts");
const {validarCompraEquipo} = load("lib/iva-compras.ts");
const regla = { id: 5, categoria: "TELEFONIA", tratamiento: "GRAVADO", porcentaje: 19 };
const venta = { precioFinal: 1700000, descripcion: "Móvil QA", descuento: 0, servicio: 0,
  detalleServicio: "", costoBruto: 1190000, comision: 10000, salida: 5000,
  pagos: [{ tipo: "EFECTIVO", valor: 1700000 }], financieras: [{valorBruto:0, valorNeto:0}] };

test("una compra con IVA solo reduce el costo por el valor recuperable y la pausa no reduce el IVA generado", () => {
  for (const [recuperacion, ivaDescontable, utilidad] of [
    ["NINGUNA", 0, 223571.43], ["PARCIAL", 90000, 313571.43], ["TOTAL", 190000, 413571.43],
  ]) {
    const compra = validarCompraEquipo({ fechaAdquisicion: "2026-12-01", tratamiento:"GRAVADA",
      conIva: true, soporte:"QA", ivaProveedor:190000, recuperacion, ivaDescontable }, venta.costoBruto);
    const f = liquidarVenta({...venta, costoContable: compra.costoContable}, regla);
    assert.deepEqual([f.iva, f.neto, f.utilidad], [271428.57, 1428571.43, utilidad]);
    assert.equal(f.contado, true);
    assert.match(f.pausaFacturacion, /contado/);
  }
});

test("ventas a crédito hasta $2.500.000 y lotes independientes hasta $2.000.000 conservan límites distintos", () => {
  for (const total of [2000000.01, 2100000, 2499999.99, 2500000]) {
    assert.equal(motivoPausaFactura(total, false), null);
    assert.equal(motivoPausaLoteInventario(total), "Total superior a $2.000.000");
  }
  assert.equal(motivoPausaLoteInventario(2000000), null);
  assert.equal(motivoPausaFactura(2500000.01, false), "Total superior a $2.500.000");
  assert.equal(motivoPausaFactura(2500000, true), "Venta de contado");
  assert.equal(motivoPausaFactura(2500001, true), "Venta de contado · Total superior a $2.500.000");
});

test("la pausa histórica se conserva aunque el precio se admita en una venta nueva", () => {
  const previa = {total:2100000, contado:false, pausaFacturacion:"Total superior a $2.000.000"};
  assert.equal(motivoPausaVenta(previa, "PAYJOY"), previa.pausaFacturacion);
  assert.equal(motivoPausaVenta({...previa, pausaFacturacion:null}, "PAYJOY"), null);
});

test("el límite evalúa el precio con servicio y dos créditos, no el neto ni un pago aislado", () => {
  const f = liquidarVenta({...venta, precioFinal: 2500001, servicio: 1, detalleServicio: "Soporte",
    costoContable: 1000000, financieras: [{valorBruto:500001, valorNeto:500001}, {valorBruto:300000, valorNeto:250000}]},
    regla, {...regla, categoria: "SERVICIO", id: 6});
  assert.equal(f.lineas.length, 2);
  assert.equal(f.contado, false);
  assert.match(f.pausaFacturacion, /superior/);
  assert.equal(f.lineas[0].total, 2500000);
  assert.ok(f.neto < 2500000);
});

test("PostgreSQL local omite las pausadas antes del límite de lote, muestra el motivo y bloquea la asignación manual", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY, "ventaIdRelacionada" int, "eliminadoEn" timestamp,
      "numeroFactura" text, "siigoInvoiceId" text, "siigoCreditNoteId" text, "siigoOmitidaPorPausa" boolean,
      "estadoFacturacion" text, "siigoInvoiceError" text, "plataformaCredito" text,
      "estadoVentaRegistro" text NOT NULL DEFAULT 'CONVERTIDO_EN_VENTA');
    CREATE TABLE "VentaFiscal" ("ventaId" int PRIMARY KEY, "registroId" int, total numeric, detalle jsonb);
    CREATE TABLE "ReversionFiscal" ("ventaId" int PRIMARY KEY);
    CREATE TABLE "Venta" (id int PRIMARY KEY, "inventarioSedeId" int);
    CREATE TABLE "InventarioSede" (id int PRIMARY KEY, referencia text, "tipoProducto" text, origen text);
    INSERT INTO "Venta" SELECT i,i FROM generate_series(1,14) i;
    INSERT INTO "InventarioSede" SELECT i,'SAMSUNG A37','TELEFONIA','PRINCIPAL' FROM generate_series(1,14) i;
    UPDATE "InventarioSede" SET referencia='IPHONE13 128GB',origen='TRASLADO' WHERE id IN (12,14);
    INSERT INTO "RegistroVendedorVenta" (id, "ventaIdRelacionada", "siigoOmitidaPorPausa", "estadoFacturacion")
      SELECT i,i,i=4,'PENDIENTE' FROM generate_series(1,14) i;
    UPDATE "RegistroVendedorVenta" SET "plataformaCredito" = ' contado claro ' WHERE id IN (3, 5);
    UPDATE "RegistroVendedorVenta" SET "estadoVentaRegistro" = 'ANULADA' WHERE id=9;
    UPDATE "RegistroVendedorVenta" SET "estadoVentaRegistro" = 'ELIMINANDO' WHERE id=10;
    INSERT INTO "VentaFiscal" VALUES
      (1,1,1999999,'{"pausaFacturacion":"Venta de contado","contado":true,"lineas":[]}'),
      (2,2,2500000.01,'{"lineas":[]}'),
      (3,3,1700000,'{"lineas":[]}'),
      (4,4,1900000,'{"lineas":[]}'),
      (5,5,2500000,'{"pausaFacturacion":null,"contado":false,"lineas":[]}'),
      (7,7,2100000,'{"pausaFacturacion":"Total superior a $2.000.000","contado":false,"lineas":[]}'),
      (8,8,2100000,'{"pausaFacturacion":null,"contado":false,"lineas":[]}'),
      (9,9,1700000,'{"pausaFacturacion":null,"contado":false,"lineas":[]}'),
      (10,10,1700000,'{"pausaFacturacion":null,"contado":false,"lineas":[]}'),
      (11,11,1700000,'{"pausaFacturacion":"Venta de iPhone","contado":false,"lineas":[]}'),
      (12,12,1700000,'{"ventaId":12,"registroId":12,"total":1700000,"contado":false,"lineas":[]}'),
      (13,13,1700000,'{"ventaId":13,"registroId":13,"total":1700000,"esIphone":false,"contado":false,"lineas":[]}'),
      (14,14,1700000,'{"ventaId":14,"registroId":14,"total":1700000,"esIphone":true,"contado":false,"lineas":[]}');
  `);
  const historicos = (await db.query('SELECT "ventaId",detalle FROM "VentaFiscal" ORDER BY "ventaId"')).rows;
  const elegidas = [];
  const prisma = {
    $queryRaw: async (sql, ...values) => (await db.query(
      sql.reduce((s, fragmento, i) => s + (i ? "$" + i : "") + fragmento, ""), values)).rows,
    registroVendedorVenta: {
      findFirst: async ({where}) => ({id:where.id, ventaIdRelacionada:where.id}),
      findMany: async ({where}) => {
        if (!where.id) return [{id:1}, {id:6}, {id:2}, {id:7}, {id:8}, {id:11}, {id:12}, {id:14}];
        elegidas.push(...where.id.in);
        return [];
      },
    },
  };
  class NextResponse extends Response {
    static json(data, opts) { return Response.json(data, opts); }
  }
  const rutas = modules(prisma, {mocks:{
    "next/server": {NextResponse},
    "@/lib/vendor-profile-schema": {ensureVendorProfilesSchema:async () => {}},
    "@/lib/vendor-sale-records": {normalizarTextoCorto: s => s.trim()},
    "@/lib/ventas-personal": {}, "@/lib/vendor-sale-inventory": {},
    "@/lib/siigo": {
      getSiigoErrorMessage: error => error.message,
      getSiigoErrorStatus: () => 500,
    }, "@/lib/siigo-fiscal": {},
    "@/lib/siigo-sales-billing": {leerFacturacionVentasSiigo: async () => true},
  }});
  const siigo = rutas.load("app/api/facturador/siigo/route.ts");
  const registros = rutas.load("app/api/facturador/registros/route.ts");
  const lote = await siigo.POST({json: async () => ({modo:"FACTURAR_PENDIENTES", limit:1})});
  assert.equal(lote.status, 200, JSON.stringify(await lote.clone().json()));
  assert.deepEqual(elegidas, [5]);
  elegidas.length = 0;
  await siigo.POST({json: async () => ({modo:"FACTURAR_PENDIENTES", limit:20})});
  assert.deepEqual(elegidas, [5,8,13]);
  elegidas.length = 0;
  await siigo.POST({json: async () => ({modo:"FACTURAR_PENDIENTES", limit:3})});
  assert.deepEqual(elegidas, [5,8,13], "los iPhone legacy no consumen el límite del lote");
  const listado = await (await registros.GET()).json();
  assert.equal(listado.registros[0].pausaFacturacion, "Venta de contado");
  assert.equal(listado.registros[1].fiscal, null);
  assert.equal(listado.registros[2].pausaFacturacion, "Total superior a $2.500.000");
  assert.equal(listado.registros[3].pausaFacturacion, "Total superior a $2.000.000");
  assert.equal(listado.registros[4].pausaFacturacion, null);
  assert.equal(listado.registros[5].pausaFacturacion, "Venta de iPhone");
  assert.equal(listado.registros[6].pausaFacturacion, "Venta de iPhone");
  assert.equal(listado.registros[7].pausaFacturacion, "Venta de iPhone");
  for (const id of [2,7]) {
    const asignar = await registros.PATCH({json: async () => ({id, numeroFactura:"QA1"})});
    assert.equal(asignar.status, 409);
    assert.match((await asignar.json()).error, /superior/);
  }
  const intento = await registros.PATCH({json: async () => ({id: 1, numeroFactura: "QA1"})});
  assert.equal(intento.status, 409);
  assert.match((await intento.json()).error, /contado/);
  const iphone = await registros.PATCH({json: async () => ({id:11, numeroFactura:"QA1"})});
  assert.equal(iphone.status, 409);
  assert.match((await iphone.json()).error, /iPhone/i);
  for (const id of [12,14]) {
    const asignar = await registros.PATCH({json: async () => ({id, numeroFactura:"QA1"})});
    assert.equal(asignar.status, 409);
    assert.match((await asignar.json()).error, /iPhone/i);
    const emitir = await siigo.POST({json: async () => ({id})});
    assert.equal(emitir.status, 409);
    assert.match((await emitir.json()).error, /iPhone/i);
  }
  assert.deepEqual((await db.query('SELECT "ventaId",detalle FROM "VentaFiscal" ORDER BY "ventaId"')).rows, historicos,
    "mostrar o bloquear una emisión pendiente no modifica el snapshot histórico");
});
