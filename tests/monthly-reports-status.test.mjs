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
  "./reports.module.css": { default: { review: "review" } },
}).default;

function render(cierre) {
  const view = {
    usuario: { nombre: "Admin", rolNombre: "ADMIN" }, sedes: [],
    consulta: { period: "2026-11", periodLabel: "noviembre de 2026", sedeId: "", cobertura: "Todas las sedes" },
    mensual: { ventas: 1, utilidad: 100 }, totales: {}, financiero: {}, rankings: {},
    cierre: { fechaCorte: "2026-12-01T05:00:00.000Z", ...cierre },
  };
  return renderToStaticMarkup(React.createElement(Dashboard, { view })).replace(/\s+/gu, " ");
}

test("el reporte provisional indica el último segundo de Bogotá sin prometer que ya cerró", () => {
  const html = render({ source: "live" });
  assert.match(html, /Reporte provisional/);
  assert.match(html, /Corte previsto 30\/11\/2026, 11:59:59 p\. m\. \(Bogotá\)/);
  assert.doesNotMatch(html, /Guardado el|congelado|Acumulado al/);
});

test("un cierre completo diferencia el instante de corte de la hora real de guardado", () => {
  const html = render({ source: "snapshot", commercialFrozen: true, capturedAt: "2026-12-01T05:00:03Z" });
  assert.match(html, /Cierre mensual congelado/);
  assert.match(html, /Corte 30\/11\/2026, 11:59:59 p\. m\. \(Bogotá\)/);
  assert.match(html, /Guardado el 01\/12\/2026, 12:00:03 a\. m\./);
  assert.doesNotMatch(html, /recalculan|provisional/);
});

test("los cierres antiguos distinguen el balance congelado del resumen comercial recalculado", () => {
  const html = render({ source: "snapshot", capturedAt: "2026-12-01T05:00:03Z" });
  assert.match(html, /Balance congelado/);
  assert.match(html, /ventas, la utilidad y las clasificaciones se recalculan/);
  assert.doesNotMatch(html, /Cierre mensual congelado/);
});

test("una reconstrucción con revisión pendiente distingue la captura y su actualización", () => {
  const html = render({ source: "snapshot", reconstructed: true, needsReview: true, commercialFrozen: true,
    capturedAt: "2027-01-01T19:03:36Z", revisionAt: "2027-01-02T01:10:36Z" });
  assert.match(html, /class="review">Cierre reconstruido y congelado · Pendiente de revisión/);
  assert.match(html, /Guardado el 01\/01\/2027, 2:03:36 p\. m\./);
  assert.match(html, /Actualizado el 01\/01\/2027, 8:10:36 p\. m\./);
  assert.doesNotMatch(html, /balance original/);
  assert.match(render({ source: "live", needsReview: true }), /Cierre pendiente de revisión/);
});

test("si se preservó un balance, se identifica el resumen reconstruido con sus fechas y estado de revisión", () => {
  for (const needsReview of [true, false]) {
    const html = render({
      source: "snapshot", reconstructed: true, preservedBalance: true, needsReview, commercialFrozen: true,
      fechaCorte: "2026-11-01T05:00:00.000Z", capturedAt: "2026-11-01T05:02:00Z", revisionAt: "2027-01-01T19:03:36Z",
    });
    assert.match(html, /Cierre mensual congelado/);
    assert.equal(html.includes("Pendiente de revisión"), needsReview);
    assert.match(html, /Se conservó el balance original y se reconstruyó el resumen comercial/);
    assert.match(html, /Corte 31\/10\/2026, 11:59:59 p\. m\. \(Bogotá\)/);
    assert.match(html, /Balance guardado el 01\/11\/2026, 12:02:00 a\. m\./);
    assert.match(html, /Resumen congelado el 01\/01\/2027, 2:03:36 p\. m\./);
    assert.doesNotMatch(html, /recalculan|provisional/);
  }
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
