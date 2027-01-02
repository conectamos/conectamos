import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

const auditor = { id: 8, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" };
const vendedor = { id: 9, rolNombre: "VENDEDOR", perfilTipo: "VENDEDOR", perfilId: 7, sedeId: 2 };
const movil = {
  categoria: "TELEFONIA", desde: "2090-01-01", tratamiento: "GRAVADO", porcentaje: 19,
  impuestoSiigoId: 2131, codigoSiigo: "001", motivo: "Soporte de prueba para telefonía",
};

// Se invocan los controladores directamente, sin servidor HTTP ni conexiones externas.
function rutas(prisma) {
  let sesion = admin;
  let instante = "2090-01-01T04:59:59.999Z";
  const iva = modules({}).load("lib/iva.ts");
  const { load } = modules(prisma, { mocks: {
    "@/lib/auth": { getSessionUser: async () => sesion },
    "@/lib/iva": { ...iva, fechaBogota: () => iva.fechaBogota(new Date(instante)) },
  } });
  const reglas = load("app/api/iva/reglas/route.ts");
  const vigente = load("app/api/iva/vigente/route.ts");
  return {
    como(usuario) { sesion = usuario; },
    en(fecha) { instante = fecha; },
    historial: reglas.GET,
    programar(datos, headers = {}) {
      return reglas.POST(new Request("http://localhost/api/iva/reglas", {
        method: "POST", headers: { "Content-Type": "application/json", ...headers },
        body: typeof datos === "string" ? datos : JSON.stringify(datos),
      }));
    },
    consultar(query = "categoria=TELEFONIA") {
      return vigente.GET(new Request("http://localhost/api/iva/vigente?" + query));
    },
  };
}

test("la sesión efectiva restringe el historial, la programación y el panel antes de consultar las tablas", async () => {
  const api = rutas({});
  const { load } = modules({});
  const { consultarPanelIva } = load("lib/iva-dashboard.ts");
  const { puedeConsultarIva, esAdministradorCentral } = load("lib/access-control.ts");
  api.como(null);
  assert.equal((await api.consultar()).status, 401);
  assert.equal((await api.historial()).status, 401);
  assert.equal((await api.programar(movil)).status, 401);
  const bloqueados = [
    vendedor, { rolNombre: "VENDEDOR", perfilTipo: "ADMINISTRADOR" },
    { ...admin, perfilTipo: "AUDITOR" }, { ...auditor, perfilTipo: "ADMINISTRADOR" },
    ...["ADMIN", "AUDITOR"].flatMap(rolNombre =>
      ["VENDEDOR", "SUPERVISOR", "SUPERVISOR_TIENDA", "APOYO_OPERATIVO", "FACTURADOR", "BODEGA", "OTRO"]
        .map(perfilTipo => ({ rolNombre, perfilTipo }))),
  ];
  for (const usuario of bloqueados) {
    api.como(usuario);
    assert.equal(puedeConsultarIva(usuario), false);
    assert.equal((await api.historial()).status, 403);
    assert.equal((await api.programar({ ...movil, ...admin })).status, 403);
    await assert.rejects(consultarPanelIva(usuario, { sedeId: "central" }), /Acceso restringido/);
  }
  for (const usuario of [auditor, { ...auditor, perfilTipo: null }]) {
    api.como(usuario);
    assert.equal(puedeConsultarIva(usuario), true);
    assert.equal((await api.historial()).status, 403);
    assert.equal((await api.programar(movil)).status, 403);
    await assert.rejects(consultarPanelIva(usuario, { sedeId: "central" }), /Acceso restringido/);
  }
  for (const usuario of [admin, { ...admin, perfilTipo: null }]) {
    assert.equal(puedeConsultarIva(usuario), true);
    assert.equal(esAdministradorCentral(usuario), true);
  }
});

test("la tarifa para ventas exige permisos del registro de vendedor", async () => {
  const api = rutas({});
  for (const usuario of [
    { ...vendedor, perfilId: null },
    { ...vendedor, perfilTipo: "BODEGA", rolNombre: "BODEGA" },
    { ...vendedor, perfilTipo: "FACTURADOR", rolNombre: "FACTURADOR" },
  ]) {
    api.como(usuario);
    assert.equal((await api.consultar()).status, 403);
  }
  api.como(vendedor);
  for (const query of ["", "categoria=OTRA", "categoria=telefonia"]) {
    assert.equal((await api.consultar(query)).status, 400);
  }
});

test("la API rechaza solicitudes inválidas, retroactivas o sin soporte antes de escribir", async () => {
  const api = rutas({});
  for (const datos of [
    null, "{", { ...movil, desde: "2089-12-31" }, { ...movil, desde: "2089-12-30" },
    { ...movil, desde: "2090-02-29" }, { ...movil, desde: "2090-01-01T00:00:00Z" },
    { ...movil, motivo: " " }, { ...movil, codigoSiigo: "" }, { ...movil, porcentaje: "19" },
    { ...movil, tratamiento: "EXENTO", porcentaje: 0, impuestoSiigoId: null },
    { ...movil, tratamiento: "EXCLUIDO", porcentaje: 0 }, { ...movil, impuestoSiigoId: 2147483648 },
  ]) {
    assert.equal((await api.programar(datos)).status, 400, JSON.stringify(datos));
  }
  assert.equal((await api.programar(movil, { "Sec-Fetch-Site": "cross-site" })).status, 400);
  assert.equal((await api.programar(movil, { "Content-Type": "text/plain" })).status, 400);
  for (const categoria of ["TELEFONIA", "ELECTRODOMESTICO"]) {
    for (const codigoSiigo of ["002", "1", "0010", "099"]) {
      const res = await api.programar({ ...movil, categoria, codigoSiigo });
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /001/);
    }
    assert.equal((await api.programar({ ...movil, categoria, impuestoSiigoId: null })).status, 400);
  }
  api.en("2026-12-01T12:00:00Z");
  assert.equal((await api.programar({ ...movil, desde: "2026-12-31" })).status, 400);
});

test("PostgreSQL conserva las reglas y solo revela al vendedor el desglose vigente en Bogotá", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Sede" (id int PRIMARY KEY);
    CREATE TABLE "RegistroVendedorVenta" (id int PRIMARY KEY);
    CREATE TABLE "Venta" (id int PRIMARY KEY);
  `);
  await db.exec(readFileSync(new URL("../scripts/apply-iva.sql", import.meta.url), "utf8"));
  const sql = partes => partes.reduce((texto, parte, i) => texto + "$" + i + parte);
  const api = rutas({
    $queryRaw: async (partes, ...valores) => (await db.query(sql(partes), valores)).rows,
    $executeRaw: async (partes, ...valores) => (await db.query(sql(partes), valores)).affectedRows,
  });
  assert.deepEqual(await (await api.historial()).json(), { reglas: [] });
  const competidores = await Promise.all([1, 2].map(() => api.programar({
    ...movil, codigoSiigo: " 001 ", motivo: " " + movil.motivo + " ", autor: "Otro", id: 1000,
  })));
  assert.deepEqual(competidores.map(r => r.status).sort(), [201, 409]);
  const { reglas: [primera] } = await competidores.find(r => r.status === 201).json();
  assert.equal(primera.autor, admin.id + " · " + admin.perfilNombre);
  assert.ok(primera.creadoEn);
  assert.notEqual(primera.id, 1000);
  assert.equal(primera.motivo, movil.motivo);
  assert.equal(primera.codigoSiigo, movil.codigoSiigo);
  assert.equal((await api.programar({ ...movil, porcentaje: 10 })).status, 409);
  const siguientes = [
    { ...movil, desde: "2090-02-01", porcentaje: 7.25, impuestoSiigoId: 17, codigoSiigo: "OTRO" },
    { ...movil, categoria: "SERVICIO", tratamiento: "EXCLUIDO", porcentaje: 0, impuestoSiigoId: null, codigoSiigo: "SRV" },
    { ...movil, categoria: "ELECTRODOMESTICO", tratamiento: "EXENTO", porcentaje: 0, impuestoSiigoId: 14, codigoSiigo: "ELEC" },
  ];
  for (const regla of siguientes) assert.equal((await api.programar(regla)).status, 201);
  api.como(auditor);
  assert.equal((await api.historial()).status, 403);
  api.como(admin);
  const listado = await api.historial();
  assert.equal(listado.status, 200);
  assert.match(listado.headers.get("cache-control"), /private, no-store/);
  const { reglas } = await listado.json();
  assert.equal(reglas.length, 4);
  assert.equal(reglas[0].desde, "2090-02-01");
  assert.deepEqual(reglas.at(-1), primera);

  async function verificar(categoria, esperada) {
    const respuesta = await api.consultar("categoria=" + categoria + "&fecha=2099-01-01");
    assert.equal(respuesta.status, 200);
    assert.match(respuesta.headers.get("cache-control"), /private, no-store/);
    // El control de campos impide divulgar autor, motivo y referencias internas de Siigo.
    assert.deepEqual(await respuesta.json(), { regla: esperada && {
      categoria, tratamiento: esperada.tratamiento, porcentaje: esperada.porcentaje, desde: esperada.desde,
    } });
  }
  api.como(vendedor);
  await verificar("TELEFONIA", null);
  api.en("2090-01-01T05:00:00.000Z");
  await verificar("TELEFONIA", movil);
  await verificar("SERVICIO", siguientes[1]);
  await verificar("ELECTRODOMESTICO", siguientes[2]);
  api.en("2090-02-01T04:59:59.999Z");
  await verificar("TELEFONIA", movil);
  api.en("2090-02-01T05:00:00.000Z");
  await verificar("TELEFONIA", siguientes[0]);
  await verificar("SERVICIO", siguientes[1]);
  for (const usuario of [auditor, { ...admin, perfilId: null }, { ...vendedor, perfilTipo: "APOYO_OPERATIVO" }]) {
    api.como(usuario);
    await verificar("TELEFONIA", siguientes[0]);
  }
  await assert.rejects(db.exec('UPDATE "ReglaIva" SET "porcentaje" = 5'), /inmutable/);
  await assert.rejects(db.exec('DELETE FROM "ReglaIva"'), /inmutable/);
  api.como(admin);
  assert.deepEqual(await (await api.historial()).json(), { reglas });
});
