import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(name, imports = {}, clock = Date) {
  const code = ts.transpileModule(readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const result = {};
  new Function("require", "exports", "Date", code)((key) => {
    assert.ok(key in imports, `Dependencia inesperada: ${key}`);
    return imports[key];
  }, result, clock);
  return result;
}

const access = load("access-control");
const dates = load("ventas-utils", { "@/lib/ventas-financieras": load("ventas-financieras") });
const sedes = [{ id: 4, nombre: "SEDE AL CORTE" }];
const admin = { rolNombre: "ADMIN", nombre: "Administrador" };

function reader(frozen, now = "2027-02-01T05:00:00.000Z") {
  const calls = [];
  function live() {
    calls.push("live");
    assert.fail("Un cierre histórico no debe consultar modelos actuales ni recalcular importes");
  }
  const report = load("monthly-reports-report", {
    "./monthly-report-period": load("monthly-report-period"),
    "@/lib/access-control": access,
    "@/lib/ventas-utils": dates,
    "@/lib/sedes": load("sedes"),
    "@/lib/prisma": { __esModule: true, default: new Proxy({}, { get: live }) },
    "@/lib/dashboard-commercial-summary": { getMonthlyCommercialSummary: live },
    "@/lib/dashboard-financial-summary": {
      getFinancialDashboardSummary: live, getFinancialDashboardSummaryForMonthlyReport: live,
      calcularTotalesFinancieros: live,
    },
    "@/lib/monthly-report-freeze": {
      async readMonthlyFreeze(period, scope) {
        calls.push([period, scope]);
        return frozen;
      },
    },
  }, class extends Date { static now() { return Date.parse(now); } });
  return { ...report, calls };
}

test("desde abril de 2026 se usa solo el cierre de la sede o del consolidado desde la medianoche de Bogotá", async () => {
  for (const [period, cutoff] of [
    ["2026-04", "2026-05-01T05:00:00.000Z"],
    ["2026-07", "2026-08-01T05:00:00.000Z"],
    ["2026-10", "2026-11-01T05:00:00.000Z"],
    ["2026-11", "2026-12-01T05:00:00.000Z"],
    ["2026-12", "2027-01-01T05:00:00.000Z"],
    ["2027-01", "2027-02-01T05:00:00.000Z"],
  ]) {
    for (const sede of [sedes[0], undefined]) {
      const user = sede ? admin : { rolNombre: "AUDITOR", nombre: "Auditor" };
      const leader = { nombre: "FINANCIERA", total: 2, monto: 333_000 };
      const payload = {
        sedes,
        mensual: { ventas: sede ? 3 : 6, utilidad: 123.45, financieraLider: leader },
        financiero: { cajaDisponible: 2, valorBodega: 20, deudaEquipos: 6 },
        totales: { activos: 22, pasivos: 6, resultadoNeto: 16, totalFinancieras: 0 },
        rankings: { oficina: [], sede: [], cerrador: [], jalador: [], financiera: [leader] },
        cierre: {
          source: "snapshot", fechaCorte: cutoff, capturedAt: cutoff, commercialFrozen: true,
          reconstructed: period !== "2027-01", needsReview: period === "2026-11",
          preservedBalance: period === "2026-10",
        },
      };
      const { calls, getMonthlyReportsView } = reader({ ...payload, sede }, cutoff);
      const sedeId = sede ? String(sede.id) : "";
      const view = await getMonthlyReportsView(user, { period, sedeId });
      assert.deepEqual(calls, [[period, sede?.id ?? 0]]);
      assert.deepEqual(view, {
        ...payload, usuario: user,
        consulta: { period, periodLabel: dates.getBogotaMonthRangeFromInput(period).label,
          sedeId, cobertura: sede?.nombre ?? "Todas las sedes" },
      });
    }
  }
});

test("sin cierre o sin sede en el cierre, se informa pendiente y no se reemplaza por datos actuales ni por otra cobertura", async () => {
  for (const period of ["2026-04", "2026-10", "2026-11"]) {
    for (const sedeId of [undefined, "4", "999"]) {
      const { calls, getMonthlyReportsView, MonthlyReportPendingError } = reader(null);
      await assert.rejects(getMonthlyReportsView(admin, { period, sedeId }), MonthlyReportPendingError);
      assert.deepEqual(calls, [[period, Number(sedeId ?? 0)]]);
    }
  }
});

test("antes de abril de 2026 se informa la fecha de inicio sin consultar modelos ni fabricar saldos", async () => {
  const { calls, getMonthlyReportsView, MonthlyReportUnavailableError } = reader(null);
  for (const period of ["2025-12", "2026-01", "2026-03"]) {
    for (const sedeId of [undefined, "4"]) {
      await assert.rejects(getMonthlyReportsView(admin, { period, sedeId }), error =>
        error instanceof MonthlyReportUnavailableError && /abril de 2026/.test(error.message));
    }
  }
  assert.deepEqual(calls, []);
});

test("la sesión y el rol se comprueban antes de acceder al cierre histórico o a cualquier modelo", async () => {
  const { calls, getMonthlyReportsView, MonthlyReportsAccessError } = reader(null);
  for (const user of [null, { rolNombre: "VENDEDOR" }, { rolNombre: "SUPERVISOR" }, { rolNombre: "CAJA" }]) {
    for (const period of ["2026-03", "2026-10", "2026-12"]) {
      await assert.rejects(getMonthlyReportsView(user, { period, sedeId: "4" }), error =>
        error instanceof MonthlyReportsAccessError && error.code === (user ? "FORBIDDEN" : "UNAUTHENTICATED"));
    }
  }
  assert.deepEqual(calls, []);
});
