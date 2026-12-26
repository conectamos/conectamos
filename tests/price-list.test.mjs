import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

const migration = readFileSync(new URL("../scripts/apply-cierre-schema.sql", import.meta.url), "utf8");
const vendor = { ...admin, rolNombre: "USUARIO", perfilTipo: "VENDEDOR" };
const auditor = { ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" };

async function database(t, legacy = true) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE TABLE "Venta" (id INTEGER PRIMARY KEY); CREATE TABLE "RegistroVendedorVenta" (id INTEGER PRIMARY KEY, "ventaIdRelacionada" INTEGER);');
  if (legacy) {
    await db.exec(`
      CREATE TABLE "ListaPrecio" (
        "id" SERIAL PRIMARY KEY, "marca" TEXT NOT NULL, "referencia" TEXT NOT NULL,
        "precio" DOUBLE PRECISION NOT NULL DEFAULT 0, "comisionVendedor" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO "ListaPrecio" (marca, referencia, precio, "comisionVendedor", "createdAt", "updatedAt")
      VALUES ('ZTE', 'ZTE QA', 1300000, 50000, '2026-12-01 15:00:00', '2026-12-02 15:00:00'),
             ('Honor', 'Honor QA', 700000, 0, '2026-12-01 15:00:00', '2026-12-02 15:00:00');
    `);
  }
  await db.exec(migration);
  const statements = [];
  const prisma = {
    $executeRawUnsafe: async (sql, ...params) => {
      statements.push(sql);
      return (await db.query(sql, params)).affectedRows ?? 0;
    },
    $queryRawUnsafe: async (sql, ...params) => {
      statements.push(sql);
      return (await db.query(sql, params)).rows;
    },
  };
  function api(session = admin) {
    return modules(prisma, {
      session, mocks: { "next/server": { NextResponse: Response } },
    }).load("app/api/lista-precios/route.ts");
  }
  return { db, api, statements };
}

function request(method, body, id) {
  const url = `https://conectamos.test/api/lista-precios${id ? `?id=${id}` : ""}`;
  return new Request(url, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
}

async function successful(response) {
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

function find(items, referencia) {
  const item = items.find((row) => row.referencia === referencia);
  assert.ok(item, referencia);
  assert.ok(!Object.hasOwn(item, "comisionVendedor"));
  return item;
}

test("la migración conserva las referencias y el precio anterior como financiado, con contado pendiente", async (t) => {
  const { db, api } = await database(t);
  const installed = (await db.query('SELECT precio, "precioContado", "comisionVendedor", "updatedAt"::text FROM "ListaPrecio" ORDER BY id')).rows;
  assert.deepEqual(installed, [
    { precio: 1300000, precioContado: null, comisionVendedor: 50000, updatedAt: "2026-12-02 15:00:00" },
    { precio: 700000, precioContado: null, comisionVendedor: 0, updatedAt: "2026-12-02 15:00:00" },
  ]);
  await db.exec(migration);
  assert.deepEqual((await db.query('SELECT precio, "precioContado", "comisionVendedor", "updatedAt"::text FROM "ListaPrecio" ORDER BY id')).rows, installed);
  const response = await successful(await api(vendor).GET());
  assert.deepEqual(response.items.map((item) => item.marca), ["ZTE", "Honor"]);
  assert.equal(response.puedeGestionar, false);
  assert.equal(response.puedeEliminar, false);
  const price = find(response.items, "ZTE QA");
  assert.equal(price.precioFinanciado, 1300000);
  assert.equal(price.precio, 1300000);
  assert.equal(price.precioContado, null);
});

test("altas y ediciones guardan los dos importes, distinguen cero de pendiente y admiten un cliente anterior", async (t) => {
  const { db, api } = await database(t);
  const route = api();
  const info = { marca: "  Motorola  ", referencia: " MOTO QA " };
  const created = await successful(await route.POST(request("POST", { ...info, precioFinanciado: "$ 900.000", precioContado: "700.000" })));
  assert.deepEqual(created.items.map((row) => row.precioFinanciado), [1300000, 900000, 700000]);
  const item = find(created.items, "MOTO QA");
  assert.equal(item.precioFinanciado, 900000);
  assert.equal(item.precioContado, 700000);
  const update = { id: item.id, marca: item.marca, referencia: item.referencia };
  const oldEdit = await successful(await route.PATCH(request("PATCH", { ...update, precio: "1450000", comisionVendedor: 40000 })));
  assert.deepEqual(oldEdit.items.map((row) => row.precioFinanciado), [1450000, 1300000, 700000]);
  assert.equal(find(oldEdit.items, item.referencia).precioFinanciado, 1450000);
  assert.equal(find(oldEdit.items, item.referencia).precioContado, 700000);
  await successful(await route.PATCH(request("PATCH", { ...update, precioFinanciado: 950000, precioContado: 0 })));
  assert.equal(find((await successful(await api(vendor).GET())).items, item.referencia).precioContado, 0);
  for (const blank of [null, ""]) {
    const cleared = await successful(await route.PATCH(request("PATCH", { ...update, precioFinanciado: 950000, precioContado: blank })));
    assert.equal(find(cleared.items, item.referencia).precioContado, null);
  }
  const legacy = await successful(await route.POST(request("POST", { marca: "Apple", referencia: "iPhone QA", precio: 1300000, comisionVendedor: 30000 })));
  assert.deepEqual(legacy.items.map((row) => row.referencia), ["iPhone QA", "ZTE QA", "MOTO QA", "Honor QA"]);
  assert.equal(find(legacy.items, "iPhone QA").precioContado, null);
  const original = find(legacy.items, "ZTE QA");
  await successful(await route.PATCH(request("PATCH", { id: original.id, marca: original.marca, referencia: original.referencia, precioFinanciado: 1300000, precioContado: 1100000 })));
  const rows = (await db.query('SELECT precio, "precioContado", "comisionVendedor" FROM "ListaPrecio" WHERE id = $1', [original.id])).rows;
  assert.deepEqual(rows, [{ precio: 1300000, precioContado: 1100000, comisionVendedor: 50000 }]);
  const deleted = await successful(await route.DELETE(request("DELETE", undefined, item.id)));
  assert.ok(!deleted.items.some((row) => row.id === item.id));
});

test("se rechazan precios inválidos y se mantienen los permisos para crear, editar y eliminar", async (t) => {
  const { db, api, statements } = await database(t, false);
  const missing = api(null);
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    const response = method === "GET" ? await missing.GET() : await missing[method](request(method, { id: 1 }, 1));
    assert.equal(response.status, 401);
  }
  assert.equal(statements.length, 0);
  const seller = api(vendor);
  for (const method of ["POST", "PATCH", "DELETE"]) {
    assert.equal((await seller[method](request(method, { id: 1 }, 1))).status, 403);
  }
  assert.equal(statements.length, 0);
  const route = api(auditor);
  const initial = await successful(await route.GET());
  assert.equal(initial.puedeGestionar, true);
  assert.equal(initial.puedeEliminar, false);
  assert.equal(initial.items.length, 0);
  const product = { marca: "VIVO", referencia: "VIVO QA", precioFinanciado: 800000 };
  for (const invalid of [-1000, "-1000", "abc123", "1.20.000", Number.MAX_SAFE_INTEGER + 1, 12.34]) {
    assert.equal((await route.POST(request("POST", { ...product, precioFinanciado: invalid }))).status, 400);
    assert.equal((await route.POST(request("POST", { ...product, precioContado: invalid }))).status, 400);
  }
  const added = await successful(await route.POST(request("POST", product)));
  const item = find(added.items, product.referencia);
  assert.equal(item.precioFinanciado, 800000);
  assert.equal(item.precioContado, null);
  await successful(await route.PATCH(request("PATCH", { ...product, id: item.id, precioContado: 650000 })));
  assert.equal((await route.DELETE(request("DELETE", undefined, item.id))).status, 403);
  assert.deepEqual((await db.query('SELECT precio, "precioContado" FROM "ListaPrecio"')).rows, [{ precio: 800000, precioContado: 650000 }]);
});
