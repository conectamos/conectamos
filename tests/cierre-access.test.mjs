import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { modules, database, admin, branchReader, params } from "./cierre-test-helpers.mjs";

const restricted = ["VENDEDOR", "SUPERVISOR", "SUPERVISOR_TIENDA"];
const denied = restricted.flatMap(value => [
  { ...admin, rolNombre: value, perfilTipo: null },
  { ...admin, rolNombre: ` ${value.toLowerCase()} `, perfilTipo: "ADMINISTRADOR" },
  { ...admin, perfilTipo: value },
  { ...admin, rolNombre: "AUDITOR", perfilTipo: ` ${value.toLowerCase()} ` },
]);

test("CIERRE deniega vendedores y supervisores por rol o perfil aunque la cuenta base sea ADMIN", () => {
  const loader = modules({});
  const { puedeAccederCierre } = loader.load("lib/access-control.ts");
  const { canViewGlobalCierre, resolveCierreSede } = loader.load("lib/cierre-domain.ts");
  for (const session of [null, undefined, ...denied]) {
    assert.equal(puedeAccederCierre(session), false);
    assert.equal(canViewGlobalCierre(session), false);
    for (const scope of [undefined, "1", "2", "invalid"]) {
      assert.throws(() => resolveCierreSede(session, scope), error => error.status === (session ? 403 : 401));
    }
  }
});

test("otros lectores conservan su alcance anterior y administradores mantienen el consolidado", async () => {
  const db = database(), loader = modules(db.prisma);
  const { puedeAccederCierre } = loader.load("lib/access-control.ts");
  const { canViewGlobalCierre, resolveCierreSede } = loader.load("lib/cierre-domain.ts");
  for (const role of ["AUDITOR", "BODEGA", "FACTURADOR", "APOYO_OPERATIVO"]) {
    const session = { ...branchReader, rolNombre: role, perfilTipo: role };
    assert.equal(puedeAccederCierre(session), true);
    assert.equal(canViewGlobalCierre(session), false);
    assert.equal(resolveCierreSede(session), 1);
    assert.throws(() => resolveCierreSede(session, "2"), error => error.status === 403);
    const report = await loader.load("lib/cierre-report.ts").readCierreReport(params(), session);
    assert.equal(report.scope.sedeId, 1); assert.equal(report.options.canSelectSede, false);
  }
  for (const session of [admin, { ...admin, perfilTipo: null }, { ...branchReader, perfilTipo: "ADMINISTRADOR" }]) {
    assert.equal(puedeAccederCierre(session), true); assert.equal(canViewGlobalCierre(session), true);
    assert.equal(resolveCierreSede(session), null); assert.equal(resolveCierreSede(session, "2"), 2);
  }
});

test("servicio, filtros y ajustes deniegan antes de leer filtros o acceder a la base de datos", async () => {
  for (const session of [null, undefined, ...denied]) {
    const db = database(), loader = modules(db.prisma);
    const report = loader.load("lib/cierre-report.ts");
    const unavailableParams = { get() { assert.fail("Un usuario denegado no debe ejecutar filtros"); } };
    const status = session ? 403 : 401;
    assert.throws(() => report.cierreFilters(unavailableParams, session), error => error.status === status);
    assert.throws(() => report.cierreScope(session, "invalid"), error => error.status === status);
    for (const [detail, exporting] of [[false, false], [true, false], [false, true]]) {
      await assert.rejects(report.readCierreReport(unavailableParams, session, detail, exporting), error => error.status === status);
    }
    if (session) {
      const accounting = loader.load("lib/cierre-accounting.ts");
      assert.equal(accounting.canManageCierreAccounting(session), false);
      await assert.rejects(accounting.saveCierreAccounting(db.prisma, { from: "2026-10-01", to: "2026-10-31", sedeId: null },
        { ...session, id: 1 }, { financial: "SUMASPAY", version: 0, correctedAmount: 100 }), error => error.status === 403);
    }
    assert.equal(db.calls.length, 0);
  }
});

test("resumen, detalle, Excel y ajustes responden 401/403 antes de DB, construir Excel o leer el cuerpo", async () => {
  const routes = ["app/api/cierre/route.ts", "app/api/cierre/detalle/route.ts", "app/api/cierre/export/route.ts", "app/api/cierre/ajustes/route.ts"];
  for (const session of [null, ...denied]) {
    const db = database(); let workbooks = 0, bodyReads = 0;
    const loader = modules(db.prisma, { session, mocks: { exceljs: { Workbook: class { constructor() { workbooks++; throw Error("Unauthorized workbook"); } } } } });
    for (const path of routes) {
      const write = path.includes("ajustes");
      const request = new Request("https://conectamos.test/api/cierre?mode=invalid&sedeId=2&financier=SUMASPAY", write ? {
        method: "POST", headers: { "Content-Type": "application/json", Origin: "https://conectamos.test" }, body: "malformed",
      } : undefined);
      request.json = async () => { bodyReads++; throw Error("Unauthorized body read"); };
      const route = loader.load(path);
      const response = await route[write ? "POST" : "GET"](request);
      assert.equal(response.status, session ? 403 : 401);
      const body = await response.json();
      assert.deepEqual(Object.keys(body), ["error"]);
      assert.ok(!response.headers.get("content-type")?.includes("spreadsheet"));
    }
    assert.equal(db.calls.length, 0); assert.equal(workbooks, 0); assert.equal(bodyReads, 0);
  }
});

test("página directa redirige perfiles restringidos antes de renderizar CIERRE", async () => {
  const source = readFileSync(new URL("../app/cierre/page.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  for (const session of [null, ...denied, admin, branchReader]) {
    let renders = 0;
    const redirect = destination => { throw Object.assign(new Error("Redirect"), { destination }); };
    const loader = modules({}, { session, mocks: { "next/navigation": { redirect } } });
    const imports = {
      "react/jsx-runtime": { jsx: (type, props) => { renders++; return { type, props }; } },
      "next/navigation": { redirect },
      "@/lib/access-control": loader.load("lib/access-control.ts"),
      "@/lib/page-access": loader.load("lib/page-access.ts"),
      "./workspace": { default: "CierreWorkspace" },
    };
    const mod = { exports: {} };
    new Function("require", "module", "exports", code)(id => {
      assert.ok(Object.hasOwn(imports, id), id); return imports[id];
    }, mod, mod.exports);
    if (!session || denied.includes(session)) {
      await assert.rejects(mod.exports.default(), error => error.destination === (session ? "/dashboard" : "/"));
      assert.equal(renders, 0);
    } else {
      assert.equal((await mod.exports.default()).props.user.sedeId, 1); assert.equal(renders, 1);
    }
  }
});
