import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { modules, admin } from "./invoice-payments-test-helpers.mjs";

const actor = { ...admin, usuario: "admin-qa" };
const initialVersion = "2026-11-29T12:00:00.000Z";
const input = (changes = {}) => ({ id: 10, motivo: "Equipo recibido físicamente en bodega principal", expectedUpdatedAt: initialVersion, ...changes });
const schema = `
CREATE TABLE "Sede" (id INT PRIMARY KEY, nombre TEXT);
CREATE TABLE "InventarioPrincipal" (id INT PRIMARY KEY, imei TEXT UNIQUE, referencia TEXT, color TEXT, costo FLOAT,
 estado TEXT, "estadoCobro" TEXT, "sedeDestinoId" INT, "fechaEnvio" TIMESTAMPTZ, observacion TEXT, "updatedAt" TIMESTAMPTZ);
CREATE TABLE "InventarioSede" (id INT PRIMARY KEY, imei TEXT, "inventarioPrincipalId" INT, "estadoActual" TEXT);
CREATE TABLE "Venta" (id INT PRIMARY KEY, serial TEXT);
CREATE TABLE "PrestamoSede" (id INT PRIMARY KEY, imei TEXT, estado TEXT, "montoPago" FLOAT, "fechaAprobacionPago" TIMESTAMPTZ);
CREATE TABLE "RegistroVendedorVenta" (id INT PRIMARY KEY, "serialImei" TEXT, "eliminadoEn" TIMESTAMPTZ, "ventaIdRelacionada" INT,
 "estadoVentaRegistro" TEXT DEFAULT 'PENDIENTE', "estadoFacturacion" TEXT DEFAULT 'PENDIENTE', "siigoInvoiceId" TEXT,
 "siigoCreditNoteId" TEXT, "siigoCreditNoteCreatedAt" TIMESTAMPTZ, "siigoCreditNoteError" TEXT);
CREATE TABLE "FacturaInventarioStand" (id INT PRIMARY KEY, estado TEXT);
CREATE TABLE "FacturaInventarioStandItem" (id INT PRIMARY KEY, imei TEXT, "facturaId" INT);
CREATE TABLE "MovimientoInventario" (id SERIAL PRIMARY KEY, imei TEXT, "tipoMovimiento" TEXT, referencia TEXT, color TEXT,
 costo FLOAT, origen TEXT, "estadoFinanciero" TEXT, "sedeId" INT, observacion TEXT, "createdAt" TIMESTAMPTZ DEFAULT now());
CREATE TABLE "MovimientoCajaSede" (id INT PRIMARY KEY, "prestamoId" INT, tipo TEXT, valor FLOAT);
CREATE TABLE "CajaMovimiento" (id INT PRIMARY KEY, tipo TEXT, valor FLOAT);
INSERT INTO "Sede" VALUES(5,'SEDE QA');
INSERT INTO "Sede" VALUES(1,'BODEGA PRINCIPAL');
INSERT INTO "InventarioPrincipal" VALUES(10,'355000000000001','Equipo QA','Negro',490000,'PAGO','PAGADO',5,'2026-11-06','Observación previa','2026-11-29T12:00:00Z');
INSERT INTO "PrestamoSede" VALUES(20,'355000000000001','PAGADO',490000,'2026-11-06');
INSERT INTO "MovimientoCajaSede" VALUES(1,20,'INGRESO',490000),(2,20,'EGRESO',490000);
INSERT INTO "CajaMovimiento" VALUES(1,'INGRESO',490000),(2,'EGRESO',490000);
`;
const names = { inventarioPrincipal: "InventarioPrincipal", inventarioSede: "InventarioSede", venta: "Venta", prestamoSede: "PrestamoSede",
 registroVendedorVenta: "RegistroVendedorVenta", facturaInventarioStandItem: "FacturaInventarioStandItem", sede: "Sede", movimientoInventario: "MovimientoInventario" };
const identifier = name => { assert.match(name, /^[a-zA-Z][a-zA-Z0-9]*$/); return `"${name}"`; };
function adapter(pg, state) {
  const query = async (sql, values = []) => { state.calls.push(sql); return pg.query(sql, values); };
  function whereSql(where, values) {
    return Object.entries(where).map(([key, value]) => {
      if (key === "OR") return `(${value.map(child => whereSql(child, values)).join(" OR ")})`;
      if (value === null) return `${identifier(key)} IS NULL`;
      if (value && typeof value === "object" && !(value instanceof Date)) {
        assert.equal(value.mode, "insensitive"); values.push(value.equals);
        return `lower(${identifier(key)})=lower($${values.length})`;
      }
      values.push(value); return `${identifier(key)}=$${values.length}`;
    }).join(" AND ");
  }
  const db = {};
  for (const [model, table] of Object.entries(names)) db[model] = {
    async findMany({ where = {}, select, orderBy } = {}) {
      const values = [];
      const order = orderBy ? ` ORDER BY ${Object.entries(orderBy).map(([key, direction]) => `${identifier(key)} ${direction}`).join(",")}` : "";
      return (await query(`SELECT ${select ? Object.keys(select).filter(key => select[key]).map(identifier).join(",") : "*"} FROM "${table}"${Object.keys(where).length ? ` WHERE ${whereSql(where, values)}` : ""}${order}`, values)).rows;
    },
    async findFirst(args) { return (await this.findMany(args))[0] ?? null; },
    async findUnique(args) { return this.findFirst(args); },
    async findUniqueOrThrow(args) { const value = await this.findUnique(args); assert.ok(value); return value; },
    async updateMany({ where, data }) {
      assert.equal(model, "inventarioPrincipal", "Only principal state may be changed");
      const entries = Object.entries(data); const values = entries.map(([, value]) => value);
      const result = await query(`UPDATE "${table}" SET ${entries.map(([key], i) => `${identifier(key)}=$${i + 1}`).join(",")},"updatedAt"=clock_timestamp() WHERE ${whereSql(where, values)}`, values);
      return { count: result.affectedRows };
    },
    async create({ data }) {
      assert.equal(model, "movimientoInventario", "Only the audit event may be created");
      if (state.failAudit) throw new Error("Synthetic audit failure");
      const entries = Object.entries(data);
      return (await query(`INSERT INTO "${table}" (${entries.map(([key]) => identifier(key)).join(",")}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`, entries.map(([, value]) => value))).rows[0];
    },
  };
  const raw = (parts, ...values) => query(parts.reduce((sql, part, i) => sql + (i ? `$${i}` : "") + part, ""), values);
  db.$queryRaw = async (...args) => (await raw(...args)).rows;
  db.$executeRaw = async (...args) => (await raw(...args)).affectedRows;
  db.$transaction = async (callback, options) => {
    state.transactions.push(options);
    if (state.failCode) throw Object.assign(new Error("Synthetic database conflict"), { code: state.failCode });
    return pg.transaction(async tx => { await tx.exec(`SET TRANSACTION ISOLATION LEVEL ${options.isolationLevel === "Serializable" ? "SERIALIZABLE" : "REPEATABLE READ"}`); return callback(adapter(tx, state)); });
  };
  return db;
}
async function setup(session = actor) {
  const pg = new PGlite(); await pg.exec(schema);
  const state = { calls: [], transactions: [] };
  const loader = modules(adapter(pg, state), { session });
  return { pg, state, service: loader.load("lib/warehouse-principal-correction.ts"), route: loader.load("app/api/inventario-principal/corregir-bodega/route.ts") };
}
const rows = async (pg, table) => (await pg.query(`SELECT * FROM "${table}" ORDER BY id`)).rows;
const review = x => x.service.readWarehousePrincipalCorrection(10, actor);
const correct = (x, changes = {}) => x.service.correctWarehousePrincipalToStock(input(changes), actor);
const rejects = (promise, status, code) => assert.rejects(promise, error => error.status === status && (!code || error.code === code));
const routeRequest = (body, extra = {}) => new Request("https://conectamos.app/api/inventario-principal/corregir-bodega", {
 method: "POST", headers: { "content-type": "application/json", origin: "https://conectamos.app", ...extra }, body: JSON.stringify(body),
});

test("corrección preserva pagos, préstamo y registro eliminado; cambia sólo principal y agrega auditoría atómica", async () => {
  const x = await setup();
  try {
    await x.pg.exec(`INSERT INTO "RegistroVendedorVenta" (id,"serialImei","eliminadoEn","estadoFacturacion") VALUES(30,'355000000000001',now(),'NOTA_CREDITO');`);
    const financialTables = ["PrestamoSede", "MovimientoCajaSede", "CajaMovimiento", "RegistroVendedorVenta", "Venta", "InventarioSede"];
    const before = await Promise.all(financialTables.map(name => rows(x.pg, name)));
    const preflight = await review(x); assert.equal(preflight.puedeCorregir, true); assert.equal(preflight.equipo.sedeDestinoNombre, "SEDE QA");
    assert.ok(x.state.calls.every(sql => !/LOCK TABLE|FOR UPDATE/.test(sql)), "GET must not acquire write-blocking locks");
    const result = await correct(x); assert.equal(result.ok, true); assert.equal(result.pagosConservados, true);
    assert.equal(result.equipo.estado, "BODEGA"); assert.equal(result.equipo.estadoCobro, null); assert.equal(result.equipo.sedeDestinoNombre, null);
    const [principal] = await rows(x.pg, "InventarioPrincipal");
    assert.equal(principal.sedeDestinoId, null); assert.equal(principal.fechaEnvio, null); assert.match(principal.observacion, /^Observación previa\n/);
    assert.match(principal.observacion, /Equipo recibido/);
    assert.deepEqual(await Promise.all(financialTables.map(name => rows(x.pg, name))), before);
    const [event] = await rows(x.pg, "MovimientoInventario"); assert.equal(event.tipoMovimiento, "CORRECCION_RETORNO_PAGADO_PRINCIPAL"); assert.equal(event.sedeId, 1);
    const audit = JSON.parse(event.observacion); assert.deepEqual(audit.prestamosPagadosIds, [20]); assert.equal(audit.actor.usuarioId, actor.id);
    assert.equal(audit.actor.perfilId, actor.perfilId); assert.equal(audit.actor.usuario, actor.usuario); assert.equal(audit.antes.estado, "PAGO"); assert.equal(audit.despues.estado, "BODEGA");
    const locks = x.state.calls.findIndex(sql => /LOCK TABLE/.test(sql)); const rowLock = x.state.calls.findIndex(sql => /FOR UPDATE/.test(sql));
    assert.ok(locks > -1 && locks < rowLock); assert.match(x.state.calls[locks], /"RegistroVendedorVenta".*"Venta" IN SHARE MODE/);
    assert.ok(x.state.calls.some(sql => /lock_timeout = '3s'/.test(sql))); assert.ok(x.state.calls.some(sql => /statement_timeout = '5s'/.test(sql)));
    assert.equal(x.state.transactions.at(-1).isolationLevel, "Serializable"); assert.equal(x.state.transactions.at(-1).timeout, 10000);
  } finally { await x.pg.close(); }
});

test("rechaza inventario por IMEI o vínculo, ventas, préstamos activos/desconocidos y vínculos Stand", async () => {
  const x = await setup();
  try {
    const cases = [
      ["InventarioSede", `INSERT INTO "InventarioSede" VALUES(1,'355000000000001',null,'BODEGA')`, /inventario/],
      ["InventarioSede", `INSERT INTO "InventarioSede" VALUES(1,'otro-imei',10,'VENDIDO')`, /inventario/],
      ["Venta", `INSERT INTO "Venta" VALUES(1,'355000000000001')`, /venta vigente/],
      ["PrestamoSede", `INSERT INTO "PrestamoSede" VALUES(99,'355000000000001','PAGO_PENDIENTE_APROBACION',null,null)`, /activo/],
      ["PrestamoSede", `INSERT INTO "PrestamoSede" VALUES(99,'355000000000001','DESCONOCIDO',null,null)`, /no reconocido/],
      ["FacturaInventarioStandItem", `INSERT INTO "FacturaInventarioStandItem" VALUES(1,'355000000000001',1)`, /Stand/],
    ];
    for (const [table, sql, expected] of cases) {
      await x.pg.exec(sql); const result = await review(x); assert.equal(result.puedeCorregir, false); assert.ok(result.bloqueos.some(value => expected.test(value)));
      await rejects(correct(x), 409, "NOT_ELIGIBLE"); await x.pg.exec(`DELETE FROM "${table}" WHERE id=${table === "PrestamoSede" ? 99 : 1}`);
    }
    assert.equal((await rows(x.pg, "MovimientoInventario")).length, 0); assert.equal((await rows(x.pg, "InventarioPrincipal"))[0].estado, "PAGO");
  } finally { await x.pg.close(); }
});

test("todo registro comercial activo bloquea, aun con nota crédito SIIGO; sólo su eliminación normal libera la corrección", async () => {
  const x = await setup();
  try {
    await x.pg.exec(`INSERT INTO "RegistroVendedorVenta" (id,"serialImei","estadoFacturacion") VALUES(30,'355000000000001','NOTA_CREDITO')`);
    assert.equal((await review(x)).puedeCorregir, false);
    await x.pg.exec(`UPDATE "RegistroVendedorVenta" SET "siigoCreditNoteId"='note-qa',"siigoCreditNoteCreatedAt"=now()`);
    assert.equal((await review(x)).puedeCorregir, false); await rejects(correct(x), 409, "NOT_ELIGIBLE");
    await x.pg.exec(`UPDATE "RegistroVendedorVenta" SET "eliminadoEn"=now()`);
    const before = await rows(x.pg, "RegistroVendedorVenta");
    await correct(x); assert.deepEqual(await rows(x.pg, "RegistroVendedorVenta"), before);
  } finally { await x.pg.close(); }
});

test("doble confirmación y revisión obsoleta no repiten corrección ni evento", async () => {
  const x = await setup();
  try {
    await rejects(correct(x, { expectedUpdatedAt: "2026-11-28T12:00:00.000Z" }), 409, "STALE_REVIEW");
    // PGlite serializes its single connection; this verifies the real SQL CAS and
    // atomic re-read, not a claim of a multi-connection PostgreSQL load test.
    const results = await Promise.allSettled([correct(x), correct(x)]);
    assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(results.find(item => item.status === "rejected").reason.status, 409);
    assert.equal((await rows(x.pg, "MovimientoInventario")).length, 1);
    assert.equal((await review(x)).puedeCorregir, false);
  } finally { await x.pg.close(); }
});

test("POST revalida bloqueos nuevos después del GET y revierte estado si falla la auditoría", async () => {
  const x = await setup();
  try {
    assert.equal((await review(x)).puedeCorregir, true);
    await x.pg.exec(`INSERT INTO "Venta" VALUES(1,'355000000000001')`); await rejects(correct(x), 409, "NOT_ELIGIBLE");
    await x.pg.exec('DELETE FROM "Venta"'); x.state.failAudit = true;
    await assert.rejects(correct(x), /Synthetic audit failure/);
    assert.equal((await rows(x.pg, "InventarioPrincipal"))[0].estado, "PAGO"); assert.equal((await rows(x.pg, "MovimientoInventario")).length, 0);
  } finally { await x.pg.close(); }
});

test("roles y perfiles restringidos reciben 401/403 antes de consultar datos o iniciar transacción", async () => {
  const denyDb = new Proxy({}, { get(_target, key) { if (key === "__esModule") return false; throw new Error("Must not access database"); } });
  for (const session of [null, { ...actor, rolNombre: "BODEGA" }, { ...actor, rolNombre: "AUDITOR" }, { ...actor, perfilTipo: "SUPERVISOR_TIENDA" }, { ...actor, perfilTipo: "VENDEDOR" }]) {
    const loader = modules(denyDb, { session }); const service = loader.load("lib/warehouse-principal-correction.ts");
    const route = loader.load("app/api/inventario-principal/corregir-bodega/route.ts"); const expected = session ? 403 : 401;
    await rejects(service.readWarehousePrincipalCorrection(10, session), expected); await rejects(service.correctWarehousePrincipalToStock(input(), session), expected);
    for (const response of [await route.GET(new Request("https://conectamos.app/api/inventario-principal/corregir-bodega?id=10")), await route.POST(routeRequest(input()))]) {
      assert.equal(response.status, expected); assert.match(response.headers.get("cache-control"), /no-store/);
    }
  }
});

test("entrada estricta, mismo origen, estados exactos y conflictos de bloqueo", async () => {
  const x = await setup();
  try {
    for (const body of [input({ id: "10" }), input({ id: true }), input({ id: 0 }), input({ id: 1.1 }), input({ id: 2147483648 }), input({ motivo: "corto" }), input({ motivo: "x".repeat(501) }), input({ expectedUpdatedAt: "2026-11-29" }), { ...input(), estado: "BODEGA" }]) {
      assert.equal((await x.route.POST(routeRequest(body))).status, 400);
    }
    for (const query of ["id=10&id=11", "id=1e1", "id=+10", "id=10&force=1"]) assert.equal((await x.route.GET(new Request(`https://conectamos.app/api/inventario-principal/corregir-bodega?${query}`))).status, 400);
    assert.equal((await x.route.POST(routeRequest(input(), { origin: "https://other.test" }))).status, 403);
    assert.equal((await x.route.POST(routeRequest(input(), { "sec-fetch-site": "cross-site" }))).status, 403);
    assert.equal((await x.route.POST(routeRequest(input(), { "content-type": "text/plain" }))).status, 415);
    assert.equal((await x.route.POST(new Request("https://conectamos.app/api/inventario-principal/corregir-bodega", { method: "POST", headers: { "content-type": "application/json", origin: "https://conectamos.app" }, body: "{" }))).status, 400);
    assert.equal(x.state.transactions.length, 0);
    await x.pg.exec('DELETE FROM "Sede" WHERE id=1');
    assert.ok((await review(x)).bloqueos.some(value => /No existe.*BODEGA PRINCIPAL/.test(value)));
    await rejects(correct(x), 409, "NOT_ELIGIBLE"); await x.pg.exec(`INSERT INTO "Sede" VALUES(1,'BODEGA PRINCIPAL')`);
    for (const [estado, cobro] of [["BODEGA", "PAGADO"], ["PRESTAMO", "PENDIENTE"], ["PAGO", null]]) {
      await x.pg.query('UPDATE "InventarioPrincipal" SET estado=$1,"estadoCobro"=$2', [estado, cobro]);
      assert.equal((await review(x)).puedeCorregir, false); await rejects(correct(x), 409, "NOT_ELIGIBLE");
    }
    for (const code of ["55P03", "40001", "40P01", "57014", "P2034", "P2028"]) { x.state.failCode = code; await rejects(correct(x), 409, "CONCURRENT_CHANGE"); }
  } finally { await x.pg.close(); }
});

test("Railway admite el dominio público configurado detrás de HTTP interno sin confiar en forwarded-host", async () => {
  const previousAppUrl = process.env.APP_URL;
  const previousRailwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
  const x = await setup();
  try {
    process.env.APP_URL = "https://conectamos.app";
    process.env.RAILWAY_PUBLIC_DOMAIN = "conectamos-production.up.railway.app";
    const request = (origin, extra = {}, body = input()) => new Request("http://127.0.0.1:8080/api/inventario-principal/corregir-bodega", {
      method: "POST", headers: { "content-type": "application/json", ...(origin === undefined ? {} : { origin }), ...extra }, body: JSON.stringify(body),
    });
    for (const origin of [undefined, "null", "http://conectamos.app", "https://other.test", "https://conectamos.app.attacker.test", "https://conectamos.app/path"]) {
      assert.equal((await x.route.POST(request(origin, { "x-forwarded-host": "conectamos.app", "x-forwarded-proto": "https" }))).status, 403);
    }
    assert.equal((await x.route.POST(request("https://conectamos.app", { "sec-fetch-site": "cross-site" }))).status, 403);
    assert.equal(x.state.transactions.length, 0);
    assert.equal((await x.route.POST(request("https://conectamos-production.up.railway.app", {}, { ...input(), id: "10" }))).status, 400);
    const result = await x.route.POST(request("https://conectamos.app"));
    assert.equal(result.status, 200);
    assert.equal((await result.json()).equipo.estado, "BODEGA");
    assert.equal((await rows(x.pg, "MovimientoInventario")).length, 1);
  } finally {
    if (previousAppUrl === undefined) delete process.env.APP_URL; else process.env.APP_URL = previousAppUrl;
    if (previousRailwayDomain === undefined) delete process.env.RAILWAY_PUBLIC_DOMAIN; else process.env.RAILWAY_PUBLIC_DOMAIN = previousRailwayDomain;
    await x.pg.close();
  }
});
