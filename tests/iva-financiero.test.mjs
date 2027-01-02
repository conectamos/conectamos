import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

test("GET financiero acumula el IVA al día de Bogotá, asigna la compra al origen y el stock a su ubicación", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Sede" (id int PRIMARY KEY);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede", valor float8);
    CREATE TABLE "Venta" (id int PRIMARY KEY);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY);
    CREATE TABLE "InventarioPrincipal" (id int, imei text, costo float8);
    CREATE TABLE "BodegaIphoneEquipo" (id int, imei text, costo float8);
    CREATE TABLE "InventarioSede" (id int PRIMARY KEY, imei text, costo float8,
      "sedeId" int, "estadoActual" text, "estadoFinanciero" text);
    INSERT INTO "Sede" VALUES (1), (2);
    INSERT INTO "Venta" SELECT generate_series(1,5);
    INSERT INTO "RegistroVendedorVenta" SELECT id FROM "Venta";
  `);
  for (const script of ["apply-iva", "apply-iva-compras", "apply-iva-pagos"]) {
    await db.exec(readFileSync(new URL(`../scripts/${script}.sql`, import.meta.url), "utf8"));
  }
  await db.exec(`
    SET TIME ZONE 'Pacific/Kiritimati';
    CREATE TEMP VIEW corte AS SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date AS hoy;
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
    SELECT id,id,sede,hoy+dias,1000+iva,1000,iva,20,'{"lineas":[{}]}','QA'
    FROM corte CROSS JOIN (VALUES (1,1,-80,58.14), (2,1,-30,9.33), (3,1,0,5.02),
      (4,2,0,11.07), (5,2,1,99.99)) AS v(id,sede,dias,iva);
    INSERT INTO "ReversionFiscal" ("ventaId",fecha,autor,motivo)
    SELECT 2,hoy,'QA','reversión' FROM corte UNION ALL SELECT 3,hoy+1,'QA','futura' FROM corte;
    INSERT INTO "IvaCompra" (id,origen,"origenId",imei,"sedeId","fechaAdquisicion",tratamiento,
      proveedor,soporte,base,"ivaProveedor","ivaDescontable","usuarioId")
    SELECT id,origen,id,repeat(id::text,15),sede,hoy-60,'GRAVADA','QA','F1',base,iva,descontable,1
    FROM corte CROSS JOIN (VALUES
      (1,'SEDE',1,100,19,19), (2,'PRINCIPAL',NULL,200,38,38),
      (3,'SEDE',2,100,19,13.57), (4,'SEDE',2,100,19,0)
    ) AS c(id,origen,sede,base,iva,descontable);
    INSERT INTO "InventarioSede" VALUES
      (1,repeat('1',15),119,1,'TRASLADO','PAGO',1),
      (2,repeat('1',15),119,2,'BODEGA','DEUDA',1),
      (3,repeat('2',15),238,1,'BODEGA','DEUDA',2),
      (4,repeat('3',15),119,2,'VENDIDO','PAGO',3),
      (5,repeat('4',15),119,2,'BODEGA','PAGO',4),
      (6,repeat('5',15),300,1,'BODEGA','PAGO',NULL);
    SET default_transaction_read_only = on;
  `);
  let acceso = { ok: true, user: admin, esAdmin: true };
  let consultas = 0;
  const vacio = { findMany: async () => [] };
  const { load } = modules({
    sede: { findFirst: async () => null },
    venta: vacio, prestamoSede: vacio, gastoCartera: vacio, abonoFinanciero: vacio, cajaMovimiento: vacio,
    inventarioSede: {
      findMany: async ({ where }) => (await db.query(
        'SELECT * FROM "InventarioSede" WHERE $1::int IS NULL OR "sedeId" = $1', [where.sedeId ?? null],
      )).rows,
    },
    async $queryRaw(partes, ...valores) {
      consultas++;
      const sql = partes.reduce((q, fragmento, idx) => q + (idx ? "$" + idx : "") + fragmento, "");
      return (await db.query(sql, valores)).rows;
    },
  }, { mocks: {
    "next/server": { NextResponse: Response },
    "@/lib/financial-access": { requireFinancialAccess: async () => acceso },
    "@/lib/bodega-iphone-balance": { obtenerCobroIphoneParaBalance: async () => ({
      inventariosInternos: new Set(), porCobrar: 0, porPagar: 0,
    }) },
  } });
  const { GET } = load("app/api/financiero/route.ts");
  const solicitar = sede => GET(new Request(`https://qa.local/api/financiero?period=1999-01&sedeId=${sede}`));
  const resumen = async sede => {
    const respuesta = await solicitar(sede);
    assert.equal(respuesta.status, 200);
    return (await respuesta.json()).resumen;
  };
  const global = await resumen("");
  assert.equal(global.ivaEstimadoPorPagar, 3.66);
  assert.equal(global.ivaDisponibleParaAbono, 3.66);
  assert.equal(global.ivaSaldoAFavor, 0);
  assert.equal(global.valorBodega, 719);
  assert.equal(global.deudaEquipos, 357);
  assert.equal(global.cajaDisponible, 0);
  const norte = await resumen("1");
  assert.equal(norte.ivaEstimadoPorPagar, 44.16);
  assert.equal(norte.ivaDisponibleParaAbono, 3.66);
  assert.equal(norte.valorBodega, 500);
  assert.equal(norte.deudaEquipos, 238);
  const sur = await resumen("2");
  assert.equal(sur.ivaEstimadoPorPagar, 0);
  assert.equal(sur.ivaDisponibleParaAbono, 0);
  assert.equal(sur.ivaSaldoAFavor, 2.5);
  assert.equal(sur.cajaDisponible, 0);
  assert.equal(sur.valorBodega, 219);
  assert.equal(sur.deudaEquipos, 119);
  acceso = { ok: true, esAdmin: false, user: { sedeId: 2, rolNombre: "SUPERVISOR" } };
  const restringido = await resumen("1");
  assert.ok(!("ivaDisponibleParaAbono" in restringido));
  assert.deepEqual({ ...restringido, ivaDisponibleParaAbono: 0 }, sur);
  acceso = { ok: false, response: Response.json({}, { status: 403 }) };
  assert.equal((await solicitar("1")).status, 403);
  assert.equal(consultas, 4);
});
