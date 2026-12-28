import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const clone = value => structuredClone(value);

function load(path, imports = {}) {
  const output = ts.transpileModule(readFileSync(join(ROOT, path), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", "console", output)(name => {
    assert.ok(name in imports, `Dependencia inesperada: ${name}`);
    return imports[name];
  }, loaded, loaded.exports, { error() {}, warn() {} });
  return loaded.exports;
}

const access = load("lib/access-control.ts");
const abonos = load("lib/abonos-financieros.ts");

class NextResponse extends Response {
  static json(body, options = {}) {
    return new NextResponse(JSON.stringify(body), {
      ...options,
      headers: { "Content-Type": "application/json", ...options.headers },
    });
  }
}

const admin = { id: 7, sedeId: 1, rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR" };
const auditor = { id: 8, sedeId: 1, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" };
const supervisor = { id: 9, sedeId: 2, rolNombre: "SUPERVISOR", perfilTipo: "SUPERVISOR_TIENDA" };
const original = new Date("2026-07-05T15:35:00.000Z");
const now = new Date("2026-09-18T13:22:00.000Z");

function registro(id, tipo, sedeId = 2, valor = 1200.25, entidad = "SUMASPAY") {
  return {
    id, tipo, entidad: tipo === "TRANSFERENCIA" ? null : entidad, valor,
    observacion: null, sedeId, createdAt: original, updatedAt: original,
  };
}

function movimiento(id, abonoId, sedeId = 2, valor = 1200.25, descripcion = `ABONO_FINANCIERO_ID:${abonoId}`) {
  return { id, tipo: "INGRESO", concepto: "ABONO FINANCIERA", valor, descripcion, sedeId, createdAt: original, updatedAt: original };
}

function serverProbe({ user = admin, registros = [], movimientos = [] } = {}) {
  const state = { registros: clone(registros), movimientos: clone(movimientos), writes: [], locks: [] };
  let queue = Promise.resolve();
  let failMovement = false;
  let nextAbono = Math.max(0, ...registros.map(item => item.id)) + 1;
  let nextMovimiento = Math.max(0, ...movimientos.map(item => item.id)) + 1;
  const sedes = [{ id: 1, nombre: "SEDE 1" }, { id: 2, nombre: "SEDE 2" }, { id: 3, nombre: "SEDE 3" }];
  const matches = (item, where) => {
    if (typeof where.id === "number" && item.id !== where.id) return false;
    if (where.id?.not !== undefined && item.id === where.id.not) return false;
    if (where.sedeId !== undefined && item.sedeId !== where.sedeId) return false;
    if (where.concepto?.in && !where.concepto.in.includes(item.concepto)) return false;
    if (where.OR && !where.OR.some(({ descripcion }) => {
      return typeof descripcion === "string"
        ? item.descripcion === descripcion
        : item.descripcion?.startsWith(descripcion.startsWith);
    })) return false;
    return true;
  };

  const failIfRequested = () => {
    if (failMovement) {
      failMovement = false;
      throw new Error("Movimiento de ejemplo fallido");
    }
  };
  const dataClient = {
    sede: {
      findUnique: async ({ where }) => clone(sedes.find(item => item.id === where.id) ?? null),
    },
    abonoFinanciero: {
      findMany: async ({ where }) => clone(state.registros.filter(item => matches(item, where))
        .sort((a, b) => b.id - a.id).map(item => ({
          ...item, sede: { nombre: sedes.find(sede => sede.id === item.sedeId).nombre },
        }))),
      findUnique: async ({ where }) => clone(state.registros.find(item => matches(item, where)) ?? null),
      create: async ({ data }) => {
        const item = { id: nextAbono++, ...data, createdAt: now, updatedAt: now };
        state.registros.push(item);
        state.writes.push("createAbono");
        return clone(item);
      },
      update: async ({ where, data }) => {
        const item = state.registros.find(item => matches(item, where));
        assert.ok(item);
        Object.assign(item, data, { updatedAt: now });
        state.writes.push("updateAbono");
        return clone(item);
      },
      deleteMany: async ({ where }) => {
        const previous = state.registros.length;
        state.registros = state.registros.filter(item => !matches(item, where));
        state.writes.push("deleteAbono");
        return { count: previous - state.registros.length };
      },
    },
    cajaMovimiento: {
      findFirst: async ({ where }) => clone(state.movimientos.filter(item => matches(item, where))
        .sort((a, b) => a.id - b.id)[0] ?? null),
      create: async ({ data }) => {
        failIfRequested();
        const item = { id: nextMovimiento++, createdAt: now, updatedAt: now, ...data };
        state.movimientos.push(item);
        state.writes.push("createMovimiento");
        return clone(item);
      },
      update: async ({ where, data }) => {
        failIfRequested();
        const item = state.movimientos.find(item => matches(item, where));
        assert.ok(item);
        Object.assign(item, data, { updatedAt: now });
        state.writes.push("updateMovimiento");
        return clone(item);
      },
      deleteMany: async ({ where }) => {
        failIfRequested();
        const previous = state.movimientos.length;
        state.movimientos = state.movimientos.filter(item => !matches(item, where));
        state.writes.push("deleteMovimientos");
        return { count: previous - state.movimientos.length };
      },
    },
    $queryRaw: async (template, ...values) => {
      assert.match(template.join("?"), /"AbonoFinanciero".*FOR UPDATE/s);
      state.locks.push(values[0]);
      return [];
    },
  };
  const prisma = {
    ...dataClient,
    $transaction: async callback => {
      const previous = queue;
      let release;
      queue = new Promise(resolve => { release = resolve; });
      await previous;

      const saved = clone(state);
      const savedCounters = [nextAbono, nextMovimiento];
      try {
        return await callback(dataClient);
      } catch (error) {
        Object.assign(state, saved);
        [nextAbono, nextMovimiento] = savedCounters;
        throw error;
      } finally {
        release();
      }
    },
  };
  const route = load("app/api/financiero/abonos/route.ts", {
    "next/server": { NextResponse },
    "@/lib/access-control": access,
    "@/lib/abonos-financieros": abonos,
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/financial-access": {
      requireFinancialAccess: async () => {
        if (!user) return { ok: false, response: NextResponse.json({ error: "No autenticado" }, { status: 401 }) };
        if (["VENDEDOR", "FACTURADOR"].includes(user.perfilTipo)) {
          return { ok: false, response: NextResponse.json({ error: "Sin acceso" }, { status: 403 }) };
        }
        return { ok: true, user, esAdmin: ["ADMIN", "AUDITOR"].includes(user.rolNombre) };
      },
    },
  });

  const call = async (method, values, query = "") => {
    const result = await route[method](new Request(`http://qa.local/api/financiero/abonos${query}`, {
      method,
      ...(method === "GET" ? {} : {
        body: JSON.stringify(values),
        headers: { "Content-Type": "application/json" },
      }),
    }));
    return { status: result.status, body: await result.json(), cache: result.headers.get("Cache-Control") };
  };
  return {
    state,
    call,
    list: sedeId => call("GET", undefined, sedeId === undefined ? "" : `?sedeId=${sedeId}`),
    post: values => call("POST", { tipo: "FINANCIERA", entidad: "SUMASPAY", sedeId: 2, valor: 1200.25, ...values }),
    patch: values => call("PATCH", { id: 1, tipo: "FINANCIERA", entidad: "SUMASPAY", sedeId: 2, valor: 1200.25, ...values }),
    remove: id => call("DELETE", { id }),
    failNextMovement: () => { failMovement = true; },
  };
}

test("POST conserva el ingreso en efectivo de las financieras antiguas y distingue su abono por transferencia", async () => {
  const server = serverProbe();
  const cash = await server.post();
  const transfer = await server.post({ medioPago: "TRANSFERENCIA", valor: 2000.50, sedeId: 3 });
  const explicitCash = await server.post({ medioPago: "EFECTIVO", valor: 333.33 });
  const stored = server.state.registros;
  assert.equal(cash.status, 200);
  assert.equal(transfer.status, 200);
  assert.equal(explicitCash.status, 200);
  assert.deepEqual(stored.map(item => [item.tipo, item.sedeId, item.valor]), [
    ["FINANCIERA", 2, 1200.25],
    ["FINANCIERA_TRANSFERENCIA", 3, 2000.50],
    ["FINANCIERA", 2, 333.33],
  ]);
  assert.deepEqual(server.state.movimientos.map(item => [item.concepto, item.sedeId, item.valor]), [
    ["ABONO FINANCIERA", 2, 1200.25],
    ["ABONO FINANCIERA", 2, 333.33],
  ]);
  assert.equal(transfer.body.abono.tipo, "FINANCIERA");
  assert.equal(transfer.body.abono.medioPago, "TRANSFERENCIA");
  assert.equal(cash.body.abono.medioPago, "EFECTIVO");
  assert.equal(transfer.body.abono.entidad, "SUMASPAY");
  assert.deepEqual(server.state.movimientos[0].createdAt, stored[0].createdAt);
});

test("el tipo TRANSFERENCIA continúa trasladando saldo a caja e ignora la entidad", async () => {
  const server = serverProbe();
  const result = await server.post({ tipo: "TRANSFERENCIA" });
  assert.equal(result.status, 200);
  assert.equal(result.body.abono.tipo, "TRANSFERENCIA");
  assert.equal(result.body.abono.medioPago, "EFECTIVO");
  assert.equal(result.body.abono.entidad, null);
  assert.equal(server.state.movimientos[0].concepto, "ABONO TRANSFERENCIA");
  assert.equal(server.state.movimientos[0].descripcion, "ABONO_FINANCIERO_ID:1");
});

test("GET muestra el tipo público y el medio real, incluyendo legados; mantiene total y filtro de sede", async () => {
  const records = [
    registro(1, "FINANCIERA"),
    registro(2, "FINANCIERA_TRANSFERENCIA", 3, 5000),
    registro(3, "TRANSFERENCIA", 2, 333),
  ];
  const server = serverProbe({ registros: records });
  const all = await server.list();
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 6533.25);
  assert.match(all.cache, /no-store/);
  assert.deepEqual(all.body.items.map(item => [item.id, item.tipo, item.medioPago]), [
    [3, "TRANSFERENCIA", "EFECTIVO"],
    [2, "FINANCIERA", "TRANSFERENCIA"],
    [1, "FINANCIERA", "EFECTIVO"],
  ]);
  const sede = await server.list(3);
  assert.deepEqual(sede.body.items.map(item => item.id), [2]);
  assert.equal(sede.body.total, 5000);
  const ownSede = await serverProbe({ user: supervisor, registros: records }).list(3);
  assert.deepEqual(ownSede.body.items.map(item => item.id), [3, 1]);
  assert.equal((await server.list("abc")).status, 400);
  assert.equal((await server.list(0)).status, 400);
});

test("POST valida método, entidad, tipo, valor y sede antes de producir movimientos", async () => {
  const server = serverProbe();
  for (const values of [
    { medioPago: "TARJETA" }, { medioPago: null }, { medioPago: true },
    { tipo: "FINANCIERA_TRANSFERENCIA" }, { tipo: "TRANSFERENCIA", medioPago: "TRANSFERENCIA" },
    { entidad: "" }, { entidad: null }, { entidad: {} },
    { valor: 0 }, { valor: -1 }, { valor: "Infinity" }, { valor: "NaN" }, { valor: true }, { valor: [50] },
    { sedeId: 1.5 }, { sedeId: true },
  ]) {
    assert.equal((await server.post(values)).status, 400, JSON.stringify(values));
  }
  assert.equal((await server.post({ sedeId: 999 })).status, 404);
  assert.deepEqual(server.state.registros, []);
  assert.deepEqual(server.state.movimientos, []);
  assert.deepEqual(server.state.writes, []);
});

test("POST y PATCH mantienen el alcance por permisos sin permitir cambiar otra sede desde el supervisor", async () => {
  const server = serverProbe({ user: supervisor });
  const result = await server.post({ sedeId: 3, medioPago: "TRANSFERENCIA" });
  assert.equal(result.status, 200);
  assert.equal(result.body.abono.sedeId, 2);
  assert.equal((await server.patch({ sedeId: 3 })).status, 403);
  assert.equal((await server.remove(1)).status, 403);
  const audit = serverProbe({ user: auditor, registros: [registro(1, "FINANCIERA_TRANSFERENCIA")] });
  assert.equal((await audit.patch({ sedeId: 3 })).status, 200);
  assert.equal(audit.state.registros[0].sedeId, 3);
  assert.equal((await audit.remove(1)).status, 403);
  for (const [session, expected] of [[null, 401], [{ ...supervisor, perfilTipo: "VENDEDOR" }, 403]]) {
    const unauthorized = serverProbe({ user: session });
    assert.equal((await unauthorized.post()).status, expected);
    assert.equal((await unauthorized.patch()).status, expected);
    assert.equal((await unauthorized.remove(1)).status, expected);
    assert.equal((await unauthorized.list()).status, expected);
    assert.deepEqual(unauthorized.state.writes, []);
  }
});

test("PATCH convierte efectivo a transferencia y viceversa; no afecta IDs de abonos que comparten prefijo", async () => {
  const other = movimiento(10, 10, 3, 599);
  const server = serverProbe({
    registros: [registro(1, "FINANCIERA"), registro(10, "FINANCIERA", 3, 599)],
    movimientos: [movimiento(1, 1, 2, 1200.25, "ABONO_FINANCIERO_ID:1 | Entidad: SUMASPAY"), other],
  });

  const aTransfer = await server.patch({ medioPago: "TRANSFERENCIA", valor: 4000, sedeId: 3 });
  assert.equal(aTransfer.status, 200);
  assert.equal(aTransfer.body.abono.medioPago, "TRANSFERENCIA");
  assert.equal(server.state.registros[0].tipo, "FINANCIERA_TRANSFERENCIA");
  assert.deepEqual(server.state.movimientos, [other]);

  const omitted = await server.patch({ valor: 4500, observacion: "Edición de un cliente legado" });
  assert.equal(omitted.status, 200);
  assert.equal(omitted.body.abono.medioPago, "TRANSFERENCIA");
  assert.deepEqual(server.state.movimientos, [other]);

  const cash = await server.patch({ medioPago: "EFECTIVO", sedeId: 1, valor: 333.33, observacion: "Abono corregido" });
  assert.equal(cash.status, 200);
  assert.equal(cash.body.abono.medioPago, "EFECTIVO");
  const recreated = server.state.movimientos.find(item => item.id !== 10);
  assert.equal(recreated.sedeId, 1);
  assert.equal(recreated.valor, 333.33);
  assert.deepEqual(recreated.createdAt, original);
  assert.equal(recreated.descripcion, "ABONO_FINANCIERO_ID:1 | Entidad: SUMASPAY | Obs: Abono corregido");
  const updated = await server.patch({ valor: 500, sedeId: 2 });
  assert.equal(updated.status, 200);
  assert.equal(server.state.movimientos.find(item => item.id === recreated.id).sedeId, 2);
  assert.equal(server.state.movimientos.find(item => item.id === recreated.id).valor, 500);
  assert.deepEqual(server.state.movimientos.find(item => item.id === 10), other);
  assert.deepEqual(server.state.locks, [1, 1, 1, 1]);
});

test("PATCH cambia el tipo financiero a abono de transferencias conservando el destino efectivo", async () => {
  const server = serverProbe({ registros: [registro(1, "FINANCIERA_TRANSFERENCIA")] });
  const result = await server.patch({ tipo: "TRANSFERENCIA" });
  assert.equal(result.status, 200);
  assert.equal(result.body.abono.tipo, "TRANSFERENCIA");
  assert.equal(result.body.abono.medioPago, "EFECTIVO");
  assert.equal(result.body.abono.entidad, null);
  assert.equal(server.state.movimientos.length, 1);
  assert.equal(server.state.movimientos[0].concepto, "ABONO TRANSFERENCIA");
  assert.deepEqual(server.state.movimientos[0].createdAt, original);
  assert.equal((await server.patch({ tipo: "FINANCIERA", sedeId: 999 })).status, 404);
  assert.equal((await server.patch({ id: 500 })).status, 404);
});

test("PATCH corrige un abono en efectivo con dos movimientos históricos del mismo marcador sin tocar otros", async () => {
  const other = movimiento(10, 10, 3, 599);
  const server = serverProbe({
    registros: [registro(1, "FINANCIERA"), registro(10, "FINANCIERA", 3, 599)],
    movimientos: [movimiento(1, 1), movimiento(2, 1, 2, 1200.25, "ABONO_FINANCIERO_ID:1 | Entidad: SUMASPAY"), other],
  });
  assert.equal((await server.patch({ valor: 1500, sedeId: 3 })).status, 200);
  assert.deepEqual(server.state.movimientos.map(item => [item.id, item.valor, item.sedeId]), [[1, 1500, 3], [10, 599, 3]]);
  assert.deepEqual(server.state.movimientos[1], other);
});

test("DELETE elimina únicamente el movimiento del abono exacto, tanto con como sin descripción adicional", async () => {
  const other = movimiento(10, 10);
  const server = serverProbe({
    registros: [registro(1, "FINANCIERA"), registro(10, "FINANCIERA"), registro(11, "FINANCIERA_TRANSFERENCIA")],
    movimientos: [movimiento(1, 1, 2, 1200.25, "ABONO_FINANCIERO_ID:1"), otroMovimientoManual(), other],
  });
  assert.equal((await server.remove(1)).status, 200);
  assert.equal((await server.remove(11)).status, 200);
  assert.deepEqual(server.state.registros.map(item => item.id), [10]);
  assert.deepEqual(server.state.movimientos, [otroMovimientoManual(), other]);
  assert.equal((await server.remove(1)).status, 404);

  function otroMovimientoManual() {
    return { ...movimiento(7, 1), concepto: "Venta manual" };
  }
});

test("si falla el registro/reclasificación de Caja se revierte todo el abono", async () => {
  const server = serverProbe();
  server.failNextMovement();
  assert.equal((await server.post()).status, 500);
  assert.deepEqual(server.state.registros, []);
  assert.deepEqual(server.state.movimientos, []);

  const originalAbono = registro(1, "FINANCIERA");
  const originalMovimiento = movimiento(1, 1);
  const edits = serverProbe({ registros: [originalAbono], movimientos: [originalMovimiento] });
  edits.failNextMovement();
  assert.equal((await edits.patch({ medioPago: "TRANSFERENCIA" })).status, 500);
  assert.deepEqual(edits.state.registros, [originalAbono]);
  assert.deepEqual(edits.state.movimientos, [originalMovimiento]);
  edits.failNextMovement();
  assert.equal((await edits.remove(1)).status, 500);
  assert.deepEqual(edits.state.registros, [originalAbono]);
  assert.deepEqual(edits.state.movimientos, [originalMovimiento]);
});
