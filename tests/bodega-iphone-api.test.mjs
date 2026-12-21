import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { crearBaseIphone, iphoneAdmin } from "./helpers/bodega-iphone-db.mjs";

const route = "app/api/bodega-iphone/route.ts";
const url = "http://qa.local/api/bodega-iphone";
const equipo = {
  accion: "ingresar", imeis: ["001234567890125", "001234567890126"],
  referencia: "iPhone 14", capacidad: "128 GB", condicion: "USADO", bateria: 85, color: "Negro",
  costo: "1500000.25", fechaIngreso: "2026-11-02", observaciones: "Compra de prueba",
  estadoFinanciero: "PENDIENTE", deuda: { valor: "1450000.25", fecha: "2026-11-01", vencimiento: "2026-12-01" },
  clave: "ingreso-qa-123",
};

async function post(api, payload) {
  const response = await api.POST(new Request(url, {
    method: "POST", body: JSON.stringify(payload), headers: { "Content-Type": "application/json" },
  }));
  return { status: response.status, body: await response.json() };
}

async function get(api, query = "") {
  const response = await api.GET(new Request(url + query));
  return { status: response.status, body: await response.json() };
}

test("acceso por sesión y perfil activo, servidor responde 503 con esquema aún sin aplicar", async (t) => {
  const db = await crearBaseIphone(t, { aplicarMigracion: false });
  assert.equal((await get(db.load(route, null))).status, 401);
  for (const perfilTipo of ["SUPERVISOR_TIENDA", "VENDEDOR", "BODEGA"]) {
    assert.equal((await post(db.load(route, { ...iphoneAdmin, perfilTipo }), equipo)).status, 403);
  }
  assert.equal((await get(db.load(route))).status, 503);
  await db.aplicarMigracion();
  await db.aplicarMigracion();
  const audit = db.load(route, { ...iphoneAdmin, perfilTipo: "AUDITOR", rolNombre: "AUDITOR" });
  assert.equal((await get(audit)).status, 200);
  const rollback = readFileSync(new URL("../scripts/revert-bodega-iphone-schema.sql", import.meta.url), "utf8");
  await db.pg.exec(rollback);
  assert.equal((await get(audit)).status, 503);
});

test("vista previa, registro indivisible y reserva de IMEI entre inventarios", async (t) => {
  const db = await crearBaseIphone(t);
  const api = db.load(route);
  await db.pg.query('INSERT INTO "Inventario" (imei) VALUES ($1)', [` ${equipo.imeis[1]} `]);
  assert.deepEqual(await post(api, { ...equipo, accion: "previsualizar" }), {
    status: 200, body: { existentes: [equipo.imeis[1]] },
  });
  assert.equal((await post(api, equipo)).status, 409);
  assert.equal((await get(api)).body.items.length, 0);
  assert.equal((await post(api, { ...equipo, imeis: [equipo.imeis[0]], bateria: null })).status, 400);
  assert.equal((await post(api, { ...equipo, imeis: [equipo.imeis[0], equipo.imeis[0]] })).status, 400);
  const alta = { ...equipo, imeis: [equipo.imeis[0]], condicion: "NUEVO", bateria: null };
  assert.deepEqual(await post(api, alta), { status: 200, body: { cantidad: 1 } });
  assert.deepEqual(await post(api, alta), { status: 200, body: { cantidad: 1 } });
  assert.equal((await post(api, { ...alta, color: "Blanco" })).status, 409);
  const { items, sedes } = (await get(api)).body;
  assert.equal(items.length, 1);
  assert.equal(items[0].imei, equipo.imeis[0]);
  assert.equal(items[0].estadoFisico, "DISPONIBLE");
  assert.deepEqual(sedes.map((sede) => sede.id), [2, 3]);
  await assert.rejects(db.pg.query('INSERT INTO "InventarioPrincipal" (imei) VALUES ($1)', [alta.imeis[0]]), /pertenece a Bodega iPhone/);
  await assert.rejects(db.pg.query('INSERT INTO "InventarioSede" (imei, "sedeId") VALUES ($1, 2)', [alta.imeis[0]]), /pertenece a Bodega iPhone/);
  await assert.rejects(db.pg.query('DELETE FROM "BodegaIphoneEquipo" WHERE id = $1', [items[0].id]), /historial/);
  const rollback = readFileSync(new URL("../scripts/revert-bodega-iphone-schema.sql", import.meta.url), "utf8");
  await assert.rejects(db.pg.exec(rollback), /equipos registrados/);
  await db.pg.exec("ROLLBACK");
  assert.equal((await get(api)).body.items.length, 1);
});

test("abonos masivos, reintentos, pago total y edición auditada con saldos independientes", async (t) => {
  const db = await crearBaseIphone(t);
  const api = db.load(route);
  assert.equal((await post(api, equipo)).status, 200);
  assert.equal((await post(api, {
    ...equipo, imeis: ["001234567890127"], clave: "ingreso-pagado-qa",
    estadoFinanciero: "CANCELADO", deuda: undefined,
  })).status, 200);
  const [cancelado, segundo, primero] = (await get(api)).body.items;
  assert.equal(cancelado.pagado, 1500000.25);
  assert.equal(cancelado.vencimiento, null);
  assert.equal(cancelado.saldo, 0);
  const abono = {
    accion: "pagar", clave: "pago-qa-123", fecha: "2026-11-05", referencia: "TRX-01", observaciones: "Abono",
    pagos: [{ id: primero.id, valor: "250000.1" }, { id: segundo.id, valor: "250000.2" }],
  };
  assert.equal((await post(api, { ...abono, observaciones: "" })).status, 400);
  assert.equal((await post(api, { ...abono, pagos: [...abono.pagos, { id: cancelado.id, valor: 10 }] })).status, 409);
  assert.equal((await get(api)).body.items[2].saldo, 1450000.25);
  assert.equal((await post(api, abono)).status, 200);
  assert.equal((await post(api, { ...abono, pagos: [...abono.pagos].reverse() })).status, 200);
  const parcial = (await get(api)).body.items[2];
  assert.equal(parcial.estadoFinanciero, "ABONO_PARCIAL");
  assert.equal(parcial.saldo, 1200000.15);
  assert.equal((await post(api, {
    ...abono, clave: "pago-total-qa", pagos: [{ id: primero.id, valor: parcial.saldo }],
  })).status, 200);
  const liquidado = (await get(api)).body.items[2];
  assert.equal(liquidado.estadoFinanciero, "CANCELADO");
  assert.equal(liquidado.saldo, 0);
  assert.equal(liquidado.estadoFisico, "DISPONIBLE");
  assert.equal((await post(api, { ...equipo, accion: "editar", id: primero.id, costo: 100 })).status, 409);
  assert.equal((await post(api, { ...equipo, accion: "editar", id: primero.id, color: "Blanco" })).status, 200);
  const { eventos } = (await get(api, `?historial=${primero.id}`)).body;
  assert.deepEqual(eventos.map((evento) => evento.tipo), ["EDICION", "PAGO_PROVEEDOR", "PAGO_PROVEEDOR", "INGRESO"]);
  assert.equal(eventos[1].usuario, iphoneAdmin.nombre);
  assert.equal(eventos[1].detalle.referencia, "TRX-01");
  assert.equal(eventos[0].detalle.color.antes, "Negro");
});
