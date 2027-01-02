import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(path, dependencies = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } });
  const mod = { exports: {} };
  new Function("require", "module", "exports", outputText)(name => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`);
    return dependencies[name];
  }, mod, mod.exports);
  return mod.exports;
}
const access = load("lib/access-control.ts");
const jsx = (type, props) => ({ type, props });
const component = () => null;
const base = { id: 1, rolNombre: "ADMIN", perfilTipo: null, nombre: "QA", usuario: "qa", sedeId: 1, sedeNombre: "Sede QA" };

for (const path of [
  "app/vendedor/registros/page.tsx", "app/vendedor/lista-precios/page.tsx",
  "app/vendedor/lista-negra/page.tsx", "app/dashboard/auditoria/page.tsx",
  "app/dashboard/reportes/page.tsx", "app/vendedor/registros/inconsistencias/page.tsx",
]) {
  test(`${path}: selected sales/supervisor profiles cannot inherit CIERRE from ADMIN`, async () => {
    for (const perfilTipo of [null, "ADMINISTRADOR", "AUDITOR", "APOYO_OPERATIVO", "VENDEDOR", "SUPERVISOR", "SUPERVISOR_TIENDA"]) {
      const session = { ...base, perfilTipo };
      const Page = load(path, {
        "react/jsx-runtime": { jsx, jsxs: jsx },
        "next/navigation": { redirect(location) { const error = new Error("redirect"); error.location = location; throw error; } },
        "@/lib/access-control": access,
        "@/lib/page-access": { requireVendorPage: async () => session, requireSessionPage: async () => session },
        "@/lib/auth": { getSessionUser: async () => session },
        "@/lib/ventas-utils": { getTodayBogotaDateKey: () => "2026-11-28", getCurrentBogotaMonthInput: () => "2026-11" },
        "@/lib/monthly-reports-report": { getMonthlyReportsView: async () => ({ consulta: { period: "2026-11", sedeId: "TODAS" } }) },
        "./workspace": { __esModule: true, default: component },
        "./reports-dashboard": { __esModule: true, default: component },
        "./reports.module.css": { __esModule: true, default: {} },
        "./_components/auditoria-workspace": { AuditoriaWorkspace: component },
      }).default;
      if (path.includes("inconsistencias") && ["VENDEDOR", "APOYO_OPERATIVO"].includes(perfilTipo)) {
        await assert.rejects(Page({}), error => error.location === "/vendedor/registros");
        continue;
      }
      const element = await Page({ searchParams: Promise.resolve({}) });
      assert.equal(element.props.includeCierre, !["VENDEDOR", "SUPERVISOR", "SUPERVISOR_TIENDA"].includes(perfilTipo), perfilTipo);
    }
  });
}
