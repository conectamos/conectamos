import assert from "node:assert/strict";
import test from "node:test";
import { crearBaseIphone, iphoneAdmin, iphoneOperadorSede } from "./helpers/bodega-iphone-db.mjs";

const ruta = "app/api/bodega-iphone/route.ts";
const url = "http://qa.local/api/bodega-iphone";
const tablas = [
  "InventarioPrincipal", "Inventario", "InventarioSede", "PrestamoSede", "BodegaIphoneEquipo",
  "BodegaIphoneTraslado", "BodegaIphoneObligacion", "BodegaIphonePago", "BodegaIphoneEvento",
  "MovimientoInventario", "CajaMovimiento", "MovimientoCajaSede",
];
const ficha = {
  referencia: "iPhone 14 QA", capacidad: "128 GB", condicion: "USADO", bateria: 85,
  color: "Negro", costo: 1200000, fechaIngreso: "2026-12-01", observaciones: "Equipo QA",
};

async function post(handler, payload) {
  const response = await handler.POST(new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }));
  return { status: response.status, body: await response.json() };
}

async function leerEquipos(api, todos = true) {
  const response = await api.GET(new Request(url + (todos ? "?archivados=1" : "")));
  assert.equal(response.status, 200);
  return (await response.json()).items;
}

async function consultar(pg, tabla) {
  const orden = tabla === "BodegaIphoneObligacion" ? '"equipoId"' : "id";
  return (await pg.query(`SELECT * FROM "${tabla}" ORDER BY ${orden}`)).rows;
}

async function capturar(pg, seleccion = tablas) {
  return Object.fromEntries(await Promise.all(seleccion.map(async (tabla) => [tabla, await consultar(pg, tabla)])));
}

async function rechazarSinCambios(base, api, payload, status) {
  const antes = await capturar(base.pg);
  const respuesta = await post(api, payload);
  assert.equal(respuesta.status, status, respuesta.body.error);
  assert.deepEqual(await capturar(base.pg), antes);
}

async function preparar(t) {
  const base = await crearBaseIphone(t);
  await base.pg.query('INSERT INTO "InventarioPrincipal" (imei) VALUES ($1)', ["001234567899999"]);
  await base.pg.query('INSERT INTO "Inventario" (imei) VALUES ($1)', ["001234567899998"]);
  const api = base.load(ruta);
  const { status, body } = await post(api, { accion: "agregar-proveedor", nombre: "Mayorista QA masivo" });
  assert.equal(status, 200);

  async function alta(imei, datos = {}, financiado = true) {
    const respuesta = await post(api, {
      ...ficha, ...datos, accion: "ingresar", compra: { fechaAdquisicion: "2026-10-31", tratamiento: "EXCLUIDA", ivaProveedor: "0", ivaDescontable: "0", soporte: "CC-1022" }, imeis: [imei], clave: `alta-masiva-${imei}`,
      proveedorCompraId: body.proveedor.id, estadoFinanciero: financiado ? "PENDIENTE" : "CANCELADO",
      ...(financiado ? { deuda: { valor: 800000, fecha: "2026-12-01", vencimiento: "2026-12-15" } } : {}),
    });
    assert.equal(respuesta.status, 200, respuesta.body.error);
    return (await leerEquipos(api)).find((item) => item.imei === imei);
  }

  async function enviar(item, sedeId) {
    const respuesta = await post(api, { accion: "enviar", ids: [item.id], sedeId });
    assert.equal(respuesta.status, 200, respuesta.body.error);
    return respuesta.body.prestamoIds[0];
  }

  return { ...base, api, alta, enviar };
}

test("la edición de una selección cambia solo los campos elegidos, sincroniza la sede y revierte el lote ante un error", async (t) => {
  const base = await preparar(t);
  const { pg, api, alta, enviar, load } = base;
  const bodega = await alta("001234567899701", { referencia: "iPhone 13 QA", bateria: 72, costo: 1100000 }, false);
  const sede = await alta("001234567899702", { referencia: "iPhone 15 QA", capacidad: "256 GB", condicion: "NUEVO", bateria: null, color: "Blanco" });
  const otro = await alta("001234567899703", { color: "Rojo" });
  await pg.query('UPDATE "BodegaIphoneEquipo" SET referencia = $1, capacidad = $2 WHERE id = $3',
    [" iPhone 15 QA ", " 256 GB ", sede.id]);
  const prestamoId = await enviar(sede, 2);
  await pg.query('UPDATE "PrestamoSede" SET referencia = $1 WHERE id = $2', [" iPhone 15 de préstamo legado ", prestamoId]);
  await pg.query('UPDATE "InventarioSede" SET referencia = $1, "capacidadIphone" = $2 WHERE imei = $3',
    [" iPhone 15 de sede legado ", " 512 GB ", sede.imei]);
  const ids = [sede.id, bodega.id];
  const antes = await capturar(pg);
  const antesPorId = new Map((await leerEquipos(api)).map((item) => [item.id, item]));
  const cambios = { color: "Gris grafito", observaciones: null };

  for (const patch of [{}, { imei: "001234567899777" }, { proveedorCompraId: 1 }, { condicion: "INVALIDO" }]) {
    await rechazarSinCambios(base, api, { accion: "editar-lote", ids, cambios: patch }, 400);
  }
  await rechazarSinCambios(base, api, { accion: "editar-lote", ids, cambios: { condicion: "CPO" } }, 400);
  await rechazarSinCambios(base, api, { accion: "editar-lote", ids, cambios: { bateria: null } }, 400);
  await rechazarSinCambios(base, api, { accion: "editar-lote", ids, cambios: { costo: 1300000 } }, 409);
  await rechazarSinCambios(base, api, { accion: "editar-lote", ids, cambios: { fechaIngreso: "2026-12-02" } }, 409);

  const { editarIphones } = load("lib/bodega-iphone-data.ts");
  await pg.exec(`ALTER TABLE "InventarioSede" ADD CONSTRAINT "rechazo_edicion_masiva_qa" CHECK (color <> 'Gris grafito')`);
  await assert.rejects(editarIphones(ids, cambios, iphoneAdmin), { code: "23514" });
  assert.deepEqual(await capturar(pg), antes);
  await pg.exec('ALTER TABLE "InventarioSede" DROP CONSTRAINT "rechazo_edicion_masiva_qa"');

  const resultado = await post(api, { accion: "editar-lote", ids, cambios });
  assert.equal(resultado.status, 200, resultado.body.error);
  assert.equal(resultado.body.ok, true);
  assert.equal(resultado.body.cantidad, 2);
  const despuesPorId = new Map((await leerEquipos(api)).map((item) => [item.id, item]));
  for (const id of ids) {
    assert.deepEqual(despuesPorId.get(id), { ...antesPorId.get(id), ...cambios });
  }
  assert.deepEqual(despuesPorId.get(otro.id), antesPorId.get(otro.id));
  const prestamoAntes = antes.PrestamoSede.find((item) => item.id === prestamoId);
  const inventarioAntes = antes.InventarioSede.find((item) => item.imei === sede.imei);
  assert.deepEqual((await pg.query('SELECT referencia, color, costo, estado FROM "PrestamoSede" WHERE id = $1', [prestamoId])).rows, [
    { referencia: prestamoAntes.referencia, color: cambios.color, costo: sede.costo, estado: "APROBADO" },
  ]);
  assert.deepEqual((await pg.query(`SELECT referencia, color, costo, "capacidadIphone", "condicionIphone", "bateriaIphone",
      "estadoActual", "estadoFinanciero", "deboA" FROM "InventarioSede" WHERE imei = $1`, [sede.imei])).rows, [{
    referencia: inventarioAntes.referencia, color: cambios.color, costo: sede.costo, capacidadIphone: inventarioAntes.capacidadIphone,
    condicionIphone: sede.condicion, bateriaIphone: null, estadoActual: "BODEGA", estadoFinanciero: "DEUDA", deboA: "IPHONE ANGIE",
  }]);
  const ediciones = (await pg.query(`SELECT "equipoId", detalle FROM "BodegaIphoneEvento" WHERE tipo = 'EDICION' ORDER BY "equipoId"`)).rows;
  assert.deepEqual(ediciones.map((evento) => evento.equipoId), [bodega.id, sede.id]);
  for (const evento of ediciones) {
    const original = antesPorId.get(evento.equipoId);
    assert.deepEqual(evento.detalle.color, { antes: original.color, despues: cambios.color });
    assert.deepEqual(evento.detalle.observaciones, { antes: original.observaciones, despues: null });
    for (const campo of ["costo", "fechaIngreso", "bateria", "referencia", "proveedor"]) assert.equal(campo in evento.detalle, false);
  }
  const financieras = ["BodegaIphoneObligacion", "BodegaIphonePago", "MovimientoInventario", "CajaMovimiento", "MovimientoCajaSede", "InventarioPrincipal", "Inventario"];
  assert.deepEqual(await capturar(pg, financieras), Object.fromEntries(financieras.map((tabla) => [tabla, antes[tabla]])));

  const costoNuevo = await post(api, { accion: "editar-lote", ids: [bodega.id], cambios: { costo: 1150000, fechaIngreso: "2026-12-02" } });
  assert.equal(costoNuevo.status, 409);
  const editado = (await leerEquipos(api)).find((item) => item.id === bodega.id);
  assert.equal(editado.costo, 1100000);
  assert.equal(editado.fechaIngreso, "2026-12-01");
  const individual = await post(api, { ...editado, accion: "editar", color: "Verde" });
  assert.equal(individual.status, 200);
  assert.equal((await leerEquipos(api)).find((item) => item.id === bodega.id).color, "Verde");
});

test("las acciones masivas validan identificadores, preservan permisos y retornan o archivan el lote completo", async (t) => {
  const base = await preparar(t);
  const { pg, api, alta, enviar, load } = base;
  const disponible = await alta("001234567899711");
  const norte = await alta("001234567899712", { costo: 1300000 });
  const sur = await alta("001234567899713", { costo: 1400000 });
  const sinSeleccionar = await alta("001234567899714");
  const prestamoNorte = await enviar(norte, 2);
  const prestamoSur = await enviar(sur, 3);
  const ids = [sur.id, norte.id];

  const pedido = await post(load("app/api/prestamos/solicitar-devolucion/route.ts", { ...iphoneOperadorSede, sedeId: 3 }), { id: prestamoSur });
  assert.equal(pedido.status, 200);
  const abono = await post(api, {
    accion: "pagar", clave: "abono-masivo-qa-previo", pagos: [{ id: sur.id, valor: 200000 }],
    fecha: "2026-12-02", referencia: "Abono QA", observaciones: "Abono previo al archivo",
  });
  assert.equal(abono.status, 200);
  const antes = await capturar(pg);
  const otroAntes = (await leerEquipos(api)).find((item) => item.id === sinSeleccionar.id);
  const sinPermiso = load(ruta, iphoneOperadorSede);

  for (const accion of ["editar-lote", "regresar-lote", "eliminar-lote"]) {
    const extra = accion === "editar-lote" ? { cambios: { color: "Azul" } } : {};
    for (const invalidos of [[], [norte.id, norte.id], [norte.id, String(sur.id)], [norte.id, 0], Array.from({ length: 201 }, (_, i) => i + 1)]) {
      assert.equal((await post(api, { accion, ids: invalidos, ...extra })).status, 400);
    }
    assert.equal((await post(sinPermiso, { accion, ids, ...extra })).status, 403);
    assert.equal((await post(api, { accion, ids: [norte.id, 999999], ...extra })).status, 404);
  }
  assert.deepEqual(await capturar(pg), antes);
  await rechazarSinCambios(base, api, { accion: "regresar-lote", ids: [norte.id, disponible.id] }, 409);
  await rechazarSinCambios(base, api, { accion: "eliminar-lote", ids: [disponible.id, sur.id] }, 409);

  const { regresarIphones } = load("lib/bodega-iphone-logistica.ts");
  await pg.exec(`ALTER TABLE "InventarioSede" ADD CONSTRAINT "rechazo_devolucion_masiva_qa"
    CHECK (imei <> '${sur.imei}' OR "estadoActual" <> 'TRASLADO')`);
  await assert.rejects(regresarIphones(ids, iphoneAdmin), { code: "23514" });
  assert.deepEqual(await capturar(pg), antes);
  await pg.exec('ALTER TABLE "InventarioSede" DROP CONSTRAINT "rechazo_devolucion_masiva_qa"');

  const regreso = await post(api, { accion: "regresar-lote", ids });
  assert.equal(regreso.status, 200, regreso.body.error);
  assert.equal(regreso.body.ok, true);
  assert.equal(regreso.body.cantidad, 2);
  assert.deepEqual([...regreso.body.prestamoIds].sort((a, b) => a - b), [prestamoNorte, prestamoSur]);
  const despuesRegreso = new Map((await leerEquipos(api)).map((item) => [item.id, item]));
  for (const item of [norte, sur]) {
    const devuelto = despuesRegreso.get(item.id);
    assert.equal(devuelto.estadoFisico, "DEVUELTO");
    assert.equal(devuelto.porRecuperar, 0);
    assert.equal(devuelto.proveedor, item.proveedor);
    assert.equal(devuelto.saldo, item.id === sur.id ? 600000 : 800000);
  }
  assert.deepEqual(despuesRegreso.get(sinSeleccionar.id), otroAntes);
  assert.deepEqual((await pg.query('SELECT estado FROM "PrestamoSede" ORDER BY id')).rows, Array(2).fill({ estado: "DEVUELTO" }));
  assert.deepEqual((await pg.query('SELECT estado FROM "BodegaIphoneTraslado" ORDER BY id')).rows, Array(2).fill({ estado: "DEVUELTO" }));
  assert.deepEqual((await pg.query('SELECT "estadoActual", "estadoFinanciero", "deboA" FROM "InventarioSede" ORDER BY id')).rows,
    Array(2).fill({ estadoActual: "TRASLADO", estadoFinanciero: "PAGO", deboA: null }));
  const eventosRegreso = (await pg.query(`SELECT "equipoId", detalle FROM "BodegaIphoneEvento" WHERE tipo = 'PRESTAMO_DEVUELTO' ORDER BY "equipoId"`)).rows;
  assert.equal(eventosRegreso.length, 2);
  for (const evento of eventosRegreso) {
    const prestamo = evento.equipoId === norte.id ? prestamoNorte : prestamoSur;
    assert.equal(evento.detalle.prestamoId, prestamo);
    const movimientos = (await pg.query('SELECT imei, "tipoMovimiento" FROM "MovimientoInventario" WHERE id = $1', [evento.detalle.movimientoInventarioId])).rows;
    assert.deepEqual(movimientos, [{ imei: evento.equipoId === norte.id ? norte.imei : sur.imei, tipoMovimiento: "PRESTAMO_DEVUELTO" }]);
  }
  const conservadas = ["InventarioPrincipal", "Inventario", "BodegaIphoneObligacion", "BodegaIphonePago", "CajaMovimiento", "MovimientoCajaSede"];
  assert.deepEqual(await capturar(pg, conservadas), Object.fromEntries(conservadas.map((tabla) => [tabla, antes[tabla]])));
  await rechazarSinCambios(base, api, { accion: "regresar-lote", ids }, 409);

  const antesArchivo = await capturar(pg);
  const archivarIds = [disponible.id, norte.id, sur.id];
  const { archivarIphones } = load("lib/bodega-iphone-archivo.ts");
  await pg.exec(`ALTER TABLE "BodegaIphoneEquipo" ADD CONSTRAINT "rechazo_archivo_masivo_qa" CHECK (imei <> '${sur.imei}' OR archivado = false)`);
  await assert.rejects(archivarIphones(archivarIds, iphoneAdmin), { code: "23514" });
  assert.deepEqual(await capturar(pg), antesArchivo);
  await pg.exec('ALTER TABLE "BodegaIphoneEquipo" DROP CONSTRAINT "rechazo_archivo_masivo_qa"');

  const archivo = await post(api, { accion: "eliminar-lote", ids: archivarIds });
  assert.equal(archivo.status, 200, archivo.body.error);
  assert.equal(archivo.body.ok, true);
  assert.equal(archivo.body.cantidad, 3);
  assert.deepEqual((await leerEquipos(api, false)).map((item) => item.id), [sinSeleccionar.id]);
  const despuesArchivo = new Map((await leerEquipos(api)).map((item) => [item.id, item]));
  for (const id of archivarIds) {
    const item = despuesArchivo.get(id);
    assert.equal(item.archivado, true);
    assert.equal(item.puedeEditar, false);
    assert.equal(item.saldo, despuesRegreso.get(id).saldo);
  }
  assert.deepEqual(despuesArchivo.get(sinSeleccionar.id), otroAntes);
  const preservadasArchivo = [...conservadas, "InventarioSede", "PrestamoSede", "BodegaIphoneTraslado", "MovimientoInventario"];
  assert.deepEqual(await capturar(pg, preservadasArchivo), Object.fromEntries(preservadasArchivo.map((tabla) => [tabla, antesArchivo[tabla]])));
  const historial = await consultar(pg, "BodegaIphoneEvento");
  assert.deepEqual(historial.slice(0, antesArchivo.BodegaIphoneEvento.length), antesArchivo.BodegaIphoneEvento);
  assert.deepEqual(historial.slice(antesArchivo.BodegaIphoneEvento.length).map((evento) => evento.tipo), ["ARCHIVADO", "ARCHIVADO", "ARCHIVADO"]);
  const archivoConfirmado = await capturar(pg);
  const reintento = await post(api, { accion: "eliminar-lote", ids: [...archivarIds].reverse() });
  assert.equal(reintento.status, 200);
  assert.equal(reintento.body.ok, true);
  assert.deepEqual(await capturar(pg), archivoConfirmado);
  await rechazarSinCambios(base, api, { accion: "editar-lote", ids: [sinSeleccionar.id, norte.id], cambios: { color: "Azul" } }, 409);

  const pagoArchivado = await post(api, {
    accion: "pagar", clave: "abono-archivo-masivo-qa", pagos: [{ id: sur.id, valor: 600000 }],
    fecha: "2026-12-03", referencia: "Pago QA archivado", observaciones: "Liquida saldo en archivo",
  });
  assert.equal(pagoArchivado.status, 200);
  const liquidado = (await leerEquipos(api)).find((item) => item.id === sur.id);
  assert.equal(liquidado.archivado, true);
  assert.equal(liquidado.saldo, 0);
  assert.equal(liquidado.estadoFinanciero, "CANCELADO");
  assert.equal((await post(api, { accion: "restaurar", id: sur.id })).status, 200);
  const envio = await enviar(sur, 3);
  assert.equal((await post(api, { accion: "regresar", id: sur.id })).body.prestamoId, envio);
  assert.equal((await post(api, { accion: "eliminar", id: sur.id })).status, 200);
  assert.deepEqual((await leerEquipos(api, false)).map((item) => item.id), [sinSeleccionar.id]);
  assert.deepEqual(await consultar(pg, "InventarioPrincipal"), antes.InventarioPrincipal);
  assert.deepEqual(await consultar(pg, "Inventario"), antes.Inventario);
});
