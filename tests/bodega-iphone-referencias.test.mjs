import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { crearBaseIphone, iphoneOperadorSede } from "./helpers/bodega-iphone-db.mjs";

const ruta = "app/api/bodega-iphone/route.ts";
const url = "http://qa.local/api/bodega-iphone";
const migracion = readFileSync(new URL("../scripts/apply-bodega-iphone-referencias-schema.sql", import.meta.url), "utf8");

function consultar(api) {
  return api.GET(new Request(`${url}?referencias=1`));
}

function guardar(api, nombre) {
  return api.POST(new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accion: "agregar-referencia", nombre }),
  }));
}

test("las referencias tienen un catálogo persistente y reutilizan el nombre al agregar variantes equivalentes", async (t) => {
  const db = await crearBaseIphone(t);
  const admin = db.load(ruta);
  await db.pg.exec(migracion);
  const vacio = await consultar(admin);
  assert.equal(vacio.status, 200);
  assert.deepEqual(await vacio.json(), { referencias: [] });

  const primera = await guardar(admin, "  iPhone   15 edición  ");
  assert.equal(primera.status, 200);
  const { referencia } = await primera.json();
  assert.ok(Number.isInteger(referencia.id));
  assert.equal(referencia.nombre, "iPhone 15 edición");

  const [reintento1, reintento2] = await Promise.all([
    guardar(admin, "IPHONE 15 EDICION"),
    guardar(admin, "iphone 15 edicio\u0301n"),
  ]);
  for (const reintento of [reintento1, reintento2]) {
    assert.equal(reintento.status, 200);
    assert.deepEqual(await reintento.json(), { referencia });
  }
  assert.equal((await guardar(admin, "x".repeat(161))).status, 400);
  assert.equal((await guardar(admin, "  ")).status, 400);
  assert.equal((await guardar(admin, "iPhone\0 Pro")).status, 400);

  const altasSimultaneas = await Promise.all([
    guardar(admin, "iPhone 16 Pro"),
    guardar(admin, "IPHONE 16 PRO"),
  ]);
  assert.ok(altasSimultaneas.every((respuesta) => respuesta.status === 200));
  const [alta1, alta2] = await Promise.all(altasSimultaneas.map((respuesta) => respuesta.json()));
  assert.deepEqual(alta1, alta2);

  await db.pg.exec(migracion);
  const persistida = await consultar(db.load(ruta));
  assert.deepEqual(await persistida.json(), { referencias: [referencia, alta1.referencia] });
});

test("el catálogo conserva los permisos de Bodega iPhone y su migración no bloquea el inventario", async (t) => {
  const db = await crearBaseIphone(t);
  const admin = db.load(ruta);
  assert.equal((await consultar(admin)).status, 503);
  assert.equal((await guardar(admin, "iPhone 15")).status, 503);
  assert.equal((await admin.GET(new Request(url))).status, 200);

  const sinSesion = db.load(ruta, null);
  const sede = db.load(ruta, iphoneOperadorSede);
  await db.pg.exec(migracion);
  assert.equal((await consultar(sinSesion)).status, 401);
  assert.equal((await guardar(sinSesion, "iPhone 15")).status, 401);
  assert.equal((await consultar(sede)).status, 403);
  assert.equal((await guardar(sede, "iPhone 15")).status, 403);
  assert.deepEqual(await (await consultar(admin)).json(), { referencias: [] });
});
