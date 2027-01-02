import assert from "node:assert/strict";
import test from "node:test";
import { modules } from "./invoice-payments-test-helpers.mjs";

const sedeCatalog = [
  { id: 1, nombre: "SEDE 1", soloInventarioPorCobrar: false },
  { id: 2, nombre: "mOvIl sOlUtIoNs", soloInventarioPorCobrar: false },
  { id: 3, nombre: "STAND DE INVENTARIO", soloInventarioPorCobrar: true },
  { id: 4, nombre: "STAND OPERATIVO", soloInventarioPorCobrar: false },
  { id: 5, nombre: "ALIADO INVENTARIO", soloInventarioPorCobrar: true },
  { id: 6, nombre: "BODEGA AUXILIAR SOLO", soloInventarioPorCobrar: true },
];
const catalogoRows = [
  { id: 101, tipo: "CERRADOR", nombre: "MOVIL SOLUTIONS" },
  { id: 102, tipo: "FINANCIERA", nombre: "ALIADO INVENTARIO", aplicaIntermediacion: true, porcentajeIntermediacion: "8.50" },
  { id: 201, tipo: "JALADOR", nombre: "Jalador QA" },
  { id: 202, tipo: "JALADOR", nombre: " MOVIL   Solutions " },
  { id: 204, tipo: "JALADOR", nombre: "STAND OPERATIVO" },
  { id: 206, tipo: "JALADOR", nombre: "stand de inventario" },
  { id: 207, tipo: "JALADOR", nombre: "aliado inventario" },
  { id: 208, tipo: "JALADOR", nombre: "MOVIL SOLUTIONS Jr." },
  { id: 209, tipo: "JALADOR", nombre: "Persona Stand QA" },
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

function setup(session, {
  previousSedeId = 1, changedSede, previousJaladorNombre = validSale.jaladorNombre, changedJaladorSede,
} = {}) {
  const calls = [];
  const sedes = structuredClone(sedeCatalog);
  const findManySedes = (source) => async ({ where, select }) => {
    calls.push({ action: "sedes-jaladores", where, select });
    return source.filter((sede) => sede.soloInventarioPorCobrar === where.soloInventarioPorCobrar)
      .map((sede) => project(sede, select));
  };
  const prisma = {
    $queryRawUnsafe: async (sql) => {
      assert.match(sql, /SELECT .* FROM "CatalogoPersonalVenta" ORDER BY tipo ASC, id ASC/);
      calls.push({ action: "catalogo" });
      return structuredClone(catalogoRows);
    },
    sede: {
      findFirst: async ({ where, select }) => {
        calls.push({ action: "sede", select });
        const sede = sedes.find(({ nombre }) => nombre.toUpperCase() === where.nombre.equals.toUpperCase());
        return project(sede, select);
      },
      findMany: findManySedes(sedes),
    },
    registroVendedorVenta: {
      findFirst: async ({ where, select }) => {
        if (where.id !== 99) return null;
        return project({
          id: 99, sedeId: previousSedeId, puntoVenta: sedes.find(({ id }) => id === previousSedeId).nombre, jaladorNombre: previousJaladorNombre,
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
        sede: {
          ...prisma.sede,
          findMany: findManySedes(sedes.map((sede) => sede.id === changedJaladorSede?.id ? changedJaladorSede : sede)),
        },
        $queryRaw: async (strings, id) => {
          calls.push({ action: "sede-lock", id, sql: strings.join("?") });
          const sede = changedSede === undefined ? sedes.find((row) => row.id === id) : changedSede;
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
      validarPerfilActivoOperacion: async (_tx, id) => { calls.push({ action: "validar-perfil", id }); },
      validarSedesActivasOperacion: async (_tx, ids) => { calls.push({ action: "validar-sedes", ids }); },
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
    "@/lib/vendor-earnings": { syncVendorRewardSnapshotForSale: async (id) => { calls.push({ action: "reward", id }); } },
    "@/lib/record-catalog-media": {},
  } });
  const api = loader.load("app/api/vendedor/registros/route.ts");
  const catalogo = loader.load("app/api/ventas/catalogo-personal/route.ts");
  const request = (method, puntoVenta, changes = {}) => api[method](new Request("https://conectamos.test/api/vendedor/registros", {
    method, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...validSale, puntoVenta, ...changes, ...(method === "PATCH" ? { id: 99, modo: "EDITAR" } : {}) }),
  }));
  return { request, catalogo, calls, sedes };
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

test("el administrador sin perfil registra la venta con su cuenta real y la sede elegida", async () => {
  const session = { ...administrator, id: 70, nombre: "Administradora QA", usuario: "admin.qa",
    perfilId: null, perfilNombre: null, perfilTipo: null, sedeId: 90 };
  const x = setup(session);
  const response = await x.request("POST", "SEDE 1", {
    asesorNombre: "Nombre enviado ajeno", perfilVendedorId: 999, usuarioRegistroId: 999,
  });
  assert.equal(response.status, 200, await response.clone().text());
  const creado = x.calls.find(({ action }) => action === "create").data;
  assert.deepEqual([creado.perfilVendedorId, creado.usuarioRegistroId, creado.asesorNombre, creado.sedeId, creado.puntoVenta],
    [null, 70, "Administradora QA", 1, "SEDE 1"]);
  assert.deepEqual(x.calls.find(({ action }) => action === "validar-sedes").ids, [90, 1]);
  assert.equal(x.calls.some(({ action }) => action === "validar-perfil"), false);
  assert.equal(creado.estadoVentaRegistro, undefined);
  assert.equal(creado.ventaIdRelacionada, undefined);
  assert.equal(creado.numeroFactura, undefined);
  assert.equal(creado.siigoInvoiceId, undefined);
});

test("los perfiles existentes conservan su identidad y las nuevas altas guardan al usuario autenticado", async () => {
  for (const session of [vendedor, supervisor, administrator]) {
    const x = setup({ ...session, nombre: "Cuenta base QA", perfilNombre: "Perfil real QA" });
    const response = await x.request("POST", "SEDE 1", { asesorNombre: "Asesor declarado" });
    assert.equal(response.status, 200, await response.clone().text());
    const creado = x.calls.find(({ action }) => action === "create").data;
    assert.equal(creado.perfilVendedorId, session.perfilId);
    assert.equal(creado.usuarioRegistroId, session.id);
    assert.equal(creado.asesorNombre, session === administrator ? "Perfil real QA" : "Asesor declarado");
    assert.equal(x.calls.find(({ action }) => action === "validar-perfil").id, session.perfilId);
  }
});

test("un auditor, perfil restringido sin identidad y visitante no adquieren permiso de crear", async () => {
  const profiles = [
    [{ ...administrator, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }, 403],
    [{ ...administrator, rolNombre: "ADMIN", perfilTipo: "AUDITOR" }, 403],
    [{ ...administrator, rolNombre: "ADMIN", perfilTipo: "VENDEDOR", perfilId: null }, 403],
    [{ ...administrator, perfilTipo: "FACTURADOR" }, 403],
    [{ ...administrator, perfilTipo: "BODEGA" }, 403],
    [{ ...administrator, perfilTipo: "DESCONOCIDO" }, 403],
    [{ ...supervisor, perfilTipo: "BODEGA" }, 403],
    [{ ...supervisor, perfilId: null }, 403],
    [null, 401],
  ];
  for (const [session, status] of profiles) {
    const x = setup(session);
    const response = await x.request("POST", "SEDE 1");
    assert.equal(response.status, status, await response.clone().text());
    assert.deepEqual(x.calls, []);
  }
});

test("un rol supervisor sin tipo de perfil confirmado no adquiere acceso nuevo", async () => {
  const x = setup({ ...supervisor, perfilTipo: null });
  const response = await x.request("POST", "SEDE 1");
  assert.equal(response.status, 403, await response.clone().text());
  assert.deepEqual(x.calls, []);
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

const restrictedJaladores = ["  mOvIl   solutions  ", "Stand de Inventario", "ALIADO   INVENTARIO", "BODEGA AUXILIAR SOLO"];

async function readCatalog(x) {
  const response = await x.catalogo.GET();
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

test("catálogo comercial del vendedor excluye solo los jaladores restringidos y respeta cambios en las sedes", async () => {
  const x = setup(vendedor);
  const expected = {
    jaladores: catalogoRows.filter(({ tipo, id }) => tipo === "JALADOR" && ![202, 206, 207].includes(id))
      .map(({ id, nombre }) => ({ id, nombre })),
    cerradores: [{ id: 101, nombre: "MOVIL SOLUTIONS" }],
    financieras: [{ id: 102, nombre: "ALIADO INVENTARIO", aplicaIntermediacion: true, porcentajeIntermediacion: 8.5 }],
  };
  assert.deepEqual(await readCatalog(x), expected);
  const restrictedQuery = x.calls.find(({ action }) => action === "sedes-jaladores");
  assert.deepEqual(restrictedQuery.where, { soloInventarioPorCobrar: true });
  assert.equal(restrictedQuery.select.nombre, true);

  x.sedes.find(({ id }) => id === 4).soloInventarioPorCobrar = true;
  x.sedes.find(({ id }) => id === 5).soloInventarioPorCobrar = false;
  const changed = await readCatalog(x);
  assert.deepEqual(changed.jaladores.map(({ id }) => id), [201, 207, 208, 209]);
  assert.deepEqual({ cerradores: changed.cerradores, financieras: changed.financieras }, {
    cerradores: expected.cerradores, financieras: expected.financieras,
  });
  const allJaladores = catalogoRows.filter(({ tipo }) => tipo === "JALADOR").map(({ id, nombre }) => ({ id, nombre }));
  for (const session of [administrator, supervisor, { ...vendedor, perfilTipo: "APOYO_OPERATIVO" }]) {
    const allowed = setup(session);
    assert.deepEqual(await readCatalog(allowed), { ...expected, jaladores: allJaladores });
    assert.ok(!allowed.calls.some(({ action }) => action === "sedes-jaladores"));
  }
  const unauthenticated = setup(null);
  assert.equal((await unauthenticated.catalogo.GET()).status, 401);
  assert.deepEqual(unauthenticated.calls, []);
});

test("POST de vendedor rechaza jaladores restringidos en cualquier punto de venta y en modo manual", async () => {
  for (const modoManual of [true, false]) {
    for (const jaladorNombre of restrictedJaladores) {
      const x = setup(vendedor);
      const response = await x.request("POST", "SEDE 1", { jaladorNombre, modoManual });
      assert.equal(response.status, 403, await response.clone().text());
      assert.match((await response.json()).error, /jalador no está disponible/i);
      assert.ok(!blockedWrites(x.calls));
    }
  }
  for (const jaladorNombre of ["Jalador QA", "STAND OPERATIVO", "MOVIL SOLUTIONS Jr.", "Persona Stand QA"]) {
    const x = setup(vendedor);
    const response = await x.request("POST", "SEDE 1", { jaladorNombre });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(x.calls.find(({ action }) => action === "create").data.jaladorNombre, jaladorNombre);
  }
});

test("POST de vendedor revalida el jalador si la sede cambia de disponibilidad", async () => {
  const x = setup(vendedor, { changedJaladorSede: { ...sedeCatalog[3], soloInventarioPorCobrar: true } });
  const response = await x.request("POST", "SEDE 1", { jaladorNombre: "STAND OPERATIVO" });
  assert.equal(response.status, 403, await response.clone().text());
  assert.match((await response.json()).error, /jalador no está disponible/i);
  assert.ok(x.calls.some(({ action }) => action === "transaction"));
  assert.ok(!x.calls.some(({ action }) => action === "create" || action === "reward"));
});

test("PATCH de perfil vendedor autorizado conserva jalador histórico y bloquea cambios a otro restringido", async () => {
  const vendorProfileWithAdminRole = { ...vendedor, rolNombre: "ADMIN" };
  for (const jaladorNombre of restrictedJaladores) {
    const x = setup(vendorProfileWithAdminRole);
    const response = await x.request("PATCH", "SEDE 1", { jaladorNombre });
    assert.equal(response.status, 403, await response.clone().text());
    assert.match((await response.json()).error, /jalador no está disponible/i);
    assert.ok(!blockedWrites(x.calls));
  }
  const historical = setup(vendorProfileWithAdminRole, { previousJaladorNombre: " MOVIL   SOLUTIONS " });
  const edit = await historical.request("PATCH", "SEDE 1", { jaladorNombre: "movil solutions" });
  assert.equal(edit.status, 200, await edit.clone().text());
  assert.equal(historical.calls.find(({ action }) => action === "update").data.jaladorNombre, "movil solutions");
  const allowed = await historical.request("PATCH", "SEDE 1", { jaladorNombre: "STAND OPERATIVO" });
  assert.equal(allowed.status, 200, await allowed.clone().text());
  const blocked = await historical.request("PATCH", "SEDE 1", { jaladorNombre: "STAND DE INVENTARIO" });
  assert.equal(blocked.status, 403);
});

test("los registros de supervisor y administrador conservan los jaladores del catálogo completo", async () => {
  for (const session of [supervisor, administrator]) {
    for (const method of ["POST", "PATCH"]) {
      for (const jaladorNombre of restrictedJaladores.slice(0, 3)) {
        const x = setup(session);
        const response = await x.request(method, "SEDE 1", { jaladorNombre });
        assert.equal(response.status, 200, await response.clone().text());
        assert.ok(x.calls.some(({ action }) => action === (method === "POST" ? "create" : "update")));
      }
    }
  }
});
