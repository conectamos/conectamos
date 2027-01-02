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

function post(api, payload) {
  return api.POST(new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }));
}

function guardar(api, nombre) {
  return post(api, { accion: "agregar-referencia", nombre });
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
  const editar = { accion: "editar-referencia", id: 1, nombre: "iPhone 15" };
  const quitar = { accion: "quitar-referencia", id: 1 };
  assert.equal((await post(admin, editar)).status, 503);
  assert.equal((await post(admin, quitar)).status, 503);
  assert.equal((await admin.GET(new Request(url))).status, 200);

  const sinSesion = db.load(ruta, null);
  const sede = db.load(ruta, iphoneOperadorSede);
  await db.pg.exec(migracion);
  assert.equal((await consultar(sinSesion)).status, 401);
  assert.equal((await guardar(sinSesion, "iPhone 15")).status, 401);
  assert.equal((await consultar(sede)).status, 403);
  assert.equal((await guardar(sede, "iPhone 15")).status, 403);
  assert.equal((await post(sinSesion, editar)).status, 401);
  assert.equal((await post(sinSesion, quitar)).status, 401);
  assert.equal((await post(sede, editar)).status, 403);
  assert.equal((await post(sede, quitar)).status, 403);
  assert.deepEqual(await (await consultar(admin)).json(), { referencias: [] });
});

test("editar y quitar referencias cambia el catálogo y conserva las fichas, envíos e historial registrados", async (t) => {
  const db = await crearBaseIphone(t);
  const api = db.load(ruta);
  await db.pg.exec(migracion);
  const nombreOriginal = "iPhone 15 de prueba";
  const { referencia } = await (await guardar(api, nombreOriginal)).json();
  const { referencia: otra } = await (await guardar(api, "iPhone edición especial")).json();
  const altaProveedor = await post(api, { accion: "agregar-proveedor", nombre: "Proveedor prueba referencias" });
  assert.equal(altaProveedor.status, 200);
  const { proveedor } = await altaProveedor.json();

  const altaEquipo = await post(api, {
    accion: "ingresar", compra: { fechaAdquisicion: "2026-10-31", tratamiento: "EXCLUIDA", ivaProveedor: "0", ivaDescontable: "0", soporte: "CC-1022" }, clave: "referencia-prueba-conservacion", imeis: ["001234567890148"],
    referencia: nombreOriginal, capacidad: "128 GB", condicion: "USADO", bateria: 88,
    color: "Negro", costo: 1500000, fechaIngreso: "2026-12-04",
    proveedorCompraId: proveedor.id, estadoFinanciero: "CANCELADO",
  });
  assert.equal(altaEquipo.status, 200);
  const { items: [equipo] } = await (await api.GET(new Request(url))).json();
  const envio = await post(api, { accion: "enviar", ids: [equipo.id], sedeId: 2 });
  assert.equal(envio.status, 200);
  const { prestamoIds: [prestamoId] } = await envio.json();
  const apiSede = db.load("app/api/prestamos/aprobar/route.ts", iphoneOperadorSede);
  assert.equal((await post(apiSede, { id: prestamoId })).status, 409);

  const tablasHistoricas = ["BodegaIphoneEquipo", "BodegaIphoneEvento", "PrestamoSede", "MovimientoInventario", "InventarioSede"];
  const estadoHistorico = () => Promise.all(tablasHistoricas.map(async (tabla) => (
    await db.pg.query(`SELECT * FROM "${tabla}" ORDER BY id`)
  ).rows));
  const antes = await estadoHistorico();
  assert.ok(antes.every((filas) => filas.length > 0));

  const editar = { accion: "editar-referencia", id: referencia.id };
  assert.equal((await post(api, { ...editar, nombre: " " })).status, 400);
  const duplicado = await post(api, { ...editar, nombre: " IPHONE EDICION ESPECIAL " });
  assert.equal(duplicado.status, 409);
  assert.deepEqual(await (await consultar(api)).json(), { referencias: [referencia, otra] });

  const cambios = { ...editar, nombre: "iPhone 15 128 GB" };
  const editada = { id: referencia.id, nombre: cambios.nombre };
  for (const respuesta of [await post(api, cambios), await post(api, cambios)]) {
    assert.equal(respuesta.status, 200);
    assert.deepEqual(await respuesta.json(), { referencia: editada });
  }
  assert.deepEqual(await (await consultar(api)).json(), { referencias: [editada, otra] });
  assert.deepEqual(await estadoHistorico(), antes);

  const quitar = { accion: "quitar-referencia", id: referencia.id };
  for (const respuesta of [await post(api, quitar), await post(api, quitar)]) {
    assert.equal(respuesta.status, 200);
    assert.deepEqual(await respuesta.json(), { id: referencia.id });
  }
  assert.deepEqual(await (await consultar(api)).json(), { referencias: [otra] });
  assert.equal((await post(api, cambios)).status, 404);
  assert.deepEqual(await estadoHistorico(), antes);
});
