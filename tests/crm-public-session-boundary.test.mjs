import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function financialReset(pathname) {
  const calls = [], effects = [], loaded = { exports: {} };
  const source = ts.transpileModule(readFileSync("app/_components/financial-access-reset.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const imports = {
    react: { useEffect: callback => effects.push(callback) },
    "next/navigation": { usePathname: () => pathname },
    "@/lib/crm-internal-links": {
      CRM_INTERNAL_MOBILE_PATH: "/mensajes-internos",
      CRM_INTERNAL_MOBILE_LOGIN: "/mensajes-internos/ingresar",
    },
  };
  new Function("require", "module", "exports", "fetch", source)(name => {
    assert.ok(name in imports, `Unexpected dependency: ${name}`);
    return imports[name];
  }, loaded, loaded.exports, (url, options) => { calls.push({ url, ...options }); return Promise.resolve({ ok: true }); });
  loaded.exports.default(); effects.forEach(effect => effect());
  return calls;
}

test("leer un aviso público no borra la cookie financiera ni cambia las excepciones financieras vigentes", () => {
  for (const path of ["/empresa", "/empresa/", "/privacidad", "/privacidad/", "/eliminacion-de-datos", "/eliminacion-de-datos/",
    "/mensajes-internos", "/mensajes-internos/ingresar",
    "/dashboard/financiero", "/dashboard/financiero/cartera", "/dashboard/analitico", "/dashboard/analitico/ventas"]) {
    assert.deepEqual(financialReset(path), [], path);
  }
  for (const path of ["/", "/dashboard", "/dashboard/crm", "/inventario-principal", "/privacidad/otra", "/empresa/otra"]) {
    assert.deepEqual(financialReset(path), [{ url: "/api/financiero/acceso", method: "DELETE", credentials: "include" }], path);
  }
});
