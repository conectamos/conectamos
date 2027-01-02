import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

function load(path, imports = {}) {
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const result = {};
  new Function("require", "exports", code)((key) => {
    assert.ok(key in imports, key);
    return imports[key];
  }, result);
  return result;
}
const viewHelpers = load("lib/monthly-reports-view.ts");
const emptyComponent = { default: () => null };
const Dashboard = load("app/dashboard/reportes/reports-dashboard.tsx", {
  react: React, "react/jsx-runtime": jsx, "next/navigation": { useRouter: () => ({}) }, "next/link": { default: "a" },
  "@/app/dashboard/_components/operations-dashboard": { DashboardSidebar: () => null },
  "@/app/dashboard/_components/dashboard-icon": emptyComponent,
  "@/app/dashboard/_components/logout-button": emptyComponent,
  "@/lib/monthly-reports-view": viewHelpers,
  "./reports-ranking-panel": emptyComponent,
  "./reports.module.css": { default: { review: "review", snapshot: "snapshot" } },
}).default;

function render(cierre, financiero = {}, totales = { activos: 15345678, pasivos: 3000000, resultadoNeto: 12345678 }) {
  const view = {
    usuario: { nombre: "Admin", rolNombre: "ADMIN" }, sedes: [],
    consulta: { period: "2026-11", periodLabel: "noviembre de 2026", sedeId: "", cobertura: "Todas las sedes" },
    mensual: { ventas: 1, utilidad: 100 }, financiero, rankings: {},
    totales,
    cierre: { fechaCorte: "2026-12-01T05:00:00.000Z", ...cierre },
  };
  return renderToStaticMarkup(React.createElement(Dashboard, { view })).replace(/\s+/gu, " ");
}

const captura = { source: "snapshot", capturedAt: "2026-12-01T05:00:03Z" };
const reconstruido = { ...captura, commercialFrozen: true, reconstructed: true, revisionAt: "2027-01-02T01:10:36Z" };

for (const [estado, cierre] of [
  ["mes abierto", { source: "live" }],
  ["mes abierto con revisión", { source: "live", needsReview: true }],
  ["cierre completo", { ...captura, commercialFrozen: true }],
  ["balance antiguo", captura],
  ["cierre reconstruido", { ...reconstruido, needsReview: true }],
  ["balance conservado", { ...reconstruido, preservedBalance: true }],
  ["balance conservado con diferencias", {
    ...reconstruido, preservedBalance: true, needsReview: true,
    historicalChecks: { cashPolicy: true, difference: true, uncertainBalance: true, sales: 2 },
  }],
]) {
  test("Reportes muestra el balance sin letreros de cierre en " + estado, () => {
    const html = render(cierre);
    assert.match(html, /<h2>Utilidad<\/h2>/);
    assert.doesNotMatch(html, /Utilidad antes de notas crédito/i);
    assert.match(html, /role="status">Consulta de noviembre de 2026\. Todas las sedes\.?<\/span>/);
    assert.match(html, /<h2 id="balance-title">Balance financiero<\/h2>/);
    assert.match(html, /Resultado neto<\/h3>.*?\$ 12\.345\.678</);
    assert.match(html, /Activos<\/h3>.*?\$ 15\.345\.678</);
    assert.match(html, /Pasivos<\/h3>.*?\$ 3\.000\.000</);
    assert.doesNotMatch(html, /IVA POR PAGAR/);
    assert.doesNotMatch(html, /provisional|congelado|reconstruido|pendiente de revisión|corte|guardado el|actualizado el|recalculan|class="(?:review|snapshot)"/i);
    assert.doesNotMatch(html, /se conservó|política de caja|consolidado difiere|por verificar|cambios posteriores|\d{2}\/\d{2}\/\d{4}/i);
  });
}

test("Reportes muestra el IVA por pagar en compromisos y el resultado con la reserva incluida", () => {
  const html = render({ source: "live" }, { ivaEstimadoPorPagar: 271429, ivaSaldoAFavor: 0 },
    { activos: 15345678, pasivos: 3271429, resultadoNeto: 12074249 });
  assert.match(html, /Resultado neto<\/h3>.*?\$ 12\.074\.249</);
  assert.match(html, /Pasivos<\/h3>.*?\$ 3\.271\.429</);
  assert.match(html, /IVA POR PAGAR<\/dt><dd>.*?\$ 271\.429</);
  assert.match(html, /Incluye la reserva operativa de IVA/);
  assert.doesNotMatch(html, /Antes de liquidar el IVA|Saldo a favor de la reserva/);
});

test("Reportes muestra un saldo a favor como información y cero IVA por pagar", () => {
  const html = render({ source: "live" }, { ivaEstimadoPorPagar: 0, ivaSaldoAFavor: 190000 });
  assert.match(html, /IVA POR PAGAR<\/dt><dd>.*?\$ 0</);
  assert.match(html, /Saldo a favor de la reserva de IVA .*?\$ 190\.000</);
  assert.match(html, /Resultado neto<\/h3>.*?\$ 12\.345\.678</);
});

test("la página diferencia el mes sin historial del cierre pendiente sin mostrar importes", async () => {
  class MonthlyReportUnavailableError extends Error {}
  class MonthlyReportPendingError extends Error {}
  for (const error of [new MonthlyReportUnavailableError("Historial desde abril"), new MonthlyReportPendingError("Falta el cierre")]) {
    const Page = load("app/dashboard/reportes/page.tsx", {
      "react/jsx-runtime": jsx, "next/navigation": {},
      "@/lib/auth": { getSessionUser: async () => ({ rolNombre: "ADMIN" }) },
      "@/lib/access-control": { esRolAdministrativo: () => true },
      "@/lib/monthly-reports-report": {
        getMonthlyReportsView: async () => { throw error; }, MonthlyReportPendingError, MonthlyReportUnavailableError,
      },
      "./reports.module.css": { default: {} }, "./reports-dashboard": emptyComponent,
    }).default;
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ period: "2026-03" }) }));
    assert.ok(html.includes(error.message));
    assert.match(html, /Revisar filtros/);
    assert.equal(html.includes("Volver a consultar"), error instanceof MonthlyReportPendingError);
    assert.doesNotMatch(html, /\$ 0|Cierre mensual congelado/);
  }
});
