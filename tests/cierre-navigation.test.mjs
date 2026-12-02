import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";

const require = createRequire(import.meta.url);
const React = require("react");
const jsx = require("react/jsx-runtime");
const { renderToStaticMarkup } = require("react-dom/server");
const stub = { __esModule: true, default: () => null };
const css = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
const dependencies = {
  "next/image": stub,
  "next/link": { __esModule: true, default: ({ children, ...props }) => {
    delete props.prefetch;
    return React.createElement("a", props, children);
  } },
  "react/jsx-runtime": jsx,
  "./dashboard-filters": stub, "./dashboard-icon": stub,
  "./dashboard-utility-gate": stub, "./logout-button": stub,
  "@/lib/monthly-reports-view": { formatoPesos: String, formatoNumero: String },
  "./home-interactions": { HomeDetailDialog: () => null, HomeProfile: () => null, OperationsTabs: () => null },
  "./home.module.css": css, "./sidebar-white.module.css": css,
  "./obligations-navigation": await createJiti(import.meta.url).import("../app/dashboard/_components/obligations-navigation.ts"),
  "./operations-tool-center": stub,
};
const source = readFileSync(new URL("../app/dashboard/_components/operations-dashboard.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
} }).outputText;
const loaded = { exports: {} };
new Function("require", "module", "exports", compiled)((name) => {
  assert.ok(name in dependencies, `Dependencia inesperada: ${name}`);
  return dependencies[name];
}, loaded, loaded.exports);
const { DashboardSidebar } = loaded.exports;
const navigation = [
  { href: "/dashboard", label: "Inicio", icon: "home" },
  { href: "/caja", label: "Caja", icon: "cash" },
  { href: "/cierre", label: "CIERRE", icon: "reports" },
  { href: "/caja/cierre-dia", label: "Cierre del día", icon: "reports" },
];

for (const appearance of ["default", "financial", "white"]) {
  test(`menú ${appearance}: oculta CIERRE por defecto y con permiso denegado en todas sus variantes`, () => {
    for (const permission of [{}, { includeCierre: false }]) {
      const html = renderToStaticMarkup(React.createElement(DashboardSidebar, {
        coverageLabel: "Sede de prueba", appearance, items: navigation, ...permission,
      }));
      assert.doesNotMatch(html, /href="\/cierre"/);
      assert.match(html, /href="\/dashboard"/);
      assert.match(html, /href="\/caja\/cierre-dia"/);
    }
  });

  test(`menú ${appearance}: conserva CIERRE con permiso explícito del servidor`, () => {
    for (const items of [navigation, navigation.filter(item => item.href !== "/cierre")]) {
      const html = renderToStaticMarkup(React.createElement(DashboardSidebar, {
        coverageLabel: "Administración", appearance, items, includeCierre: true,
      }));
      assert.match(html, /href="\/cierre"/);
      for (const nav of html.matchAll(/<nav\b[^>]*>([\s\S]*?)<\/nav>/g)) {
        assert.equal((nav[1].match(/href="\/cierre"/g) || []).length, 1);
      }
    }
  });
}
