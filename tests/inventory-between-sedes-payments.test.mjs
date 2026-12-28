import test from "node:test";
import assert from "node:assert/strict";
import { modules, admin } from "./invoice-payments-test-helpers.mjs";

const sedes = [1, 2, 3, 4].map((id) => ({ id, nombre: `SEDE ${id}` }));
const responseMock = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const imei = "000000000000010";
const destino = { id: 10, imei, sedeId: 1, referencia: "Equipo QA", costo: 1_234,
  estadoActual: "VENDIDO", estadoFinanciero: "DEUDA", deboA: "SEDE 2", origen: "VENTA" };
const origen = { ...destino, id: 20, sedeId: 2, estadoActual: "PRESTAMO",
  estadoFinanciero: "PAGO", deboA: null };
const prestamo = { id: 91, imei, sedeOrigenId: 2, sedeDestinoId: 1, costo: 1_500, estado: "APROBADO" };
const enlace = ({ id, estado, costo, sedeOrigenId, sedeDestinoId }) => ({
  id, estado, costo, sedeOrigenId, sedeDestinoId,
});

function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((part) => matches(row, part));
    if (value && typeof value === "object" && "in" in value) return value.in.includes(row[key]);
    return row[key] === value;
  });
}

function fixture({ items = [destino, origen], loans = [prestamo], session = admin } = {}) {
  const calls = [];
  const select = (kind, rows) => async ({ where, orderBy }) => {
    calls.push({ kind, where });
    const result = rows.filter((row) => matches(row, where));
    return orderBy?.id === "desc" ? result.sort((a, b) => b.id - a.id) : result;
  };
  const prisma = {
    inventarioSede: { findMany: select("inventory", items) },
    prestamoSede: { findMany: select("loans", loans) },
    sede: { findMany: select("sites", sedes) },
  };
  const creditorHelpers = modules(prisma).load("lib/inventory-creditors.ts");
  const api = modules(prisma, { session, mocks: {
    "next/server": responseMock,
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    "@/lib/inventory-creditors": {
      ...creditorHelpers,
      resolverIdentidadesAcreedores: async (rows) => new Map(rows.filter((row) => row.deboA)
        .map((row) => [row.deboA, { id: 999, nombre: row.deboA }])),
    },
    "@/lib/inventory-intake-registration": {},
    "@/lib/inventory-intake-access": {},
    "@/lib/inventory-intake-policy": {},
  } }).load("app/api/inventario/route.ts");
  return { calls, async get(sedeId = "1") {
    const response = await api.GET(new Request(`https://qa.test/api/inventario?sedeId=${sedeId}`));
    assert.equal(response.status, 200);
    return response.json();
  } };
}

test("Inventario devuelve el préstamo acreedor entrante de un equipo vendido, con importe original y sin ampliar las filas de cobertura", async () => {
  for (const rolNombre of ["ADMIN", "AUDITOR", "SUPERVISOR"]) {
    const x = fixture({ session: { ...admin, rolNombre, sedeId: 1 } });
    const rows = await x.get(rolNombre === "SUPERVISOR" ? "3" : "1");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, destino.id);
    assert.equal(rows[0].acreedorId, 999);
    assert.equal(rows[0].deudaPendiente, destino.costo);
    assert.equal(rows[0].prestamoDestino, null);
    assert.deepEqual(rows[0].prestamoEntrantePago, enlace(prestamo));
    const inventories = x.calls.filter((call) => call.kind === "inventory");
    assert.equal(inventories.length, 2);
    assert.deepEqual(inventories[0].where, { sedeId: 1 });
    assert.equal(inventories[1].where.estadoActual, "PRESTAMO");
    assert.deepEqual(inventories[1].where.sedeId.in, [2]);
  }
});

test("Un traslado encadenado utiliza el préstamo acreedor reasignado al destino y no los registros finalizados o salientes", async () => {
  const loans = [
    prestamo,
    { ...prestamo, id: 92, sedeOrigenId: 3, estado: "FINALIZADO" },
    { ...prestamo, id: 93, sedeOrigenId: 1, sedeDestinoId: 4, estado: "APROBADO" },
  ];
  const x = fixture({ loans, items: [{ ...destino, estadoActual: "PRESTAMO" }, origen] });
  const [row] = await x.get();
  assert.deepEqual(row.prestamoEntrantePago, enlace(prestamo));
  assert.deepEqual(row.prestamoDestino, { id: 4, nombre: "SEDE 4", prestamoId: 93, estado: "APROBADO" });
});

test("Una solicitud de pago pendiente se muestra con su enlace y conserva íntegramente la deuda", async () => {
  const pendiente = { ...prestamo, estado: "PAGO_PENDIENTE_APROBACION" };
  const [row] = await fixture({ items: [destino], loans: [pendiente] }).get();
  assert.deepEqual(row.prestamoEntrantePago, enlace(pendiente));
  assert.equal(row.deudaPendiente, destino.costo);
  assert.equal(row.estadoFinanciero, "DEUDA");
});

test("El enlace se omite ante proveedor, estado no activo, acreedor ajeno, importe no pagable o vínculo ambiguo", async () => {
  const configurations = [
    { items: [{ ...destino, deboA: "Proveedor Finser" }, origen] },
    { items: [{ ...destino, deboA: "IPHONE ANGIE" }, origen] },
    { items: [{ ...destino, estadoFinanciero: "PAGO" }, origen] },
    { items: [{ ...destino, deboA: "SEDE 3" }, origen] },
    { items: [{ ...destino, deboA: "sede 2 distinta" }, origen] },
    { items: [destino] },
    { items: [destino, { ...origen, estadoActual: "TRASLADO" }] },
    { items: [destino, origen, { ...origen, id: 21 }] },
    { items: [destino, { ...destino, id: 11 }, origen] },
    { loans: [] },
    { loans: [{ ...prestamo, sedeDestinoId: 3 }] },
    { loans: [{ ...prestamo, estado: "DEVOLUCION_PENDIENTE" }] },
    { loans: [{ ...prestamo, costo: 0 }] },
    { loans: [prestamo, { ...prestamo, id: 92, estado: "PAGO_PENDIENTE_APROBACION" }] },
    { session: { ...admin, rolNombre: "BODEGA", sedeId: 1 } },
  ];
  for (const config of configurations) {
    const rows = await fixture(config).get();
    assert.ok(rows.every((row) => row.prestamoEntrantePago === null), JSON.stringify(config));
  }
});
