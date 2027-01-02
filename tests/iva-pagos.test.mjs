import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

const url = "https://qa.local/api/financiero";
const solicitud = (path, method, body) => new Request(url + path, {
  method, body: JSON.stringify(body), headers: { "content-type": "application/json" },
});

async function laboratorio(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Sede" (id int PRIMARY KEY);
    CREATE TABLE "Venta" (id int PRIMARY KEY);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY);
    CREATE TABLE "InventarioPrincipal" (id int, imei text, costo float8);
    CREATE TABLE "BodegaIphoneEquipo" (id int, imei text, costo float8);
    CREATE TABLE "InventarioSede" (id int, imei text, costo float8, "sedeId" int, "estadoActual" text);
    CREATE TABLE "GastoCartera" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede", valor float8 NOT NULL,
      observacion text, "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO "Sede" VALUES (1), (2);
    INSERT INTO "Venta" VALUES (1), (2);
    INSERT INTO "RegistroVendedorVenta" VALUES (1), (2);
    INSERT INTO "GastoCartera" ("sedeId",valor,observacion) VALUES (1, 3.01, 'Pago IVA #1');
  `);
  for (const script of ["apply-iva", "apply-iva-compras", "apply-iva-pagos", "apply-iva-pagos"]) {
    await db.exec(readFileSync(new URL(`../scripts/${script}.sql`, import.meta.url), "utf8"));
  }
  await db.exec(`
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
    SELECT id,id,id,'2020-01-01',1000+iva,1000,iva,10,'{"lineas":[{}]}','QA'
    FROM (VALUES (1,100.10), (2,200.20)) AS v(id,iva);
    INSERT INTO "IvaCompra" (origen,"origenId",imei,"fechaAdquisicion",tratamiento,proveedor,soporte,
      base,"ivaProveedor","ivaDescontable","usuarioId")
    VALUES ('PRINCIPAL',1,'123456789012345','2020-01-01','GRAVADA','QA','COMPRA',500,95,50.05,1);
  `);
  const acceso = { ok: true, user: admin, esAdmin: true };
  const sinMovimientos = { findMany: async () => [] };
  const prisma = origen => {
    const raw = (partes, ...valores) => origen.query(
      partes.reduce((texto, parte, i) => texto + (i ? "$" + i : "") + parte, ""), valores,
    );
    return {
      $transaction: (callback, opciones) => {
        if (opciones) assert.equal(opciones.isolationLevel, "ReadCommitted");
        return db.transaction(tx => callback(prisma(tx)));
      },
      $queryRaw: async (...args) => (await raw(...args)).rows,
      $executeRaw: async (...args) => (await raw(...args)).affectedRows,
      sede: {
        findFirst: async () => null,
        findUnique: async ({ where }) => (await origen.query('SELECT id FROM "Sede" WHERE id=$1', [where.id])).rows[0],
      },
      gastoCartera: {
        create: async ({ data }) => (await origen.query(
          'INSERT INTO "GastoCartera" (valor, "sedeId", observacion) VALUES ($1,$2,$3) RETURNING *',
          [data.valor, data.sedeId, data.observacion],
        )).rows[0],
        findMany: async ({ where }) => (await origen.query(
          'SELECT * FROM "GastoCartera" WHERE $1::int IS NULL OR "sedeId"=$1 ORDER BY id', [where.sedeId ?? null],
        )).rows,
      },
      venta: sinMovimientos, prestamoSede: sinMovimientos, inventarioSede: sinMovimientos,
      cajaMovimiento: sinMovimientos, abonoFinanciero: sinMovimientos,
    };
  };
  const { load } = modules(prisma(db), { mocks: {
    "next/server": { NextResponse: Response },
    "@/lib/financial-access": { requireFinancialAccess: async () => acceso },
    "@/lib/bodega-iphone-balance": { obtenerCobroIphoneParaBalance: async () => ({
      inventariosInternos: new Set(), porCobrar: 0, porPagar: 0,
    }) },
  } });
  const { POST } = load("app/api/financiero/iva/cartera/route.ts");
  const { GET } = load("app/api/financiero/route.ts");
  const cartera = load("app/api/financiero/cartera/route.ts");
  const { calcularBalanceFinanciero } = load("lib/financial-dashboard-view.ts");
  const abonar = async datos => {
    const respuesta = await POST(solicitud("/iva/cartera", "POST", datos));
    return { status: respuesta.status, ...await respuesta.json() };
  };
  const resumen = async sede => {
    const respuesta = await GET(new Request(url + (sede ? "?sedeId=" + sede : "")));
    assert.equal(respuesta.status, 200);
    const { resumen: datos } = await respuesta.json();
    return { ...datos, ...calcularBalanceFinanciero(datos) };
  };
  return { db, acceso, abonar, cartera, resumen };
}

test("abono IVA parcial y global se reclasifica una vez sin alterar el balance, la utilidad ni la caja", async t => {
  const { db, acceso, abonar, cartera, resumen } = await laboratorio(t);
  const antes = await resumen();
  assert.equal(antes.ivaEstimadoPorPagar, 250.25);
  const intento = { requestId: randomUUID(), sedeId: 2, importe: 40.05, soporte: "P-1", motivo: "QA" };
  const dos = await Promise.all([abonar(intento), abonar(intento)]);
  assert.deepEqual(dos.map(r => r.replayed).sort(), [false, true]);
  assert.deepEqual(dos[0].items, dos[1].items);
  assert.equal((await abonar({ ...intento, importe: 1 })).codigo, "IDEMPOTENCIA_CONFLICTO");
  assert.equal((await abonar({ ...intento, requestId: randomUUID(), soporte: " p-1 " })).codigo, "SOPORTE_DUPLICADO");
  const parcial = await resumen();
  assert.equal(parcial.ivaEstimadoPorPagar, 210.20);
  assert.equal(parcial.totalGastosCartera, 43.06);
  assert.equal((await resumen(1)).ivaEstimadoPorPagar, 100.10);
  assert.equal((await resumen(2)).ivaEstimadoPorPagar, 160.15);
  assert.equal((await abonar({ requestId: randomUUID(), sedeId: 1, importe: 100.11 })).codigo, "SALDO_INSUFICIENTE");
  assert.equal((await abonar({ requestId: randomUUID(), sedeId: null, importe: 210.21 })).codigo, "SALDO_INSUFICIENTE");
  const final = await abonar({ requestId: randomUUID(), sedeId: null, importe: 210.20 });
  assert.deepEqual(final.items.map(i => [i.sedeId, i.valor]), [[1, 100.10], [2, 110.10]]);
  const despues = await resumen();
  assert.equal(despues.ivaEstimadoPorPagar, 0);
  assert.equal(despues.totalGastosCartera, 253.26);
  assert.equal((await resumen(2)).ivaDisponibleParaAbono, 0);
  for (const datos of [parcial, despues]) {
    assert.equal(datos.resultadoNeto.toFixed(2), antes.resultadoNeto.toFixed(2));
    assert.equal(datos.cajaDisponible, antes.cajaDisponible);
  }
  assert.equal((await abonar(intento)).replayed, true);
  assert.equal((await db.query('SELECT sum(utilidad)::float8 AS total FROM "VentaFiscal"')).rows[0].total, 20);
  const listado = await (await cartera.GET(new Request(url + "/cartera"))).json();
  assert.equal(listado.items.length, 4);
  assert.equal(listado.items[0].esPagoIva, undefined); // Observación igual, pero sin vínculo.
  assert.ok(listado.items.slice(1).every(gasto => gasto.esPagoIva));
  for (const metodo of ["PATCH", "DELETE"]) {
    const respuesta = await cartera[metodo](solicitud("/cartera", metodo, { ...final.items[0], valor: 2 }));
    assert.equal(respuesta.status, 409);
    assert.equal((await respuesta.json()).codigo, "PAGO_IVA_PROTEGIDO");
  }
  for (const sql of ['UPDATE "GastoCartera" SET valor=2 WHERE id=2', 'DELETE FROM "GastoCartera" WHERE id=2',
    'DELETE FROM "IvaPagoCartera"', 'UPDATE "IvaPago" SET importe=1']) {
    await assert.rejects(db.exec(sql), /vinculado|inmutable/);
  }
  await db.exec('UPDATE "GastoCartera" SET valor=4 WHERE id=1');
  acceso.user = { ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" };
  assert.equal((await abonar(intento)).status, 403);
  assert.ok(!("ivaDisponibleParaAbono" in await resumen()));
});

test("abono IVA valida alcance e importe, revierte errores y limita intentos distintos al saldo real", async t => {
  const { db, acceso, abonar, resumen } = await laboratorio(t);
  const intento = { requestId: randomUUID(), importe: 250.25 };
  for (const perfilTipo of ["SUPERVISOR_TIENDA", "VENDEDOR", "FACTURADOR", "AUDITOR"]) {
    acceso.user = { ...admin, perfilTipo };
    assert.equal((await abonar(intento)).status, 403);
  }
  acceso.user = admin;
  for (const cambios of [{ requestId: "sin clave" }, { importe: "1" }, { importe: -1 }, { importe: 1.001 },
    { importe: 0 }, { sedeId: 0 }, { sedeId: 1.5 }, { motivo: "x".repeat(251) }, { soporte: true }]) {
    assert.equal((await abonar({ ...intento, ...cambios })).status, 400);
  }
  assert.equal((await abonar({ ...intento, sedeId: 99 })).status, 404);
  await assert.rejects(db.query(
    'INSERT INTO "IvaPago" ("requestId","usuarioId",importe) VALUES ($1,1,100)', [intento.requestId],
  ), /no coinciden/);
  await db.exec('ALTER TABLE "GastoCartera" ADD CONSTRAINT fallo_qa CHECK ("sedeId" <> 2)');
  t.mock.method(console, "error", () => {});
  assert.equal((await abonar(intento)).status, 500);
  assert.equal((await resumen()).totalGastosCartera, 3.01);
  assert.equal((await resumen()).ivaEstimadoPorPagar, 250.25);
  await db.exec('ALTER TABLE "GastoCartera" DROP CONSTRAINT fallo_qa');
  const dos = await Promise.all([abonar(intento), abonar({ ...intento, requestId: randomUUID() })]);
  assert.deepEqual(dos.map(pago => pago.status).sort(), [200, 409]);
  assert.equal((await resumen()).totalGastosCartera, 253.26);
  assert.equal((await resumen()).ivaEstimadoPorPagar, 0);
});
