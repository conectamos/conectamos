import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ExcelJS from "exceljs";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const baseUrl = "https://conectamos.test/api/facturador/base-datos";
const month = "2026-12";
const originalHeaders = [
  "CEDULA", "NOMBRE", "REFERENCIA", "IMEI", "FINANCIERA", "TELEFONO",
  "REFERENCIA 1 NOMBRE", "REFERENCIA 1 TELEFONO", "REFERENCIA 2 NOMBRE", "REFERENCIA 2 TELEFONO",
];
const admin = { id: 1, rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR" };
const sedes = [
  { id: 6, nombre: "Stand comercial QA", activa: true, soloInventarioPorCobrar: true },
  { id: 2, nombre: "SEDE 2", activa: true },
  { id: 5, nombre: "Retirada QA", activa: false },
  { id: 4, nombre: "  bodega   principal  ", activa: true },
  { id: 3, nombre: "SEDE 3", activa: true },
  { id: 1, nombre: "ventas", activa: true },
];

function registro(id, sedeId, convertidoEn, overrides = {}) {
  return {
    id, sedeId, eliminadoEn: null, ventaIdRelacionada: 100 + id,
    convertidoEn: new Date(convertidoEn), createdAt: new Date("2026-10-01T06:00:00Z"),
    documentoNumero: String(id).padStart(10, "0"),
    clienteNombre: "Cliente QA " + id,
    referenciaEquipo: "Equipo QA " + id,
    serialImei: String(id).padStart(15, "0"),
    plataformaCredito: "PAYJOY", financierasDetalle: null,
    telefono: "03000000001", whatsapp: "03000000002",
    referenciaFamiliar1Nombre: "Familiar QA 1", referenciaFamiliar1Telefono: "03000000003",
    referenciaFamiliar2Nombre: "Familiar QA 2", referenciaFamiliar2Telefono: "03000000004", ...overrides,
  };
}

const registros = [
  registro(1, 2, "2026-11-30T05:00:00Z"),
  registro(2, 3, "2026-12-05T05:00:00Z"),
  registro(3, 3, "2026-12-06T05:00:00Z", { telefono: "", referenciaEquipo: "", serialImei: "" }),
  registro(4, 5, "2026-12-07T05:00:00Z"),
  registro(5, 1, "2026-12-08T05:00:00Z"),
  registro(6, 6, "2026-12-09T05:00:00Z"),
  registro(7, 4, "2026-12-10T05:00:00Z"),
  registro(8, 2, "2026-12-11T05:00:00Z", { eliminadoEn: new Date("2026-12-30T05:00:00Z") }),
  registro(9, 2, "2026-12-12T05:00:00Z", { ventaIdRelacionada: null }),
  registro(10, 2, "2026-12-13T05:00:00Z"),
  registro(11, 2, "2027-01-02T05:00:00Z", { telefono: "" }),
];
const ventas = [
  { id: 101, fecha: new Date("2026-12-01T05:00:00Z"), addi: 1500 },
  { id: 102, fecha: new Date("2026-12-01T04:59:59Z") },
  { id: 104, fecha: new Date("2026-12-01T06:00:00Z") },
  { id: 105, fecha: new Date("2026-12-01T07:00:00Z") },
  { id: 106, fecha: new Date("2026-12-01T08:00:00Z") },
  { id: 107, fecha: new Date("2026-12-01T09:00:00Z") },
  { id: 108, fecha: new Date("2026-12-01T10:00:00Z") },
  { id: 110, fecha: new Date("2027-01-01T05:00:00Z") },
  { id: 111, fecha: new Date("2027-01-01T04:59:59Z"), descripcion: "Venta QA", serial: "000000000000011" },
];

class NextResponse extends Response {
  static json(data, options) { return Response.json(data, options); }
}

function fixture(session = admin) {
  const calls = [];
  const prisma = {
    sede: {
      async findMany(args) {
        calls.push({ model: "sede.findMany", args });
        return sedes.filter(sede => !args.where?.activa || sede.activa);
      },
      async findUnique(args) {
        calls.push({ model: "sede.findUnique", args });
        return sedes.find(sede => sede.id === args.where.id) ?? null;
      },
    },
    registroVendedorVenta: {
      async findMany(args) {
        calls.push({ model: "registroVendedorVenta", args });
        return registros
          .filter(registro => registro.eliminadoEn === null && registro.ventaIdRelacionada !== null
            && (args.where.sedeId === undefined || args.where.sedeId === registro.sedeId))
          .sort((a, b) => b.convertidoEn - a.convertidoEn);
      },
    },
    venta: {
      async findMany(args) {
        calls.push({ model: "venta", args });
        return ventas.filter(venta => args.where.id.in.includes(venta.id));
      },
    },
  };
  const cache = new Map();
  const mocks = {
    "next/server": { NextResponse },
    "next/navigation": { redirect: url => { throw new Error("REDIRECT " + url); } },
    "@/lib/auth": { getSessionUser: async () => session },
    "@/lib/page-access": { requireSessionPage: async () => session },
    "@/lib/prisma": prisma,
    "./base-datos-view": function BaseDatosView() {},
    "exceljs": ExcelJS,
    "react/jsx-runtime": require("react/jsx-runtime"),
  };
  function load(relative) {
    if (cache.has(relative)) return cache.get(relative);
    const source = readFileSync(path.join(root, relative), "utf8");
    const out = ts.transpileModule(source, {
      fileName: relative,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
        esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const mod = { exports: {} };
    cache.set(relative, mod.exports);
    new Function("require", "module", "exports", out)(name => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith("@/")) return load(name.slice(2) + ".ts");
      throw new Error("Unexpected import " + name);
    }, mod, mod.exports);
    return mod.exports;
  }

  return {
    calls,
    api: load("app/api/facturador/base-datos/route.ts"),
    page: load("app/dashboard/facturacion/base-datos/page.tsx").default,
  };
}

async function consult(page, sedeId, period = month) {
  return (await page({ searchParams: Promise.resolve({ sedeId, period }) })).props;
}

async function exportFile(api, sedeId, period = month) {
  const params = new URLSearchParams({ period });
  if (sedeId !== undefined) params.set("sedeId", sedeId);
  const response = await api.GET(new Request(baseUrl + "?" + params.toString()));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Disposition"), 'attachment; filename="base-datos-asesores-2026-12.xlsx"');
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.arrayBuffer());
  const sheet = workbook.getWorksheet("Base de datos");
  assert.deepEqual(sheet.getRow(1).values.slice(1), originalHeaders);
  assert.equal(sheet.getColumn(1).numFmt, "@");
  assert.equal(sheet.getColumn(4).numFmt, "@");
  assert.equal(sheet.getColumn(6).numFmt, "@");
  assert.equal(sheet.getColumn(8).numFmt, "@");
  assert.equal(sheet.getColumn(10).numFmt, "@");
  const rows = [];
  sheet.eachRow((row, rowNumber) => { if (rowNumber > 1) rows.push(row.values.slice(1)); });
  return rows;
}

test("solo administración central accede a la página y exporta; perfiles seleccionados no heredan rol ADMIN", async () => {
  for (const session of [
    null,
    { id: 2, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" },
    { id: 3, rolNombre: "ADMIN", perfilTipo: "AUDITOR" },
    { id: 3, rolNombre: "ADMIN", perfilTipo: "VENDEDOR" },
    { id: 3, rolNombre: "ADMIN", perfilTipo: "SUPERVISOR_TIENDA" },
    { id: 4, rolNombre: "SEDE", perfilTipo: "ADMINISTRADOR" },
  ]) {
    const { api, page, calls } = fixture(session);
    const response = await api.GET(new Request(baseUrl + "?period=" + month));
    assert.equal(response.status, session ? 403 : 401);
    await assert.rejects(() => page({}), /REDIRECT \/dashboard/);
    assert.deepEqual(calls, []);
  }
  const { page } = fixture({ id: 1, rolNombre: "ADMIN", perfilTipo: null });
  assert.equal((await consult(page, "TODAS")).sedeFiltro, "TODAS");
});

test("la página muestra solo sedes activas comerciales y una descarga con filtros aplicados", async () => {
  const { page, calls } = fixture();
  const props = await consult(page, "2");
  assert.equal(props.brandName, "CONECTAMOS");
  assert.equal(props.logoSrc, "/branding/conectamos-logo.png");
  assert.deepEqual(props.sedes.map(sede => sede.id), [6, 2, 3]);
  assert.deepEqual(calls[0].args.where, { activa: true });
  assert.equal(props.period, month);
  assert.equal(props.sedeFiltro, "2");
  assert.equal(props.sedeLabel, "SEDE 2");
  assert.equal(props.sedeInvalida, false);
  assert.deepEqual(props.fields, originalHeaders);
  assert.deepEqual(Object.fromEntries(new URL(props.exportHref, "https://conectamos.test").searchParams), { period: month, sedeId: "2" });

  for (const value of [undefined, "", "TODAS"]) {
    const all = await consult(page, value);
    assert.equal(all.sedeFiltro, "TODAS");
    assert.equal(all.sedeInvalida, false);
    assert.equal(all.sedeLabel, undefined);
    assert.equal(new URL(all.exportHref, "https://conectamos.test").searchParams.get("sedeId"), "TODAS");
  }
  for (const value of ["1", "4", "5", "999", "0", "-1", "2e0", "2147483648", ["2", "3"]]) {
    const invalid = await consult(page, value);
    assert.equal(invalid.sedeInvalida, true, String(value));
    assert.equal(invalid.sedeFiltro, "");
    assert.equal(invalid.exportHref, null);
  }
});

test("API valida sede y duplicados antes de leer registros personales", async () => {
  for (const query of [
    "sedeId=2&sedeId=3", "sedeId=2&sedeId=2", "sedeId=TODAS&sedeId=TODAS",
    "sedeId=0", "sedeId=-1", "sedeId=1.5", "sedeId=1e3", "sedeId=02", "sedeId=%202",
    "sedeId=2147483648", "sedeId=999", "sedeId=1", "sedeId=4", "sedeId=5",
  ]) {
    const { api, calls } = fixture();
    const response = await api.GET(new Request(baseUrl + "?period=" + month + "&" + query));
    assert.equal(response.status, 400, query);
    assert.ok(!calls.some(call => call.model === "registroVendedorVenta" || call.model === "venta"));
  }
  const { api, calls } = fixture();
  assert.equal((await api.GET(new Request(baseUrl + "?period=2026-12&period=2026-11"))).status, 400);
  assert.deepEqual(calls, []);
});

test("Excel mantiene las diez columnas, incluye registros históricos en TODAS y usa fecha de venta antes de convertidoEn", async () => {
  const { api, calls } = fixture();
  const all = await exportFile(api, "TODAS");
  const numbers = all.map(row => Number(row[0])).sort((a,b) => a-b);
  // Historical inactive/pseudo rows remain in the consolidated report; deleted/unconverted/out-of-month do not.
  assert.deepEqual(numbers,[1,3,4,5,6,7,11]);
  const first = all.find(row => Number(row[0]) === 1);
  assert.equal(first[0], "0000000001");
  assert.equal(first[3], "000000000000001");
  assert.equal(first[5], "03000000001");
  assert.ok(first[4].includes("PAYJOY"));
  assert.ok(first[4].includes("ADDI"));
  assert.equal(all.find(row => Number(row[0]) === 3)[5], "03000000002");
  const queryAll = calls.find(call => call.model === "registroVendedorVenta").args;
  assert.ok(!Object.hasOwn(queryAll.where,"sedeId"));
  assert.ok(!calls.some(call => call.model === "sede.findUnique"));

  const selected = await exportFile(api, "2");
  assert.deepEqual(selected.map(row => Number(row[0])).sort((a,b)=>a-b), [1,11]);
  const selectedQuery = calls.filter(call => call.model === "registroVendedorVenta").at(-1).args;
  assert.equal(selectedQuery.where.sedeId,2);
  assert.deepEqual((await exportFile(api, "6")).map(row=>Number(row[0])),[6]);
  assert.equal((await exportFile(api)).length,7);
  assert.equal((await exportFile(api,"")).length,7);
});

test("los accesos desde el inicio usan el permiso central explícito", () => {
  const dashboard = readFileSync(new URL("../app/dashboard/page.tsx",import.meta.url),"utf8");
  const ops = readFileSync(new URL("../app/dashboard/_components/operations-dashboard.tsx",import.meta.url),"utf8");
  assert.match(dashboard, /canExportBaseDatos=\{esAdministradorCentral\(session\)\}/);
  assert.match(dashboard, /esAdministradorCentral\(session\)\s*\?\s*\(\[\s*\{\s*href: "\/dashboard\/facturacion\/base-datos"/);
  assert.match(ops, /canExportBaseDatos \? \[\{ href: "\/dashboard\/facturacion\/base-datos"/);
});
