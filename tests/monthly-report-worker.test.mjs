import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(file, modules = {}, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync(new URL("../" + file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const requireModule = name => {
    assert.ok(Object.hasOwn(modules, name), "Dependencia inesperada " + name);
    return modules[name];
  };
  new Function("require", "exports", ...Object.keys(globals), outputText)(requireModule, exports, ...Object.values(globals));
  return exports;
}

const dates = load("lib/ventas-utils.ts", {
  "@/lib/ventas-financieras": load("lib/ventas-financieras.ts"),
});
const periods = load("lib/monthly-report-period.ts");
const backfill = ["2026-10", "2026-09", "2026-08", "2026-07", "2026-06", "2026-05", "2026-04"];
const settle = () => new Promise(resolve => setImmediate(resolve));
function worker(at, capture = async () => ({ busy: false })) {
  let now = Date.parse(at);
  const calls = [], logs = [], timers = [];
  const { startMonthlyReportWorker } = load("lib/monthly-report-worker.ts", {
    "./ventas-utils": dates,
    "./monthly-report-period": periods,
    "./monthly-report-freeze": {
      captureMonthlyReports: async key => {
        calls.push(key);
        return capture(key);
      },
    },
  }, {
    globalThis: {},
    Date: { now: () => now },
    console: { error: (...args) => logs.push(args), info: (...args) => logs.push(args) },
    setTimeout(fn, delay) {
      assert.ok(delay > 0 && delay <= 2_147_483_647);
      const timer = { fn, delay, unref() {} };
      timers.push(timer);
      return timer;
    },
  });
  return {
    calls, logs, timers, now: () => now,
    async start() { startMonthlyReportWorker(); await settle(); },
    async tick(resumeAt) {
      assert.equal(timers.length, 1);
      const { fn, delay } = timers.shift();
      now = resumeAt ? Date.parse(resumeAt) : now + delay;
      fn();
      await settle();
    },
  };
}

test("se registra en producción Node aunque no haya usuarios ni otras tareas habilitadas", async () => {
  for (const [env, expected] of [
    [{ NODE_ENV: "production", NEXT_RUNTIME: "nodejs", CIERRE_SYNC_ENABLED: "0" }, ["schema", "worker"]],
    [{ NODE_ENV: "production", NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-build" }, []],
    [{ NODE_ENV: "production", NEXT_RUNTIME: "edge" }, []],
    [{ NODE_ENV: "development", NEXT_RUNTIME: "nodejs" }, ["schema"]],
    [{ NODE_ENV: "test", NEXT_RUNTIME: "nodejs" }, ["schema"]],
  ]) {
    const calls = [];
    const startup = load("instrumentation.ts", {
      "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => calls.push("schema") },
      "@/lib/monthly-report-worker": { startMonthlyReportWorker: () => calls.push("worker") },
    }, { process: { env } });
    await startup.register();
    assert.deepEqual(calls, expected);
  }
});

test("espera el último milisegundo en Bogotá y no consulta la base mientras el mes sigue abierto", async () => {
  const app = worker("2026-05-01T04:59:59.999Z");
  await app.start();
  assert.deepEqual(app.calls, []);
  assert.equal(app.timers[0].delay, 1);
  await app.tick();
  assert.deepEqual(app.calls, ["2026-04"]);
  await app.tick();
  await app.tick("2026-06-01T04:59:59.500Z");
  assert.equal(app.timers[0].delay, 500);
  assert.deepEqual(app.calls, ["2026-04"]);
  await app.tick();
  assert.deepEqual(app.calls, ["2026-04", "2026-05"]);
});

test("recupera de octubre a abril con una pausa de dos segundos entre cierres históricos", async () => {
  const app = worker("2027-01-01T05:00:01.000Z");
  await app.start();
  await app.tick();
  assert.deepEqual(app.calls, ["2026-12", "2026-11"]);
  for (const month of backfill) {
    if (month !== "2026-10") assert.equal(app.timers[0].delay, 2_000);
    await app.tick();
    assert.equal(app.calls.at(-1), month);
  }
  await app.tick();
  assert.deepEqual(app.calls, ["2026-12", "2026-11", ...backfill]);
});

test("reserva los últimos cinco minutos y reanuda el histórico después del cierre de Bogotá", async () => {
  for (const [start, before] of [
    ["2026-12-01T04:54:59.000Z", ["2026-10"]],
    ["2026-12-01T04:55:00.000Z", []],
  ]) {
    const app = worker(start);
    await app.start();
    assert.deepEqual(app.calls, before);
    assert.equal(app.timers[0].delay, Date.parse("2026-12-01T05:00:00.000Z") - Date.parse(start));
    await app.tick();
    assert.deepEqual(app.calls, [...before, "2026-11"]);
    await app.tick();
    assert.deepEqual(app.calls, [...before, "2026-11", backfill[before.length]]);
  }
});

test("un cierre histórico ocupado se reintenta sin repetir los demás ni omitir las pausas", async () => {
  let attempts = 0;
  const app = worker("2026-11-01T05:00:00.000Z", key => ({ busy: key === "2026-10" && ++attempts === 1 }));
  await app.start();
  const retry = app.now() + 60_000;
  for (const month of backfill.slice(1)) {
    assert.equal(app.timers[0].delay, 2_000);
    await app.tick();
    assert.equal(app.calls.at(-1), month);
  }
  assert.equal(app.now() + app.timers[0].delay, retry);
  await app.tick();
  await app.tick();
  assert.deepEqual(app.calls, [...backfill, "2026-10"]);
});

test("recupera periodos cerrados tras reiniciar, incluso tras varios meses sin servicio", async () => {
  const app = worker("2027-01-01T05:00:01.000Z");
  await app.start();
  await app.tick();
  assert.deepEqual(app.calls, ["2026-12", "2026-11"]);
  await app.tick("2027-04-01T05:00:01.000Z");
  await app.tick();
  await app.tick();
  assert.deepEqual(app.calls, ["2026-12", "2026-11", "2027-03", "2027-02", "2027-01"]);
});

test("un arranque duplicado no solapa capturas y una captura lenta no pierde el cambio de mes", async () => {
  let release;
  const app = worker("2027-01-01T04:59:59.999Z", key => key === "2026-11"
    ? new Promise(resolve => { release = resolve; })
    : { busy: false });
  await app.start();
  await app.start();
  assert.deepEqual(app.calls, ["2026-11"]);
  assert.equal(app.timers.length, 0);
  release({ busy: false });
  await settle();
  await app.tick("2027-01-01T05:00:10.000Z");
  assert.deepEqual(app.calls, ["2026-11", "2026-12"]);
});

test("si el bloqueo está ocupado o la transacción falla se reintenta sin omitir el mes nuevo ni exponer datos", async () => {
  let attempts = 0;
  const app = worker("2027-01-01T04:59:50.000Z", key => {
    if (key === "2026-11") {
      attempts++;
      if (attempts === 1) return { busy: true };
      if (attempts === 2) throw Error("dato privado");
    }
    return { busy: false };
  });
  await app.start();
  assert.equal(app.timers[0].delay, 10_000);
  await app.tick();
  assert.deepEqual(app.calls, ["2026-11", "2026-12"]);
  const retry = app.now() + 50_000;
  for (const month of backfill) {
    await app.tick();
    assert.equal(app.calls.at(-1), month);
  }
  assert.equal(app.now() + app.timers[0].delay, retry);
  await app.tick();
  assert.equal(app.timers[0].delay, 60_000);
  await app.tick();
  assert.deepEqual(app.calls, ["2026-11", "2026-12", ...backfill, "2026-11", "2026-11"]);
  assert.doesNotMatch(JSON.stringify(app.logs), /dato privado/);
  await app.tick();
  assert.equal(app.calls.length, 4 + backfill.length);
});
