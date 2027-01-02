import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { modules } from "./invoice-payments-test-helpers.mjs";

const { NextResponse } = createRequire(import.meta.url)("next/server");
const actual = modules({});
const visibility = actual.load("lib/payjoy-access.ts");
const access = actual.load("lib/access-control.ts");
const extension = actual.load("lib/payjoy-extensions-access.ts");
const dapta = actual.load("lib/payjoy-dapta-access.ts");
const laura = { id: 1, perfilId: 301, perfilTipo: "AUDITOR", perfilNombre: "Laura QA",
  rolNombre: "AUDITOR", sedeId: 1, payjoyOculto: true };
const otro = { ...laura, perfilId: 302, perfilNombre: "Otro auditor QA", payjoyOculto: false };
const admin = { ...otro, perfilId: 303, perfilTipo: "ADMINISTRADOR", rolNombre: "ADMIN" };

test("la restricción de PAYJOY usa el permiso del perfil sin retirar el acceso de otros auditores o administradores", () => {
  for (const [session, permitido] of [[laura, false], [otro, true], [admin, true]]) {
    assert.equal(visibility.puedeVerPayJoy(session), permitido);
    assert.equal(extension.puedeConsultarExtensionesPayJoy(session), permitido);
    assert.equal(extension.puedeGestionarExtensionesPayJoy(session), permitido);
    assert.equal(dapta.puedePrepararBorradoresPayJoyDapta(session), permitido);
  }
  assert.deepEqual(extension.scopeRegistrosExtensionesPayJoy(laura), { perfilVendedorId: -1, sedeId: -1 });
  assert.equal(visibility.puedeVerPayJoy(null), false);
});

// Carga las rutas reales y sustituye exclusivamente autenticación y servicios.
// Cada llamada a almacenamiento, archivos o proveedor queda registrada.
function route(relative, session) {
  const source = readFileSync(new URL("../" + relative, import.meta.url), "utf8");
  const ast = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest, true);
  const calls = [];
  const imports = {
    "next/server": { NextResponse },
    "@/lib/auth": { getSessionUser: async () => session },
    "@/lib/payjoy-access": visibility,
    "@/lib/access-control": access,
    "@/lib/vendor-sale-records": actual.load("lib/vendor-sale-records.ts"),
  };
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const name = statement.moduleSpecifier.text;
    if (name in imports || statement.importClause?.isTypeOnly) continue;
    const service = {};
    for (const member of statement.importClause?.namedBindings?.elements ?? []) {
      const key = member.propertyName?.text ?? member.name.text;
      service[key] = key.endsWith("Error") ? class extends Error {} : (...args) => {
        calls.push({ service: name, method: key, args });
        return [];
      };
    }
    imports[name] = service;
  }
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const result = { exports: {} };
  new Function("require", "module", "exports", "console", output)(name => {
    assert.ok(name in imports, "Dependencia no sustituida " + name);
    return imports[name];
  }, result, result.exports, { error() {} });
  return { api: result.exports, calls };
}

const routes = [
  "app/api/payjoy/cartera/route.ts",
  "app/api/payjoy/cartera/cortes/route.ts",
  "app/api/payjoy/40-60/route.ts",
  "app/api/payjoy/40-60/weeks/route.ts",
  "app/api/payjoy/40-60/registros/route.ts",
  "app/api/vendedor/registros/payjoy-credito/route.ts",
];

for (const relative of routes) {
  test(relative + " rechaza el perfil restringido antes de consultar almacenamiento o PAYJOY", async () => {
    for (const [session, status] of [[laura, 403], [null, 401]]) {
      const local = route(relative, session);
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        if (typeof local.api[method] !== "function") continue;
        const request = new Request("https://qa.invalid/api/payjoy?imei=000000000000001", { method });
        const response = await local.api[method](request);
        assert.equal(response.status, status, method);
        assert.deepEqual(local.calls, [], "El permiso se evalúa antes de cargar datos");
      }
    }
  });
}

test("la consulta de cortes sigue autorizada para otros auditores y administradores", async () => {
  for (const session of [otro, admin]) {
    for (const relative of ["app/api/payjoy/cartera/cortes/route.ts", "app/api/payjoy/40-60/registros/route.ts"]) {
      const local = route(relative, session);
      const response = await local.api.GET(new Request("https://qa.invalid/api/payjoy"));
      assert.equal(response.status, 200);
      assert.equal(local.calls.length, 1);
      assert.match(local.calls[0].method, /^list/);
    }
  }
});

test("la entrada directa a todas las páginas de cartera se cierra para el perfil restringido", async () => {
  for (const [session, permitido] of [[laura, false], [otro, true], [admin, true]]) {
    const redirect = Symbol("redirect");
    const module = modules({}, { mocks: {
      "@/lib/page-access": { requireNonVendorPage: async () => session },
      "next/navigation": { redirect: path => { assert.equal(path, "/dashboard"); throw redirect; } },
    } }).load("app/dashboard/payjoy/layout.tsx");
    if (permitido) assert.equal(await module.default({ children: "contenido" }), "contenido");
    else await assert.rejects(module.default({ children: "contenido" }), error => error === redirect);
  }
});
