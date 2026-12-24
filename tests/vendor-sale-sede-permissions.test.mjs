import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

const sedeCatalog = [
  { id: 1, nombre: "SEDE 1", soloInventarioPorCobrar: false },
  { id: 2, nombre: "mOvIl sOlUtIoNs", soloInventarioPorCobrar: false },
  { id: 3, nombre: "STAND DE INVENTARIO", soloInventarioPorCobrar: true },
  { id: 4, nombre: "STAND OPERATIVO", soloInventarioPorCobrar: false },
  { id: 5, nombre: "ALIADO INVENTARIO", soloInventarioPorCobrar: true },
];
const vendedor = { id: 10, perfilId: 20, perfilNombre: "Asesor QA", sedeId: 1, perfilTipo: "VENDEDOR", rolNombre: "VENDEDOR" };
const supervisor = { ...vendedor, perfilTipo: "SUPERVISOR_TIENDA", rolNombre: "SUPERVISOR" };
const administrator = { ...vendedor, perfilTipo: "ADMINISTRADOR", rolNombre: "ADMIN" };

const validSale = {
  servicio: "CONTADO", modoManual: true, ciudad: "IBAGUÉ", clienteNombre: "Cliente QA",
  tipoDocumento: "CC", documentoNumero: "100000001", serialImei: "123456789012345", observacion: "Venta QA",
  correo: "cliente.qa@gmail.com", whatsapp: "3001234567", direccion: "Dirección QA", simCardRegistro1: "QA",
  tipoEquipo: "NUEVO", tipoProducto: "TELEFONIA", referenciaEquipo: "Equipo QA", almacenamiento: "128GB",
  color: "Negro", fechaNacimiento: "1988-01-02", fechaExpedicion: "2010-01-02",
  aceptaDeclaracionIntermediacion: true, aceptaPoliticaGarantia: true, asesorNombre: "Asesor QA", jaladorNombre: "Jalador QA",
  firmaClienteDataUrl: "qa-firma", fotoEntregaDataUrl: "qa-entrega", facturaFotoDataUrl: "qa-factura",
  medioPago1Tipo: "EFECTIVO", medioPago1Valor: "500000",
};

function project(row, select) {
  return row && Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

function setup(session, { previousSedeId = 1, changedSede } = {}) {
  const calls = [];
  const prisma = {
    sede: {
      findFirst: async ({ where, select }) => {
        calls.push({ action: "sede", select });
        const sede = sedeCatalog.find(({ nombre }) => nombre.toUpperCase() === where.nombre.equals.toUpperCase());
        return project(sede, select);
      },
    },
    registroVendedorVenta: {
      findFirst: async ({ where, select }) => {
        if (where.id !== 99) return null;
        return project({
          id: 99, sedeId: previousSedeId, puntoVenta: sedeCatalog.find(({ id }) => id === previousSedeId).nombre,
          estadoVentaRegistro: "PENDIENTE", ventaIdRelacionada: null, asesorNombre: "Asesor QA", serialImei: validSale.serialImei,
        }, select);
      },
      create: async ({ data }) => { calls.push({ action: "create", data }); return { id: 99 }; },
      update: async ({ data }) => { calls.push({ action: "update", data }); return { id: 99, ...data }; },
    },
    $transaction: async (write) => {
      calls.push({ action: "transaction" });
      return write({
        ...prisma,
        $queryRaw: async (strings, id) => {
          calls.push({ action: "sede-lock", id, sql: strings.join("?") });
          const sede = changedSede === undefined ? sedeCatalog.find((row) => row.id === id) : changedSede;
          return sede ? [sede] : [];
        },
      });
    },
  };

  const loader = modules(prisma, { session, mocks: {
    "next/server": { NextResponse: { json: (data, options) => Response.json(data, options) } },
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    "@/lib/active-operational-entities": {
      EntidadOperativaInactivaError: class extends Error {},
      validarPerfilActivoOperacion: async () => {},
      validarSedesActivasOperacion: async () => {},
    },
    "@/lib/vendor-sale-inventory": {
      buscarEquipoRegistroVentaPorImei: async (_imei, sedeId) => {
        calls.push({ action: "inventory", sedeId });
        return { estadoActual: "BODEGA", referencia: "Equipo QA", color: "Negro", tipoProducto: "TELEFONIA" };
      },
    },
    "@/lib/vendor-blacklist": { buscarDocumentoListaNegra: async () => null },
    "@/lib/payjoy-retail": { isPayJoyRetailConfigured: () => false },
    "@/lib/finserpayconsulta": { isFinserpayConsultaConfigured: () => false },
    "@/lib/ventas-personal": { obtenerCatalogoPersonalVenta: async () => ({ financieras: [] }) },
    "@/lib/vendor-earnings": { syncVendorRewardSnapshotForSale: async (id) => { calls.push({ action: "reward", id }); } },
    "@/lib/record-catalog-media": {},
  } });
  const api = loader.load("app/api/vendedor/registros/route.ts");
  const request = (method, puntoVenta) => api[method](new Request("https://conectamos.test/api/vendedor/registros", {
    method, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...validSale, puntoVenta, ...(method === "PATCH" ? { id: 99, modo: "EDITAR" } : {}) }),
  }));
  return { request, calls };
}

const restrictedNames = ["  movil   SOLUTIONS  ", "STAND DE INVENTARIO", "ALIADO INVENTARIO"];
const blockedWrites = (calls) => calls.some(({ action }) => ["inventory", "create", "update", "reward"].includes(action));

test("POST de vendedor rechaza puntos solo inventario y deja consultar las sedes y stands operativos", async () => {
  for (const name of restrictedNames) {
    const x = setup(vendedor);
    const response = await x.request("POST", name);
    assert.equal(response.status, 403, await response.clone().text());
    assert.match((await response.json()).error, /punto de venta no está disponible/i);
    assert.ok(!blockedWrites(x.calls));
    assert.equal(x.calls.find(({ action }) => action === "sede").select.soloInventarioPorCobrar, true);
  }

  for (const sede of [sedeCatalog[0], sedeCatalog[3]]) {
    const x = setup(vendedor);
    const response = await x.request("POST", sede.nombre);
    assert.equal(response.status, 200, await response.clone().text());
    const lock = x.calls.find(({ action }) => action === "sede-lock");
    assert.equal(lock.id, sede.id);
    assert.match(lock.sql, /FOR SHARE/);
    const created = x.calls.find(({ action }) => action === "create").data;
    assert.equal(created.sedeId, sede.id);
    assert.equal(created.puntoVenta, sede.nombre);
  }
});

test("POST de vendedor revalida la restricción dentro de la transacción", async () => {
  for (const changedSede of [{ ...sedeCatalog[3], soloInventarioPorCobrar: true }, null]) {
    const x = setup(vendedor, { changedSede });
    const response = await x.request("POST", "STAND OPERATIVO");
    assert.equal(response.status, 403, await response.clone().text());
    assert.ok(x.calls.some(({ action }) => action === "sede-lock"));
    assert.ok(!x.calls.some(({ action }) => action === "create" || action === "reward"));
  }
});

test("POST y PATCH de supervisor y administrador conservan los puntos disponibles", async () => {
  for (const session of [supervisor, administrator]) {
    for (const method of ["POST", "PATCH"]) {
      for (const name of restrictedNames) {
        const x = setup(session);
        const response = await x.request(method, name);
        assert.equal(response.status, 200, await response.clone().text());
        assert.ok(x.calls.some(({ action }) => action === (method === "POST" ? "create" : "update")));
      }
    }
  }
});

test("PATCH autorizado de perfil vendedor conserva su sede histórica y evita cambiarla a una restringida", async () => {
  const vendorProfileWithAdminRole = { ...vendedor, rolNombre: "ADMIN" };
  for (const name of restrictedNames) {
    const x = setup(vendorProfileWithAdminRole);
    const response = await x.request("PATCH", name);
    assert.equal(response.status, 403, await response.clone().text());
    assert.ok(!blockedWrites(x.calls));
  }

  const historical = setup(vendorProfileWithAdminRole, { previousSedeId: 3 });
  const current = await historical.request("PATCH", "STAND DE INVENTARIO");
  assert.equal(current.status, 200, await current.clone().text());
  assert.equal(historical.calls.find(({ action }) => action === "update").data.sedeId, 3);
  const next = await historical.request("PATCH", "STAND OPERATIVO");
  assert.equal(next.status, 200, await next.clone().text());

  const ordinary = setup(vendedor, { previousSedeId: 3 });
  const forbidden = await ordinary.request("PATCH", "STAND DE INVENTARIO");
  assert.equal(forbidden.status, 403);
  assert.match((await forbidden.json()).error, /Solo supervisor o administrador/i);
  assert.ok(!blockedWrites(ordinary.calls));
});
