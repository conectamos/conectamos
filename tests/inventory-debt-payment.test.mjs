import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { crearBaseIphone, iphoneAdmin } from "./helpers/bodega-iphone-db.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const paymentSource = process.env.INVENTORY_DEBT_TEST_SOURCE || "app/api/inventario/pagar-deuda/route.ts";
const baseline = Boolean(process.env.INVENTORY_DEBT_TEST_SOURCE);

function load(path, imports = {}) {
  const javascript = ts.transpileModule(readFileSync(join(ROOT, path), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const testModule = { exports: {} };
  new Function("require", "module", "exports", "console", javascript)((name) => {
    assert.ok(name in imports, `Dependencia inesperada: ${name}`);
    return imports[name];
  }, testModule, testModule.exports, { error() {} });
  return testModule.exports;
}

const prestamos = load("lib/prestamos.ts");
const access = load("lib/access-control.ts");
const admin = { id: 7, sedeId: 1, rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR" };
const equipo = {
  id: 10, imei: "000000000000010", referencia: "Equipo real", color: "NEGRO", costo: 123_456.75,
  sedeId: 1, sede: { id: 1, nombre: "SEDE 1" }, estadoActual: "BODEGA", estadoAnterior: null,
  estadoFinanciero: "DEUDA", deboA: "Proveedor Tecnosuper", origen: "MANUAL", inventarioPrincipalId: null,
};
const responseMock = { NextResponse: { json: (body, options) => new Response(JSON.stringify(body), { status: options?.status ?? 200, headers: { "Content-Type": "application/json" } }) } };
const copy = (value) => structuredClone(value);

function matches(record, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((part) => matches(record, part));
    if (value && typeof value === "object") {
      if ("in" in value) return value.in.includes(record[key]);
      if ("equals" in value) return value.mode === "insensitive"
        ? String(record[key]).toLowerCase() === String(value.equals).toLowerCase() : record[key] === value.equals;
    }
    return record[key] === value;
  });
}

// An unlocked transaction is deliberately allowed to interleave. Only the
// route's actual SELECT FOR UPDATE acquires the per-record lock, so this probe
// detects the original duplicate-payment race instead of hiding it in a mutex.
function database(options = {}) {
  const state = {
    items: copy(options.items ?? [equipo]), loans: copy(options.loans ?? []), cash: [], history: [],
    siteCash: copy(options.siteCash ?? []), principal: copy(options.principal ?? []), solicitudes: [],
    sedes: copy(options.sedes ?? [{ id: 1, nombre: "SEDE 1" }, { id: 2, nombre: "SEDE 2" }, { id: 99, nombre: "BODEGA PRINCIPAL" }]),
  };
  const calls = [];
  const locks = new Map();
  let nextId = 100;
  let txNumber = 0;
  let beforeLockApplied = false;

  async function lock(id) {
    const previous = locks.get(id) ?? Promise.resolve();
    let release;
    const tail = new Promise((done) => { release = done; });
    locks.set(id, previous.then(() => tail));
    await previous;
    return release;
  }

  function client(transaction) {
    const data = () => transaction ? (transaction.draft ??= copy(state)) : state;
    const read = (name, args, fn) => {
      calls.push({ name, transaction: transaction?.id ?? null, args: copy(args) });
      return Promise.resolve(copy(fn(data())));
    };
    const write = async (name, args, fn) => {
      assert.ok(transaction, `Escritura fuera de transacción: ${name}`);
      calls.push({ name, transaction: transaction.id, args: copy(args), write: true });
      if (options.failWrite === name) {
        if (options.failOnce) options.failWrite = null;
        throw new Error("Fallo simulado de persistencia");
      }
      const result = fn(data());
      transaction.operations.push(fn);
      await Promise.resolve();
      return copy(result);
    };
    const update = (collection, args) => (target) => {
      const row = target[collection].find((entry) => matches(entry, args.where));
      assert.ok(row, `Registro no encontrado para actualizar ${collection}`);
      Object.assign(row, copy(args.data));
      return row;
    };
    const updateMany = (collection, args) => (target) => {
      const rows = target[collection].filter((entry) => matches(entry, args.where));
      rows.forEach((row) => Object.assign(row, copy(args.data)));
      return { count: rows.length };
    };
    const create = (collection, args) => {
      const row = { id: nextId++, ...copy(args.data) };
      return (target) => { target[collection].push(copy(row)); return row; };
    };
    return {
      async $queryRaw(strings, ...values) {
        const sql = strings.join("?");
        if (sql.includes("pg_advisory_xact_lock")) return [];
        if (sql.includes('"InventarioSolicitudPagoProveedor"')) {
          if (sql.includes("INSERT INTO")) {
            const [inventarioId, sedeId, imei, referencia, acreedor, valor, estadoEquipo, origen,
              inventarioPrincipalId, solicitadoPorId, solicitadoPor] = values;
            const row = { id: nextId++, inventarioId, sedeId, imei, referencia, acreedor, valor,
              estadoEquipo, origen, inventarioPrincipalId, solicitadoPorId, solicitadoPor,
              estado: "PENDIENTE", solicitadoEn: new Date() };
            return write("solicitud-create", { row }, (target) => {
              assert.ok(!target.solicitudes.some((r) => r.inventarioId === inventarioId && r.estado === "PENDIENTE"));
              target.solicitudes.push(copy(row));
              return [{ id: row.id }];
            });
          }
          if (sql.includes('SELECT "inventarioId"')) {
            return read("solicitud-reference", values, (target) => target.solicitudes.filter((row) => row.id === values[0]).map(({ inventarioId }) => ({ inventarioId })));
          }
          if (sql.includes("FOR UPDATE")) {
            return read("solicitud-lock", values, (target) => target.solicitudes.filter((row) => row.id === values[0]));
          }
          if (sql.includes('SELECT "id" FROM')) {
            return read("solicitud-pendiente", values, (target) => target.solicitudes
              .filter((row) => row.inventarioId === values[0] && row.estado === "PENDIENTE")
              .map(({ id }) => ({ id })));
          }
          const [sedeId, , inventarioIds] = values;
          const pendientes = data().solicitudes.filter((row) => row.estado === "PENDIENTE" &&
            (sedeId == null || row.sedeId === sedeId));
          if (sql.includes("COUNT(*)")) {
            return [{ total: BigInt(pendientes.filter((row) => !inventarioIds || row.solicitadoEn < inventarioIds).length) }];
          }
          return pendientes.filter((row) => inventarioIds == null || inventarioIds.includes(row.inventarioId)).map(copy);
        }
        assert.ok(transaction);
        assert.match(sql, /SELECT "id" FROM "InventarioSede".*FOR UPDATE/s);
        const id = values[0];
        if (!beforeLockApplied && options.beforeLock) {
          beforeLockApplied = true;
          options.beforeLock(state);
        }
        const release = await lock(id);
        transaction.releases.push(release);
        transaction.draft = copy(state);
        calls.push({ name: "lock", transaction: transaction.id, id });
        return state.items.some((item) => item.id === id) ? [{ id }] : [];
      },
      async $executeRaw(strings, ...values) {
        const sql = strings.join("?");
        if (sql.includes("CREATE TABLE") || sql.includes("CREATE UNIQUE INDEX") || sql.includes("CREATE INDEX")) return 0;
        assert.match(sql, /UPDATE "InventarioSolicitudPagoProveedor"/);
        const [estado, resueltoPorId, resueltoPor, id] = values;
        return write("solicitud-resolver", { id, estado }, (target) => {
          const row = target.solicitudes.find((solicitud) => solicitud.id === id && solicitud.estado === "PENDIENTE");
          if (!row) return 0;
          Object.assign(row, { estado, resueltoPorId, resueltoPor, resueltoEn: new Date() });
          return 1;
        });
      },
      inventarioSede: {
        findUnique: (args) => read("inventory-read", args, (target) => target.items.find((item) => matches(item, args.where)) ?? null),
        findMany: (args) => read("inventory-list", args, (target) => target.items.filter((item) => matches(item, args.where))),
        update: (args) => write("inventory-update", args, update("items", args)),
        delete: (args) => write("inventory-delete", args, (target) => {
          const row = target.items.find((item) => matches(item, args.where));
          target.items = target.items.filter((item) => !matches(item, args.where));
          return row;
        }),
        deleteMany: (args) => write("inventory-delete-many", args, (target) => {
          const rows = target.items.filter((item) => matches(item, args.where));
          target.items = target.items.filter((item) => !matches(item, args.where));
          return { count: rows.length };
        }),
      },
      sede: {
        findFirst: (args) => read("sede-read", args, (target) => target.sedes.find((sede) => matches(sede, args.where)) ?? null),
        findMany: (args) => read("sede-list", args, (target) => target.sedes.filter((sede) => matches(sede, args.where))),
      },
      inventarioPrincipal: {
        findUnique: (args) => read("principal-read", args, (target) => target.principal.find((item) => matches(item, args.where)) ?? null),
        updateMany: (args) => write("principal-update-many", args, updateMany("principal", args)),
      },
      prestamoSede: {
        findMany: (args) => read("loan-read", args, (target) => target.loans.filter((loan) => matches(loan, args.where))),
        update: (args) => write("loan-update", args, update("loans", args)),
        updateMany: (args) => write("loan-update-many", args, updateMany("loans", args)),
        create: (args) => write("loan-create", args, create("loans", args)),
      },
      movimientoCajaSede: {
        findFirst: (args) => read("site-cash-read", args, (target) => target.siteCash.find((movement) => matches(movement, args.where)) ?? null),
        update: (args) => write("site-cash-update", args, update("siteCash", args)),
        updateMany: (args) => write("site-cash-update-many", args, updateMany("siteCash", args)),
        create: (args) => write("site-cash-create", args, create("siteCash", args)),
      },
      cajaMovimiento: { create: (args) => write("cash-create", args, create("cash", args)) },
      movimientoInventario: { create: (args) => write("history-create", args, create("history", args)) },
    };
  }

  const prisma = client(null);
  prisma.$transaction = async (callback, config) => {
    const transaction = { id: ++txNumber, draft: null, operations: [], releases: [] };
    calls.push({ name: "transaction", config });
    try {
      const result = await callback(client(transaction));
      transaction.operations.forEach((operation) => operation(state));
      return result;
    } finally {
      transaction.releases.forEach((release) => release());
    }
  };
  return { state, calls, prisma };
}

function paymentProbe(options = {}, user = admin) {
  const db = database(options);
  const iphoneData = { obtenerTrasladoIphonePorInventario: async () => null, ...options.iphoneData };
  const solicitudes = load("lib/inventario-pagos-proveedor.ts", {
    "@/lib/prisma": { __esModule: true, default: db.prisma },
    "@/lib/prestamos": prestamos,
  });
  const directo = load("lib/inventario-pago-directo-proveedor.ts", {
    "@/lib/prestamos": prestamos, "@/lib/bodega-iphone-data": iphoneData,
  });
  const identity = creditorProbe();
  const imports = {
    "next/server": responseMock,
    "@/lib/prisma": { __esModule: true, default: db.prisma },
    "@/lib/auth": { getSessionUser: async () => user },
    "@/lib/access-control": access, "@/lib/prestamos": prestamos,
    "@/lib/bodega-iphone-data": iphoneData,
    "@/lib/bodega-iphone-domain": { IPHONE_ANGIE: "IPHONE ANGIE" },
    "@/lib/inventario-pago-directo-proveedor": directo,
    "@/lib/inventario-pagos-proveedor": solicitudes,
    "@/lib/inventory-creditors": identity.helpers,
    "@/lib/cash-sede-policy": load("lib/cash-sede-policy.ts"),
  };
  const { POST } = load(paymentSource, imports);
  const patch = (actor, id, accion) => {
    const { PATCH } = load("app/api/inventario/pagos-proveedor/route.ts", {
      ...imports, "@/lib/auth": { getSessionUser: async () => actor },
    });
    return PATCH(new Request("https://qa.test/api/inventario/pagos-proveedor", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...(Array.isArray(id) ? { ids: id } : { id }), accion }),
    }));
  };
  const get = (actor, filtro = "") => {
    const { GET } = load("app/api/inventario/pagos-proveedor/route.ts", {
      ...imports, "@/lib/auth": { getSessionUser: async () => actor },
    });
    return GET(new Request("https://qa.test/api/inventario/pagos-proveedor" + filtro));
  };
  return {
    ...db, solicitudes, get,
    pay: (id = 10, extra = {}) => POST(new Request("https://qa.test/api/inventario/pagar-deuda", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...extra }) })),
    patch,
  };
}

function creditorProbe() {
  const catalog = new Map();
  const calls = [];
  let nextId = 1;
  let failEnsure = false;
  const prisma = {
    async $executeRaw(strings, ...values) {
      const sql = strings.join("?");
      calls.push({ sql, values: copy(values) });
      if (sql.includes("CREATE TABLE")) {
        if (failEnsure) { failEnsure = false; throw new Error("DDL temporalmente no disponible"); }
        assert.match(sql, /COLLATE "C"/);
        assert.match(sql, /UNIQUE \("origen", "nombre"\)/);
        return 0;
      }
      assert.match(sql, /ON CONFLICT \("origen", "nombre"\) DO NOTHING/);
      assert.match(sql, /ORDER BY "nombre" COLLATE "C"/);
      const [origin, names] = values;
      for (const nombre of names) {
        const key = JSON.stringify([origin, nombre]);
        if (!catalog.has(key)) catalog.set(key, { id: nextId++, nombre });
      }
      return names.length;
    },
    async $queryRaw(strings, ...values) {
      calls.push({ sql: strings.join("?"), values: copy(values) });
      const [origin, names] = values;
      return names.map((nombre) => catalog.get(JSON.stringify([origin, nombre]))).filter(Boolean).map(copy);
    },
  };
  const helpers = load("lib/inventory-creditors.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma }, "@/lib/prestamos": prestamos,
  });
  return { catalog, calls, helpers, prisma, failNextEnsure: () => { failEnsure = true; } };
}

test("IDs de acreedor persistentes conservan etiquetas históricas exactas sin fusionar similares", async () => {
  const probe = creditorProbe();
  const names = ["Proveedor Finser", "PROVEEDOR FINSER", "Proveedor Finser ", "Proveedor Fínser", "Proveedor 'Especial'; DROP TABLE X; --"];
  const first = await probe.helpers.resolverIdentidadesAcreedores(names.map((deboA) => ({ deboA })));
  assert.equal(new Set([...first.values()].map((entry) => entry.id)).size, names.length);
  const second = await probe.helpers.resolverIdentidadesAcreedores([...names].reverse().map((deboA) => ({ deboA })));
  for (const nombre of names) assert.deepEqual(second.get(nombre), first.get(nombre));
  const [third, fourth] = await Promise.all([
    probe.helpers.resolverIdentidadesAcreedores([{ deboA: "Proveedor nuevo" }]),
    probe.helpers.resolverIdentidadesAcreedores([{ deboA: "Proveedor nuevo" }]),
  ]);
  assert.deepEqual(third.get("Proveedor nuevo"), fourth.get("Proveedor nuevo"));
  assert.equal(probe.catalog.size, names.length + 1);
  assert.equal(probe.calls.filter((call) => call.sql.includes("CREATE TABLE")).length, 1);
  assert.ok(probe.calls.every((call) => !call.sql.includes(names.at(-1))), "Los nombres se envían como parámetros, nunca como SQL");
  const restarted = load("lib/inventory-creditors.ts", {
    "@/lib/prisma": { __esModule: true, default: probe.prisma }, "@/lib/prestamos": prestamos,
  });
  const afterRestart = await restarted.resolverIdentidadesAcreedores(names.map((deboA) => ({ deboA })));
  for (const nombre of names) assert.deepEqual(afterRestart.get(nombre), first.get(nombre));
  assert.equal(probe.catalog.size, names.length + 1);
});

test("ausencia de acreedor no crea un ID ficticio y ensure fallido puede recuperarse", async () => {
  const empty = creditorProbe();
  const result = await empty.helpers.resolverIdentidadesAcreedores([{ deboA: null }, {}, { deboA: "" }, { deboA: "   " }]);
  assert.equal(result.size, 0);
  assert.equal(empty.calls.length, 0);
  const recovering = creditorProbe();
  recovering.failNextEnsure();
  await assert.rejects(recovering.helpers.resolverIdentidadesAcreedores([{ deboA: "Proveedor Finser" }]));
  const restored = await recovering.helpers.resolverIdentidadesAcreedores([{ deboA: "Proveedor Finser" }]);
  assert.ok(restored.get("Proveedor Finser").id > 0);
  assert.equal(recovering.calls.filter((call) => call.sql.includes("CREATE TABLE")).length, 2);
});

test("saldo pendiente conserva costo completo sólo en DEUDA y no descuenta solicitudes sin aprobar", () => {
  const { helpers } = creditorProbe();
  for (const estadoFinanciero of ["DEUDA", "deuda", " DEUDA "]) {
    assert.equal(helpers.obtenerSaldoPendienteInventario({ estadoFinanciero, costo: 123_456.75 }), 123_456.75);
  }
  for (const estadoFinanciero of ["PAGO", "CANCELADO", null]) {
    assert.equal(helpers.obtenerSaldoPendienteInventario({ estadoFinanciero, costo: 123_456.75 }), 0);
  }
  assert.equal(helpers.obtenerSaldoPendienteInventario({ estadoFinanciero: "DEUDA", costo: -12.5 }), -12.5, "No se cambia la fórmula existente ni se inventa un saldo");
});

test("GET incorpora IDs reales y saldo sin cambiar cobertura, IMEI, origen, factura ni destino", async () => {
  const identity = creditorProbe();
  const rawItems = [
    { ...equipo, tipoProducto: "TELEFONIA", distribuidor: "Original", facturaStandItem: { factura: { id: 6, estado: "EMITIDA", siigoInvoiceName: "FV6", siigoInvoiceUrl: "https://qa.test/fv6", siigoInvoiceError: null } } },
    { ...equipo, id: 11, deboA: "PROVEEDOR FINSER", estadoActual: "PRESTAMO", estadoFinanciero: "PAGO", facturaStandItem: null },
    { ...equipo, id: 12, deboA: null, facturaStandItem: null },
  ];
  for (const rolNombre of ["ADMIN", "AUDITOR", "SUPERVISOR"]) {
    const db = database({ items: rawItems, loans: [{ id: 8, imei: equipo.imei, sedeOrigenId: 1, sedeDestinoId: 2, estado: "APROBADO" }] });
    const route = load("app/api/inventario/route.ts", {
      "next/server": responseMock, "@/lib/prisma": { __esModule: true, default: db.prisma },
      "@/lib/auth": { getSessionUser: async () => ({ ...admin, rolNombre }) },
      "@/lib/access-control": access, "@/lib/prestamos": prestamos, "@/lib/sedes": load("lib/sedes.ts"), "@/lib/product-types": load("lib/product-types.ts"),
      "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} }, "@/lib/inventory-creditors": identity.helpers,
      "@/lib/inventory-intake-registration": {},
      "@/lib/iva-compras": { comprasPorEquipo: async () => new Map() },
      "@/lib/inventory-intake-access": {},
      "@/lib/inventory-intake-policy": {},
      "@/lib/active-operational-entities": load("lib/active-operational-entities.ts"),
      "@/lib/inventario-pagos-proveedor": { listarSolicitudesPagoProveedorPendientes: async () => [] },
      "@/lib/bodega-iphone-data": { obtenerTrasladosIphone: async () => [] },
    });
    const result = await route.GET(new Request("https://qa.test/api/inventario?sedeId=1"));
    assert.equal(result.status, 200);
    const data = await result.json();
    assert.equal(data.length, 3);
    assert.notEqual(data[0].acreedorId, data[1].acreedorId);
    assert.equal(data[0].acreedorNombre, equipo.deboA);
    assert.equal(data[0].deudaPendiente, equipo.costo);
    assert.equal(data[1].deudaPendiente, 0);
    assert.equal(data[2].acreedorId, null);
    assert.equal(data[2].acreedorNombre, null);
    assert.equal(data[2].deudaPendiente, equipo.costo);
    assert.equal(data[0].imei, "000000000000010");
    assert.equal(data[0].facturaStand.nombre, "FV6");
    assert.equal(data[1].prestamoDestino.id, 2);
    assert.deepEqual(db.calls.find((call) => call.name === "inventory-list").args.where, { sedeId: 1 });
  }
});

test("GET y pago rechazan sesión/perfiles antes de consultar o crear metadatos", async () => {
  for (const user of [null, { ...admin, perfilTipo: "VENDEDOR" }, { ...admin, perfilTipo: "APOYO_OPERATIVO" }, { ...admin, perfilTipo: "FACTURADOR" }]) {
    const probe = paymentProbe({}, user);
    const result = await probe.pay();
    assert.equal(result.status, user ? 403 : 401);
    assert.equal(probe.calls.length, 0);
    let metadataCalls = 0;
    const route = load("app/api/inventario/route.ts", {
      "next/server": responseMock, "@/lib/prisma": { __esModule: true, default: probe.prisma },
      "@/lib/auth": { getSessionUser: async () => user }, "@/lib/access-control": access, "@/lib/prestamos": prestamos,
      "@/lib/sedes": load("lib/sedes.ts"), "@/lib/product-types": load("lib/product-types.ts"),
      "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => { metadataCalls++; } },
      "@/lib/inventory-creditors": { resolverIdentidadesAcreedores: async () => { metadataCalls++; } },
      "@/lib/inventory-intake-registration": {},
      "@/lib/iva-compras": { comprasPorEquipo: async () => new Map() },
      "@/lib/inventory-intake-access": {},
      "@/lib/inventory-intake-policy": {},
      "@/lib/active-operational-entities": load("lib/active-operational-entities.ts"),
      "@/lib/inventario-pagos-proveedor": { listarSolicitudesPagoProveedorPendientes: async () => [] },
      "@/lib/bodega-iphone-data": { obtenerTrasladosIphone: async () => [] },
    });
    assert.equal((await route.GET(new Request("https://qa.test/api/inventario"))).status, user ? 403 : 401);
    assert.equal(metadataCalls, 0);
  }
});

test("pago ordinario conserva importe servidor, permisos de sede y estados operativos originales", async () => {
  for (const rolNombre of ["ADMIN", "AUDITOR", "SUPERVISOR"]) {
    for (const estadoActual of ["BODEGA", "VENDIDO", "TRASLADO", "PRESTAMO_PAGO"]) {
      const probe = paymentProbe({ items: [{ ...equipo, estadoActual }] }, { ...admin, rolNombre });
      const response = await probe.pay(10, { costo: 1, deudaPendiente: 1, sedeId: 999 });
      assert.equal(response.status, 200);
      assert.equal(probe.state.cash.length, 1);
      assert.equal(probe.state.cash[0].valor, equipo.costo);
      assert.equal(probe.state.cash[0].sedeId, equipo.sedeId);
      assert.equal(probe.state.items[0].estadoActual, estadoActual);
      assert.equal(probe.state.items[0].estadoFinanciero, "PAGO");
      assert.equal(probe.state.items[0].deboA, null);
      assert.equal(probe.state.history[0].tipoMovimiento, "PAGO_DEUDA_INVENTARIO");
    }
  }
  const otherSite = paymentProbe({ items: [{ ...equipo, sedeId: 2 }] }, { ...admin, rolNombre: "SUPERVISOR" });
  assert.equal((await otherSite.pay()).status, 403);
  assert.equal(otherSite.calls.filter((call) => call.write).length, 0);
});

test("sedes solo inventario pagan deuda sin egreso operativo en ninguna rama, según el flag real y no el nombre", async () => {
  for (const soloInventarioPorCobrar of [true, false]) {
    for (const nombre of ["STAND QA", "SEDE INVENTARIO SIN NOMBRE STAND"]) {
      for (const estadoActual of ["BODEGA", "VENDIDO", "TRASLADO", "PRESTAMO_PAGO", "PRESTAMO"]) {
        const item = { ...equipo, estadoActual, sede: { ...equipo.sede, nombre, soloInventarioPorCobrar } };
        const probe = paymentProbe({ items: [item] });
        const response = await probe.pay(10, { soloInventarioPorCobrar: !soloInventarioPorCobrar, costo: 1 });
        assert.equal(response.status, 200);
        assert.equal(probe.state.cash.length, soloInventarioPorCobrar ? 0 : 1);
        if (!soloInventarioPorCobrar) assert.equal(probe.state.cash[0].valor, equipo.costo);
        assert.equal(probe.state.history.length, 1);
        assert.equal(probe.state.history[0].tipoMovimiento, "PAGO_DEUDA_INVENTARIO");
        assert.equal(probe.state.history[0].estadoFinanciero, "PAGO");
        if (estadoActual !== "PRESTAMO") assert.equal(probe.state.items[0].estadoFinanciero, "PAGO");
        const query = probe.calls.find(call => call.name === "inventory-read");
        assert.equal(query.args.select.sede.select.soloInventarioPorCobrar, true);
        assert.ok(query.transaction, "La configuración se consulta dentro de la transacción del pago");
      }
    }
  }
});

test("pago preserva todos los bloqueos de deuda y estado, sin egresos ni historial", async () => {
  for (const fixture of [
    { ...equipo, estadoFinanciero: "PAGO" }, { ...equipo, estadoFinanciero: "CANCELADO" },
    { ...equipo, estadoActual: "PENDIENTE" }, { ...equipo, estadoActual: "GARANTIA" },
    { ...equipo, estadoActual: "PRESTAMO_POR_ACEPTAR" }, { ...equipo, deboA: "SEDE 2" },
    { ...equipo, estadoActual: "PRESTAMO", deboA: null },
  ]) {
    const probe = paymentProbe({ items: [fixture] });
    assert.equal((await probe.pay()).status, 400);
    assert.equal(probe.calls.filter((call) => call.write).length, 0);
  }
  const absent = paymentProbe({ items: [] });
  assert.equal((await absent.pay()).status, 404);
  assert.equal(absent.calls.filter((call) => call.write).length, 0);
});

test("equipo prestado mantiene cuenta por cobrar o elimina sólo el registro informativo como antes", async () => {
  for (const outgoing of [false, true]) {
    const probe = paymentProbe({ items: [{ ...equipo, estadoActual: "PRESTAMO" }], loans: outgoing ? [{ id: 80, imei: equipo.imei, sedeOrigenId: 1, sedeDestinoId: 2, estado: "APROBADO" }] : [] });
    assert.equal((await probe.pay()).status, 200);
    assert.equal(probe.state.cash[0].valor, equipo.costo);
    assert.equal(probe.state.items.length, outgoing ? 1 : 0);
    if (outgoing) {
      assert.equal(probe.state.items[0].estadoActual, "PRESTAMO");
      assert.equal(probe.state.items[0].estadoFinanciero, "PAGO");
      assert.equal(probe.state.loans[0].estado, "APROBADO");
    }
  }
});

test("pago ordinario conserva cierre de préstamos, principal y anulación de pendientes asociados", async () => {
  for (const principal of [false, true]) {
    // A principal item held by Bodega Principal is paid directly, while items
    // held by a destination site follow the separate approval branch below.
    const item = principal ? { ...equipo, sedeId: 99, inventarioPrincipalId: 50 } : equipo;
    const probe = paymentProbe({
      items: [item, { ...equipo, id: 20, sedeId: 2, estadoActual: "PRESTAMO" }],
      loans: [{ id: 80, imei: equipo.imei, sedeOrigenId: 2, sedeDestinoId: item.sedeId, estado: "APROBADO" }],
      siteCash: [{ id: 90, prestamoId: 80, tipo: "PENDIENTE_APROBACION" }],
      principal: principal ? [{ id: 50, imei: equipo.imei, estado: "PRESTAMO" }] : [],
    });
    assert.equal((await probe.pay()).status, 200);
    assert.equal(probe.state.items.length, 1);
    assert.equal(probe.state.loans[0].estado, "PAGADO");
    assert.equal(probe.state.siteCash[0].tipo, "ANULADO");
    assert.equal(probe.state.cash[0].valor, equipo.costo);
    if (principal) {
      assert.equal(probe.state.principal[0].estado, "PAGO");
      assert.equal(probe.state.principal[0].estadoCobro, "PAGADO");
    }
  }
});

test("deuda principal solicita aprobación sin cambiar saldo ni registrar egreso; rechaza pendiente duplicado", async () => {
  const fixture = { ...equipo, origen: "PRINCIPAL", inventarioPrincipalId: 50 };
  const probe = paymentProbe({ items: [fixture], principal: [{ id: 50, imei: equipo.imei, estado: "PRESTAMO" }] });
  const first = await probe.pay();
  assert.equal(first.status, 200);
  assert.match((await first.json()).mensaje, /Bodega principal debe aprobarla/);
  assert.equal(probe.state.cash.length, 0);
  assert.equal(probe.state.items[0].estadoFinanciero, "DEUDA");
  assert.equal(probe.state.loans[0].estado, "PAGO_PENDIENTE_APROBACION");
  assert.equal(probe.state.loans[0].montoPago, equipo.costo);
  assert.equal(probe.state.siteCash[0].valor, equipo.costo);
  assert.equal(probe.state.siteCash[0].tipo, "PENDIENTE_APROBACION");
  assert.equal((await probe.pay()).status, 400);
  assert.equal(probe.state.loans.length, 1);
  assert.equal(probe.state.siteCash.length, 1);
  assert.equal(probe.state.history.length, 1);
});

test("dos pagos simultáneos del mismo registro generan exactamente un egreso", { skip: baseline }, async () => {
  for (const estadoActual of ["BODEGA", "VENDIDO", "PRESTAMO", "TRASLADO", "PRESTAMO_PAGO"]) {
    const probe = paymentProbe({ items: [{ ...equipo, estadoActual }] });
    const responses = await Promise.all([probe.pay(), probe.pay()]);
    assert.equal(responses.filter((response) => response.status === 200).length, 1);
    assert.equal(responses.filter((response) => [400, 404].includes(response.status)).length, 1);
    assert.equal(probe.state.cash.length, 1);
    assert.equal(probe.state.cash[0].valor, equipo.costo);
    assert.equal(probe.state.history.length, 1);
    assert.ok(probe.calls.filter((call) => call.name.endsWith("-read")).every((call) => call.transaction !== null));
  }
});

test("dos solicitudes simultáneas hacia principal generan una única aprobación pendiente", { skip: baseline }, async () => {
  for (const existingLoan of [false, true]) {
    const probe = paymentProbe({
      items: [{ ...equipo, origen: "PRINCIPAL", inventarioPrincipalId: 50 }], principal: [{ id: 50, imei: equipo.imei }],
      loans: existingLoan ? [{ id: 80, imei: equipo.imei, sedeOrigenId: 99, sedeDestinoId: 1, estado: "APROBADO" }] : [],
    });
    const responses = await Promise.all([probe.pay(), probe.pay()]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 400]);
    assert.equal(probe.state.loans.length, 1);
    assert.equal(probe.state.siteCash.length, 1);
    assert.equal(probe.state.history.length, 1);
    assert.equal(probe.state.cash.length, 0);
  }
});

test("saldo, estado y sede se revalidan después del bloqueo, sin utilizar información previa", { skip: baseline }, async () => {
  const currentCost = paymentProbe({ beforeLock: (state) => { state.items[0].costo = 876_543.21; } });
  assert.equal((await currentCost.pay(10, { deudaPendiente: 1 })).status, 200);
  assert.equal(currentCost.state.cash[0].valor, 876_543.21);
  for (const change of [
    (state) => { state.items[0].estadoFinanciero = "PAGO"; },
    (state) => { state.items[0].sedeId = 2; },
    (state) => { state.items[0].estadoActual = "GARANTIA"; },
    (state) => { state.items = []; },
  ]) {
    const probe = paymentProbe({ beforeLock: change }, { ...admin, rolNombre: "SUPERVISOR" });
    assert.ok([400, 403, 404].includes((await probe.pay()).status));
    assert.equal(probe.calls.filter((call) => call.write).length, 0);
  }
});

test("fallo intermedio revierte egreso, estado e historial y permite reintento sin duplicados", async () => {
  const probe = paymentProbe({ failWrite: "history-create", failOnce: true });
  assert.equal((await probe.pay()).status, 500);
  assert.equal(probe.state.items[0].estadoFinanciero, "DEUDA");
  assert.equal(probe.state.cash.length, 0);
  assert.equal(probe.state.history.length, 0);
  assert.equal((await probe.pay()).status, 200);
  assert.equal(probe.state.items[0].estadoFinanciero, "PAGO");
  assert.equal(probe.state.cash.length, 1);
  assert.equal(probe.state.history.length, 1);
});
test("Angie y Finser históricos solicitan aprobación en todos los estados admitidos", async () => {
  for (const deboA of ["iPhone Angie", "Proveedor IPHONE ANGIE", "ANGIE", "Proveedor Finser", " PROVEEDOR FINSER ", "Proveedor Fínser"]) {
    assert.equal(prestamos.esProveedorPagoRequiereAprobacion(deboA), true);
    for (const estadoActual of ["BODEGA", "VENDIDO", "PRESTAMO", "TRASLADO", "PRESTAMO_PAGO"]) {
      const item = { ...equipo, deboA, estadoActual };
      const probe = paymentProbe({ items: [item] }, { ...admin, rolNombre: "SUPERVISOR" });
      const response = await probe.pay(10, { costo: 1, sedeId: 999 });
      assert.equal(response.status, 200);
      assert.equal(probe.state.items[0].estadoFinanciero, "DEUDA");
      assert.equal(probe.state.items[0].costo, equipo.costo);
      assert.equal(probe.state.items[0].deboA, deboA);
      assert.equal(probe.state.cash.length, 0);
      assert.equal(probe.state.loans.length, 0);
      assert.equal(probe.state.siteCash.length, 0);
      const { solicitudId } = await response.json();
      const solicitud = probe.state.solicitudes[0];
      assert.equal(solicitud.id, solicitudId);
      assert.equal(solicitud.acreedor, deboA);
      assert.equal(solicitud.valor, equipo.costo);
      assert.equal(solicitud.solicitadoPorId, admin.id);
      assert.equal(solicitud.estado, "PENDIENTE");
      const approved = await probe.patch(admin, solicitudId, "APROBAR");
      assert.equal(approved.status, 200);
      assert.equal(probe.state.solicitudes[0].estado, "APROBADA");
      assert.equal(probe.state.solicitudes[0].resueltoPorId, admin.id);
      const ingresoFinser = prestamos.esAcreedorPagoFinser(deboA);
      assert.equal(probe.state.cash.length, 2);
      assert.equal(probe.state.cash.find((row) => row.tipo === "EGRESO").valor, equipo.costo);
      const ingreso = probe.state.cash.find((row) => row.tipo === "INGRESO");
      assert.equal(ingreso.valor, equipo.costo);
      assert.equal(ingreso.concepto, ingresoFinser ? "PAGO PRESTAMO ENTRE SEDES" : "INGRESO BODEGA IPHONE");
      assert.equal(ingreso.sedeId, 99);
      assert.equal(probe.state.siteCash.length, 0);
      assert.equal(probe.state.loans.length, 0);
      if (estadoActual === "PRESTAMO") assert.equal(probe.state.items.length, 0);
      else {
        assert.equal(probe.state.items[0].estadoFinanciero, "PAGO");
        assert.equal(probe.state.items[0].estadoActual, estadoActual);
      }
    }
  }
  assert.equal(prestamos.esProveedorPagoRequiereAprobacion("Proveedor Finser y terceros"), false);
  assert.equal(prestamos.esProveedorPagoRequiereAprobacion("Proveedor Angie celular"), false);
});

test("solicitud concurrente y doble aprobación de Finser crean exactamente un egreso", async () => {
  const probe = paymentProbe({ items: [{ ...equipo, deboA: "Proveedor Finser" }] });
  const results = await Promise.all([probe.pay(), probe.pay()]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  assert.equal(probe.state.solicitudes.length, 1);
  assert.equal(probe.state.cash.length, 0);
  assert.equal((await probe.solicitudes.listarSolicitudesPagoProveedorPendientes()).length, 1);
  assert.equal((await probe.solicitudes.listarSolicitudesPagoProveedorPendientes({ sedeId: 2 })).length, 0);
  assert.equal((await probe.solicitudes.listarSolicitudesPagoProveedorPendientes({ inventarioIds: [] })).length, 0);
  assert.equal(await probe.solicitudes.contarSolicitudesPagoProveedorPendientes({ sedeId: 1 }), 1);
  const id = probe.state.solicitudes[0].id;
  const resolutions = await Promise.all([probe.patch(admin, id, "APROBAR"), probe.patch(admin, id, "APROBAR")]);
  assert.deepEqual(resolutions.map((result) => result.status).sort(), [200, 409]);
  assert.equal(probe.state.cash.length, 2);
  assert.equal(probe.state.cash.filter((row) => row.tipo === "EGRESO").length, 1);
  assert.equal(probe.state.cash.filter((row) => row.tipo === "INGRESO").length, 1);
  assert.equal(probe.state.history.length, 1);
  assert.equal(await probe.solicitudes.contarSolicitudesPagoProveedorPendientes(), 0);
});

test("solo administrador central resuelve pagos, rechazo conserva deuda y habilita nueva solicitud", async () => {
  const probe = paymentProbe({ items: [{ ...equipo, deboA: "Proveedor IPHONE ANGIE" }] });
  assert.equal((await probe.pay()).status, 200);
  const id = probe.state.solicitudes[0].id;
  for (const actor of [null, { ...admin, rolNombre: "SUPERVISOR" }, { ...admin, rolNombre: "AUDITOR" }, { ...admin, perfilTipo: "BODEGA" }]) {
    for (const accion of ["APROBAR", "RECHAZAR"]) {
      const response = await probe.patch(actor, id, accion);
      assert.equal(response.status, actor ? 403 : 401);
    }
  }
  assert.equal((await probe.patch(admin, id, "RECHAZAR")).status, 200);
  assert.equal(probe.state.solicitudes[0].estado, "RECHAZADA");
  assert.equal(probe.state.items[0].estadoFinanciero, "DEUDA");
  assert.equal(probe.state.cash.length, 0);
  assert.equal((await probe.pay()).status, 200);
  assert.equal(probe.state.solicitudes.length, 2);
  assert.notEqual(probe.state.solicitudes[1].id, id);
  assert.equal((await probe.patch(admin, id, "APROBAR")).status, 409);
});

test("aprobar revalida deuda, acreedor, costo, vínculo y sede, y tolera la venta del equipo", async () => {
  for (const change of [
    (state) => { state.items[0].costo++; },
    (state) => { state.items[0].deboA = "Proveedor diferente"; },
    (state) => { state.items[0].sedeId = 2; },
    (state) => { state.items[0].estadoFinanciero = "PAGO"; },
    (state) => { state.items[0].estadoActual = "GARANTIA"; },
    (state) => { state.principal.push({ id: 70, imei: equipo.imei }); },
    (state) => { state.items = []; },
  ]) {
    const probe = paymentProbe({ items: [{ ...equipo, deboA: "Proveedor Finser" }] });
    assert.equal((await probe.pay()).status, 200);
    const id = probe.state.solicitudes[0].id;
    change(probe.state);
    assert.equal((await probe.patch(admin, id, "APROBAR")).status, 409);
    assert.equal(probe.state.solicitudes[0].estado, "PENDIENTE");
    assert.equal(probe.state.cash.length, 0);
    assert.equal((await probe.patch(admin, id, "RECHAZAR")).status, 200);
  }
  const sold = paymentProbe({ items: [{ ...equipo, deboA: "Proveedor Finser" }] });
  assert.equal((await sold.pay()).status, 200);
  sold.state.items[0].estadoActual = "VENDIDO";
  assert.equal((await sold.patch(admin, sold.state.solicitudes[0].id, "APROBAR")).status, 200);
  assert.equal(sold.state.items[0].estadoActual, "VENDIDO");
  assert.equal(sold.state.items[0].estadoFinanciero, "PAGO");
});

test("fallo final de aprobación revierte egreso y resolución; permite reintentarlo", async () => {
  const probe = paymentProbe({
    items: [{ ...equipo, deboA: "Proveedor Finser" }],
    failWrite: "solicitud-resolver", failOnce: true,
  });
  assert.equal((await probe.pay()).status, 200);
  const id = probe.state.solicitudes[0].id;
  assert.equal((await probe.patch(admin, id, "APROBAR")).status, 500);
  assert.equal(probe.state.cash.length, 0);
  assert.equal(probe.state.history.length, 0);
  assert.equal(probe.state.items[0].estadoFinanciero, "DEUDA");
  assert.equal(probe.state.solicitudes[0].estado, "PENDIENTE");
  assert.equal((await probe.patch(admin, id, "APROBAR")).status, 200);
  assert.equal(probe.state.cash.length, 2);
});

test("vínculo real iPhone con alias conserva solicitud en préstamos y no crea solicitud externa", async () => {
  const fixture = { ...equipo, deboA: "Proveedor IPHONE ANGIE", origen: "BODEGA_IPHONE" };
  const eventos = [];
  const probe = paymentProbe({
    items: [fixture], loans: [{ id: 80, imei: equipo.imei, sedeOrigenId: 99, sedeDestinoId: 1, estado: "APROBADO", costo: 654_000 }],
    iphoneData: {
      obtenerTrasladoIphonePorInventario: async () => ({ estado: "RECIBIDO", prestamoId: 80, inventarioSedeId: 10, equipoId: 55 }),
      agregarEventoIphone: async (...args) => eventos.push(args),
    },
  });
  assert.equal((await probe.pay()).status, 200);
  assert.equal(probe.state.solicitudes.length, 0);
  assert.equal(probe.state.loans[0].estado, "PAGO_PENDIENTE_APROBACION");
  assert.equal(probe.state.siteCash[0].tipo, "PENDIENTE_APROBACION");
  assert.equal(probe.state.cash.length, 0);
  assert.equal(eventos.length, 1);
});

function finserLote(deboA = "Proveedor FINSER", sedeId = 8, soloInventarioPorCobrar = false) {
  return [2_800_000, 2_800_000, 2_800_000, 2_800_000, 2_800_000, 2_800_000, 2_884_000].map((costo, index) => ({
    ...equipo, id: 40 + index, imei: String(900 + index).padStart(15, "0"),
    sedeId, sede: { nombre: sedeId === 99 ? "BODEGA PRINCIPAL" : "SEDE 8", soloInventarioPorCobrar },
    estadoActual: index % 2 ? "VENDIDO" : "BODEGA", costo, deboA,
  }));
}

async function solicitarLote(probe, items) {
  for (const item of items) assert.equal((await probe.pay(item.id)).status, 200);
  return probe.state.solicitudes.map((solicitud) => solicitud.id);
}

test("GET conserva identidad de acreedores, cobertura participante y facultad central", async () => {
  const items = [
    { ...equipo, deboA: "Proveedor FINSER" },
    { ...equipo, id: 11, imei: "000000000000011", deboA: "Proveedor Finser" },
    { ...equipo, id: 12, imei: "000000000000012", deboA: "iPhone Angie", sedeId: 2 },
  ];
  const probe = paymentProbe({ items });
  await solicitarLote(probe, items);
  const result = await probe.get(admin);
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.length, 3);
  assert.notEqual(data[0].acreedorId, data[1].acreedorId);
  assert.ok(data.every((row) => row.acreedorId && row.puedeAprobar));
  assert.equal(data[0].sedeNombre, "SEDE 1");
  assert.equal(data[2].sedeNombre, "SEDE 2");
  assert.equal(data[0].destinoPagoId, 99);
  assert.equal(data[2].destinoPagoId, null);
  assert.equal(data[2].destinoPago, "Bodega iPhone");
  assert.equal((await (await probe.get(admin, "?sedeId=2")).json()).length, 1);
  assert.equal((await (await probe.get(admin, "?sedeId=99")).json()).length, 2);
  const auditor = { ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" };
  const aud = await (await probe.get(auditor)).json();
  assert.equal(aud.length, 3);
  assert.ok(aud.every((row) => !row.puedeAprobar));
  const supervisor = { ...admin, rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA" };
  const own = await (await probe.get(supervisor)).json();
  assert.equal(own.length, 2);
  assert.ok(own.every((row) => !row.puedeAprobar && row.sedeId === 1));
  assert.deepEqual(await (await probe.get(supervisor, "?sedeId=2")).json(), []);
  const bodega = { ...admin, rolNombre: "BODEGA", perfilTipo: "BODEGA", sedeId: 99 };
  assert.deepEqual(await (await probe.get(bodega)).json(), []);
  assert.equal((await probe.get({ ...admin, perfilTipo: "VENDEDOR" })).status, 403);
  assert.equal((await probe.get(null)).status, 401);
});

test("lote de 7 Finser por $19.684.000 genera un ingreso y un egreso, con auditoría por equipo", async () => {
  for (const acreedor of ["Proveedor FINSER", "Proveedor Finser"]) {
    const items = finserLote(acreedor);
    const probe = paymentProbe({ items });
    const ids = await solicitarLote(probe, items);
    assert.equal(probe.state.cash.length, 0);
    const response = await probe.patch(admin, [...ids].reverse(), "APROBAR");
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.total, 19_684_000);
    assert.equal(data.cantidad, 7);
    assert.match(data.mensaje, /Bodega principal/);
    assert.deepEqual(probe.state.cash.map(({ tipo, concepto, sedeId, valor }) => ({ tipo, concepto, sedeId, valor })), [
      { tipo: "INGRESO", concepto: "PAGO PRESTAMO ENTRE SEDES", sedeId: 99, valor: 19_684_000 },
      { tipo: "EGRESO", concepto: "PAGO PRESTAMO ENTRE SEDES", sedeId: 8, valor: 19_684_000 },
    ]);
    for (const id of ids) assert.ok(probe.state.cash.every((row) => row.descripcion.includes("#" + id)));
    assert.equal(probe.state.history.length, 7);
    assert.ok(probe.state.history.every((row) => row.tipoMovimiento === "PAGO_DEUDA_INVENTARIO"));
    assert.deepEqual(probe.state.items.map((row) => row.estadoActual), items.map((row) => row.estadoActual));
    assert.ok(probe.state.items.every((row) => row.estadoFinanciero === "PAGO"));
    assert.ok(probe.state.solicitudes.every((row) => row.estado === "APROBADA"));
    assert.equal(probe.state.loans.length, 0);
    assert.equal(probe.state.siteCash.length, 0);
    assert.equal((await probe.patch(admin, ids, "APROBAR")).status, 409);
    assert.equal(probe.state.cash.length, 2);
  }
});

test("Finser conserva reglas de caja; Angie abona Bodega iPhone incluso desde Bodega principal y sedes solo inventario", async () => {
  for (const [deboA, sedeId, soloInventario, tipos] of [
    ["Proveedor FINSER", 8, true, ["INGRESO"]], ["Proveedor FINSER", 99, false, ["EGRESO"]],
    ["iPhone Angie", 8, false, ["INGRESO", "EGRESO"]], ["Proveedor IPHONE ANGIE", 8, false, ["INGRESO", "EGRESO"]],
    ["Proveedor IPHONE ANGIE", 8, true, ["INGRESO"]], ["Proveedor IPHONE ANGIE", 99, false, ["INGRESO", "EGRESO"]],
  ]) {
    const items = finserLote(deboA, sedeId, soloInventario);
    const probe = paymentProbe({ items });
    const ids = await solicitarLote(probe, items);
    assert.equal((await probe.patch(admin, ids, "APROBAR")).status, 200);
    assert.deepEqual(probe.state.cash.map((row) => row.tipo), tipos);
    assert.equal(probe.state.cash[0].sedeId, 99);
    assert.equal(probe.state.cash[0].valor, 19_684_000);
    if (prestamos.esAcreedorPagoIphoneAngie(deboA)) {
      const [ingreso, egreso] = probe.state.cash;
      assert.equal(ingreso.concepto, "INGRESO BODEGA IPHONE");
      assert.match(ingreso.descripcion, /Bodega iPhone/);
      for (const id of ids) assert.ok(ingreso.descripcion.includes("#" + id));
      if (egreso) assert.equal(egreso.concepto, "PAGO DEUDA INVENTARIO");
      assert.equal((await probe.patch(admin, ids, "APROBAR")).status, 409);
      assert.deepEqual(probe.state.cash.map((row) => row.tipo), tipos);
    }
  }
});

test("lote exige identidad exacta, misma sede e IDs válidos; permite rechazo atómico", async () => {
  const items = [
    ...finserLote(),
    { ...equipo, id: 11, imei: "000000000000011", sedeId: 8, deboA: "Proveedor Finser" },
    { ...equipo, id: 12, imei: "000000000000012", sedeId: 2, deboA: "Proveedor FINSER" },
  ];
  const probe = paymentProbe({ items });
  const ids = await solicitarLote(probe, items);
  for (const invalid of [[ids[0], ids[7]], [ids[0], ids[8]], [ids[0], false], [ids[0], 999]]) {
    assert.ok([400, 404].includes((await probe.patch(admin, invalid, "APROBAR")).status));
  }
  assert.equal(probe.state.cash.length, 0);
  assert.ok(probe.state.solicitudes.every((row) => row.estado === "PENDIENTE"));
  assert.equal((await probe.patch(admin, ids.slice(0, 7), "RECHAZAR")).status, 200);
  assert.ok(probe.state.solicitudes.slice(0, 7).every((row) => row.estado === "RECHAZADA"));
  assert.ok(probe.state.items.every((row) => row.estadoFinanciero === "DEUDA"));
  assert.equal(probe.state.cash.length, 0);
});

test("lote revierte todas las escrituras ante fallo o dato cambiado y evita aprobaciones solapadas", async () => {
  for (const failWrite of ["history-create", "cash-create", "solicitud-resolver"]) {
    const items = finserLote();
    const probe = paymentProbe({ items, failWrite, failOnce: true });
    const ids = await solicitarLote(probe, items);
    assert.equal((await probe.patch(admin, ids, "APROBAR")).status, 500);
    assert.ok(probe.state.items.every((row) => row.estadoFinanciero === "DEUDA"));
    assert.ok(probe.state.solicitudes.every((row) => row.estado === "PENDIENTE"));
    assert.equal(probe.state.cash.length, 0);
    assert.equal(probe.state.history.length, 0);
    assert.equal((await probe.patch(admin, ids, "APROBAR")).status, 200);
    assert.equal(probe.state.cash.length, 2);
  }
  const items = finserLote();
  const stale = paymentProbe({ items });
  const ids = await solicitarLote(stale, items);
  stale.state.items[6].costo++;
  assert.equal((await stale.patch(admin, ids, "APROBAR")).status, 409);
  assert.ok(stale.state.items.every((row) => row.estadoFinanciero === "DEUDA"));
  assert.equal(stale.state.cash.length, 0);
  const simultaneous = paymentProbe({ items });
  const concurrentIds = await solicitarLote(simultaneous, items);
  const resultados = await Promise.all([
    simultaneous.patch(admin, concurrentIds, "APROBAR"),
    simultaneous.patch(admin, [...concurrentIds].reverse(), "APROBAR"),
  ]);
  assert.deepEqual(resultados.map((result) => result.status).sort(), [200, 409]);
  assert.equal(simultaneous.state.cash.length, 2);
  assert.equal(simultaneous.state.history.length, 7);
});

test("pago legacy no modifica préstamo ajeno por IMEI ni sus movimientos", async () => {
  const item = { ...equipo, deboA: "Proveedor FINSER" };
  const placeholder = { ...equipo, id: 20, sedeId: 2, estadoActual: "PRESTAMO" };
  const loan = { id: 80, imei: equipo.imei, sedeOrigenId: 2, sedeDestinoId: 3, estado: "PAGO_PENDIENTE_APROBACION" };
  const movement = { id: 90, prestamoId: 80, tipo: "PENDIENTE_APROBACION" };
  const probe = paymentProbe({ items: [item, placeholder], loans: [loan], siteCash: [movement] });
  assert.equal((await probe.pay()).status, 200);
  assert.equal((await probe.patch(admin, probe.state.solicitudes[0].id, "APROBAR")).status, 200);
  assert.deepEqual(probe.state.loans, [loan]);
  assert.deepEqual(probe.state.siteCash, [movement]);
  assert.deepEqual(probe.state.items[1], placeholder);
  assert.equal(probe.state.history.length, 1);
});

test("deuda protegida histórica no registra solicitud con importe negativo, cero o no finito", async () => {
  for (const costo of [-1, 0, Infinity, NaN]) {
    const probe = paymentProbe({ items: [{ ...equipo, deboA: "Proveedor FINSER", costo }] });
    assert.equal((await probe.pay()).status, 400);
    assert.equal(probe.state.solicitudes.length, 0);
    assert.equal(probe.state.cash.length, 0);
  }
});

test("SQL real: solicitudes existentes de Finser se agrupan y liquidan atómicamente en CajaMovimiento", async (t) => {
  const db = await crearBaseIphone(t, { aplicarMigracion: false });
  await db.pg.query('INSERT INTO "Sede" VALUES ($1, $2, true, false)', [8, "SEDE 8"]);
  const items = finserLote();
  for (const item of items) {
    await db.pg.query(`
      INSERT INTO "InventarioSede" (id, imei, referencia, color, costo, "sedeId", "estadoActual", "estadoFinanciero", "deboA", origen)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'DEUDA', $8, 'MANUAL')
    `, [item.id, item.imei, item.referencia, item.color, item.costo, item.sedeId, item.estadoActual, item.deboA]);
  }
  const { POST } = db.load("app/api/inventario/pagar-deuda/route.ts");
  const send = (route, method, body) => route(new Request("https://qa.test/api/inventario/pagos-proveedor", {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  const ids = [];
  for (const item of items) {
    const response = await send(POST, "POST", { id: item.id });
    assert.equal(response.status, 200);
    ids.push((await response.json()).solicitudId);
  }
  const { GET, PATCH } = db.load("app/api/inventario/pagos-proveedor/route.ts", iphoneAdmin);
  const listado = await GET(new Request("https://qa.test/api/inventario/pagos-proveedor?sedeId=1"));
  assert.equal(listado.status, 200);
  const pendientes = await listado.json();
  assert.equal(pendientes.length, 7);
  assert.ok(pendientes.every((row) => row.acreedorId === pendientes[0].acreedorId && row.destinoPagoId === 1));
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" ADD CONSTRAINT "test_error" CHECK (tipo <> 'INGRESO')`);
  assert.equal((await send(PATCH, "PATCH", { ids, accion: "APROBAR" })).status, 500);
  assert.equal((await db.pg.query('SELECT * FROM "CajaMovimiento"')).rows.length, 0);
  assert.equal((await db.pg.query('SELECT * FROM "InventarioSede" WHERE "estadoFinanciero" = $1', ["DEUDA"])).rows.length, 7);
  assert.equal((await db.pg.query('SELECT * FROM "InventarioSolicitudPagoProveedor" WHERE estado = $1', ["PENDIENTE"])).rows.length, 7);
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" DROP CONSTRAINT "test_error"`);
  assert.equal((await send(PATCH, "PATCH", { ids, accion: "APROBAR" })).status, 200);
  const caja = (await db.pg.query('SELECT tipo, valor, "sedeId" FROM "CajaMovimiento" ORDER BY id')).rows;
  assert.deepEqual(caja, [
    { tipo: "INGRESO", valor: 19_684_000, sedeId: 1 },
    { tipo: "EGRESO", valor: 19_684_000, sedeId: 8 },
  ]);
  assert.equal((await db.pg.query('SELECT * FROM "InventarioSolicitudPagoProveedor" WHERE estado = $1', ["APROBADA"])).rows.length, 7);
  assert.equal((await db.pg.query('SELECT * FROM "PrestamoSede"')).rows.length, 0);
  assert.equal((await send(PATCH, "PATCH", { ids, accion: "APROBAR" })).status, 409);
  assert.equal((await db.pg.query('SELECT * FROM "CajaMovimiento"')).rows.length, 2);
});

test("SQL real: caja lógica iPhone recibe aprobaciones Angie en lote, rollback y consulta sin proveedor de compra", async (t) => {
  const db = await crearBaseIphone(t, { aplicarMigracion: false });
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" ADD COLUMN "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  await db.pg.query('INSERT INTO "Sede" VALUES ($1, $2, true, false)', [8, "SEDE 8"]);
  const items = finserLote("Proveedor IPHONE ANGIE");
  for (const item of items) {
    await db.pg.query(`
      INSERT INTO "InventarioSede" (id, imei, referencia, color, costo, "sedeId", "estadoActual", "estadoFinanciero", "deboA", origen)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'DEUDA', $8, 'MANUAL')
    `, [item.id, item.imei, item.referencia, item.color, item.costo, item.sedeId, item.estadoActual, item.deboA]);
  }
  const { POST } = db.load("app/api/inventario/pagar-deuda/route.ts");
  const send = (route, method, body) => route(new Request("https://qa.test/api/inventario/pagos-proveedor", {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  const ids = [];
  for (const item of items) {
    const response = await send(POST, "POST", { id: item.id });
    assert.equal(response.status, 200);
    ids.push((await response.json()).solicitudId);
  }
  const { PATCH } = db.load("app/api/inventario/pagos-proveedor/route.ts", iphoneAdmin);
  const cajaRoute = db.load("app/api/bodega-iphone/route.ts", iphoneAdmin);
  const cajaGet = () => cajaRoute.GET(new Request("https://qa.test/api/bodega-iphone?caja=1"));
  assert.deepEqual(await (await cajaGet()).json(), { caja: { ingresos: 0, egresos: 0, saldo: 0, cantidad: 0, movimientos: [] } });
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" ADD CONSTRAINT "test_error" CHECK (tipo <> 'INGRESO')`);
  assert.equal((await send(PATCH, "PATCH", { ids, accion: "APROBAR" })).status, 500);
  assert.equal((await db.pg.query('SELECT * FROM "InventarioSede" WHERE "estadoFinanciero" = $1', ["DEUDA"])).rows.length, 7);
  assert.equal((await db.pg.query('SELECT * FROM "InventarioSolicitudPagoProveedor" WHERE estado = $1', ["PENDIENTE"])).rows.length, 7);
  assert.equal((await db.pg.query('SELECT * FROM "CajaMovimiento"')).rows.length, 0);
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" DROP CONSTRAINT "test_error"`);
  const approved = await send(PATCH, "PATCH", { ids, accion: "APROBAR" });
  assert.equal(approved.status, 200);
  assert.match((await approved.json()).mensaje, /Bodega iPhone/);
  const rows = (await db.pg.query('SELECT tipo, concepto, valor, "sedeId" FROM "CajaMovimiento" ORDER BY id')).rows;
  assert.deepEqual(rows, [
    { tipo: "INGRESO", concepto: "INGRESO BODEGA IPHONE", valor: 19_684_000, sedeId: 1 },
    { tipo: "EGRESO", concepto: "PAGO DEUDA INVENTARIO", valor: 19_684_000, sedeId: 8 },
  ]);
  assert.equal((await send(PATCH, "PATCH", { ids, accion: "APROBAR" })).status, 409);
  const caja = (await (await cajaGet()).json()).caja;
  assert.equal(caja.ingresos, 19_684_000);
  assert.equal(caja.egresos, 0);
  assert.equal(caja.saldo, 19_684_000);
  assert.equal(caja.cantidad, 1);
  assert.equal(caja.movimientos[0].tipo, "INGRESO");
  assert.match(caja.movimientos[0].descripcion, /Bodega iPhone/);
  assert.ok(caja.movimientos[0].fecha.endsWith("Z"));
  assert.equal((await db.pg.query('SELECT * FROM "PrestamoSede"')).rows.length, 0);
  assert.equal((await db.pg.query('SELECT * FROM "CajaMovimiento"')).rows.length, 2);
});

test("caja iPhone calcula ingresos y egresos exactos, devuelve los últimos 30 y respeta permisos", async (t) => {
  const db = await crearBaseIphone(t, { aplicarMigracion: false });
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" ADD COLUMN "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  await db.pg.exec(`
    INSERT INTO "CajaMovimiento" (tipo, concepto, valor, descripcion, "sedeId", "createdAt")
    SELECT 'INGRESO', 'INGRESO BODEGA IPHONE', 1000, 'Ingreso ' || n, 1, '2026-12-28T10:00:00Z'
    FROM generate_series(1, 35) AS n;
    INSERT INTO "CajaMovimiento" (tipo, concepto, valor, descripcion, "sedeId")
    VALUES ('INGRESO', 'PAGO PRESTAMO ENTRE SEDES', 999999, 'Histórico', 1),
           ('INGRESO', 'ingreso bodega iphone', 888888, 'Otro', 1),
           ('EGRESO', 'PAGO IPHONE ANGIE', 777777, 'Salida histórica', 1),
           ('EGRESO', 'INGRESO BODEGA IPHONE', 666666, 'Salida prueba', 1),
           ('INGRESO', 'EGRESO BODEGA IPHONE', 555555, 'Entrada errónea', 1);
    INSERT INTO "CajaMovimiento" (tipo, concepto, valor, descripcion, "sedeId", "createdAt")
    VALUES ('EGRESO', 'EGRESO BODEGA IPHONE', 40000.15, 'Pago proveedores', 1, '2026-12-28T11:00:00Z');
  `);
  const request = () => new Request("https://qa.test/api/bodega-iphone?caja=1");
  for (const session of [iphoneAdmin, { ...iphoneAdmin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }]) {
    const { GET } = db.load("app/api/bodega-iphone/route.ts", session);
    const response = await GET(request());
    assert.equal(response.status, 200);
    const { caja } = await response.json();
    assert.equal(caja.ingresos, 35_000);
    assert.equal(caja.egresos, 40_000.15);
    assert.equal(caja.saldo, -5_000.15);
    assert.equal(caja.cantidad, 36);
    assert.equal(caja.movimientos.length, 30);
    assert.equal(caja.movimientos[0].tipo, "EGRESO");
    assert.equal(caja.movimientos[0].descripcion, "Pago proveedores");
    assert.equal(caja.movimientos[1].tipo, "INGRESO");
    assert.equal(caja.movimientos[1].descripcion, "Ingreso 35");
    assert.equal(caja.movimientos.at(-1).descripcion, "Ingreso 7");
  }
  for (const session of [null, { ...iphoneAdmin, perfilTipo: "VENDEDOR" }, { ...iphoneAdmin, rolNombre: "BODEGA", perfilTipo: "BODEGA" }]) {
    const { GET } = db.load("app/api/bodega-iphone/route.ts", session);
    assert.equal((await GET(request())).status, session ? 403 : 401);
  }
  const { GET } = db.load("app/api/bodega-iphone/route.ts", iphoneAdmin);
  assert.equal((await GET(new Request("https://qa.test/api/bodega-iphone"))).status, 503);
});
