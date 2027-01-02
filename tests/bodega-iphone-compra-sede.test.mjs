import assert from "node:assert/strict";
import test from "node:test";
import { crearBaseIphone, iphoneOperadorSede } from "./helpers/bodega-iphone-db.mjs";

const ruta = "app/api/bodega-iphone/route.ts";
const url = "http://qa.local/api/bodega-iphone";
const ficha = {
  compra: { fechaAdquisicion: "2026-10-31", tratamiento: "EXCLUIDA", ivaProveedor: "0", ivaDescontable: "0", soporte: "CC-1022" },
  referencia: "iPhone 14 QA", capacidad: "128 GB", condicion: "USADO", bateria: 85,
  color: "Negro", costo: 1200000, fechaIngreso: "2026-12-01", observaciones: "Equipo de prueba",
};

async function post(handler, payload) {
  const response = await handler.POST(new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }));
  return { status: response.status, body: await response.json() };
}

async function items(api, todos = false) {
  const response = await api.GET(new Request(url + (todos ? "?archivados=1" : "")));
  assert.equal(response.status, 200);
  return (await response.json()).items;
}

async function crearProveedor(api) {
  const r = await post(api, { accion: "agregar-proveedor", nombre: "Mayorista de prueba" });
  assert.equal(r.status, 200);
  return r.body.proveedor;
}

function deudaCompra() {
  return { valor: 900000, fecha: "2026-12-01", vencimiento: "2026-12-15" };
}

test("el proveedor de compra permanece visible y los pagos a proveedor y entre sedes se liquidan por separado", async (t) => {
  const db = await crearBaseIphone(t);
  const api = db.load(ruta);
  const proveedor = await crearProveedor(api);
  const imei = "001234567890141";
  const ingreso = await post(api, {
    ...ficha, accion: "ingresar", clave: "compra-sede-prueba", imeis: [imei],
    compra: { ...ficha.compra, tratamiento: "GRAVADA", ivaProveedor: 191596.64, ivaDescontable: 100000 },
    proveedorCompraId: proveedor.id, estadoFinanciero: "PENDIENTE", deuda: deudaCompra(),
  });
  assert.equal(ingreso.status, 200);
  const [comprado] = await items(api);
  const { id } = comprado;
  assert.equal(comprado.proveedor, proveedor.nombre);
  assert.equal(comprado.proveedorId, proveedor.id);
  assert.equal(comprado.fechaDeuda, "2026-12-01");
  assert.equal(comprado.vencimiento, "2026-12-15");
  assert.equal(comprado.saldo, 900000);
  assert.equal(comprado.porRecuperar, 0);

  const inventarioPrivado = db.load(ruta, iphoneOperadorSede);
  for (const consulta of ["", "?proveedores=1", `?historial=${id}`]) {
    const respuesta = await inventarioPrivado.GET(new Request(url + consulta));
    assert.equal(respuesta.status, 403);
    assert.doesNotMatch(await respuesta.text(), /Mayorista de prueba/);
  }

  const envio = await post(api, { accion: "enviar", ids: [id], sedeId: 2 });
  assert.equal(envio.status, 200);
  const [prestamoId] = envio.body.prestamoIds;
  const [enSede] = await items(api);
  assert.equal(enSede.prestamoId, prestamoId);
  assert.equal(enSede.estadoFisico, "EN_SEDE");
  assert.equal(enSede.saldo, 900000);
  assert.equal(enSede.proveedor, proveedor.nombre);
  assert.equal(enSede.porRecuperar, 1200000);
  assert.equal(enSede.compra.costoContable, 1100000);
  const asignados = await db.pg.query(`SELECT COUNT(*)::int AS cantidad
      FROM "InventarioSede" i JOIN "IvaCompra" c ON i."ivaCompraId" = c.id
      WHERE i.imei = $1 AND c."costoContable" = 1100000 AND c."ivaDescontable" = 100000`, [imei]);
  assert.equal(asignados.rows[0].cantidad, 1);
  assert.equal((await db.pg.query('SELECT COUNT(*)::int AS cantidad FROM "IvaCompra"')).rows[0].cantidad, 1);
  assert.equal(enSede.puedeRegresar, true);
  const [movimiento] = (await db.pg.query(`
    SELECT id, imei, costo FROM "MovimientoInventario" WHERE "tipoMovimiento" = 'SALIDA_BODEGA_IPHONE'
  `)).rows;
  assert.equal(movimiento.imei, imei);
  assert.equal(movimiento.costo, 1200000);
  const [evento] = (await db.pg.query('SELECT detalle FROM "BodegaIphoneEvento" WHERE tipo = \'ENVIO\'')).rows;
  assert.equal(evento.detalle.prestamoId, prestamoId);
  assert.equal(evento.detalle.movimientoInventarioId, movimiento.id);

  const sedeRecibe = db.load("app/api/prestamos/aprobar/route.ts", iphoneOperadorSede);
  assert.equal((await post(sedeRecibe, { id: prestamoId })).status, 409);
  const [filaSede] = (await db.pg.query(`
    SELECT i.id, i.imei, i."deboA", i."estadoFinanciero", t."prestamoId"
    FROM "InventarioSede" i JOIN "BodegaIphoneTraslado" t ON t."inventarioSedeId" = i.id
    WHERE t."equipoId" = $1
  `, [id])).rows;
  assert.deepEqual(filaSede, { id: filaSede.id, imei, deboA: "IPHONE ANGIE", estadoFinanciero: "DEUDA", prestamoId });
  const inventarioSede = await db.load("app/api/inventario/listado/route.ts", iphoneOperadorSede).GET();
  assert.equal(inventarioSede.status, 200);
  const equiposSede = await inventarioSede.json();
  assert.equal(equiposSede.length, 1);
  const [equipoSede] = equiposSede;
  assert.equal(equipoSede.imei, imei);
  assert.equal(equipoSede.distribuidor, "IPHONE ANGIE");
  assert.equal(equipoSede.deboA, "IPHONE ANGIE");
  assert.doesNotMatch(JSON.stringify(equiposSede), /Mayorista de prueba/);

  const prestamosSede = await db.load("app/api/prestamos/route.ts", iphoneOperadorSede).GET(new Request("http://qa.local/api/prestamos"));
  assert.equal(prestamosSede.status, 200);
  const listaSede = await prestamosSede.json();
  assert.equal(listaSede.length, 1);
  assert.equal(listaSede[0].id, prestamoId);
  assert.equal(listaSede[0].deboAActual, "IPHONE ANGIE");
  assert.doesNotMatch(JSON.stringify(listaSede), /Mayorista de prueba/);

  const recepciones = (await db.pg.query(`
    SELECT e.detalle->>'prestamoId' AS "prestamoId", e.detalle->>'inventarioSedeId' AS "inventarioSedeId",
      (e.detalle->>'ingresoDirecto')::boolean AS "ingresoDirecto", m.imei, m."sedeId", m."deboA"
    FROM "BodegaIphoneEvento" e
    JOIN "MovimientoInventario" m ON m.id = (e.detalle->>'movimientoInventarioId')::integer
    WHERE e."equipoId" = $1 AND e.tipo = 'PRESTAMO_RECIBIDO' AND m."tipoMovimiento" = 'PRESTAMO_RECIBIDO'
  `, [id])).rows;
  assert.deepEqual(recepciones, [{
    prestamoId: String(prestamoId), inventarioSedeId: String(filaSede.id), ingresoDirecto: true, imei,
    sedeId: iphoneOperadorSede.sedeId, deboA: "IPHONE ANGIE",
  }]);

  const abono = {
    accion: "pagar", clave: "abono-mayorista-qa", pagos: [{ id, valor: 250000 }],
    fecha: "2026-12-03", referencia: "ABONO QA", observaciones: "Pago del proveedor de compra",
  };
  assert.equal((await post(api, abono)).status, 200);
  const [abonado] = await items(api);
  assert.equal(abonado.saldo, 650000);
  assert.equal(abonado.porRecuperar, 1200000);
  assert.deepEqual((await db.pg.query('SELECT tipo, concepto, valor, "sedeId" FROM "CajaMovimiento"')).rows, [
    { tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 250000, sedeId: 1 },
  ]);

  await db.pg.query('UPDATE "InventarioSede" SET "deboA" = $1 WHERE id = $2', ["Proveedor IPHONE ANGIE", filaSede.id]);
  const [alias] = await items(api);
  assert.equal(alias.porRecuperar, 1200000);
  await db.pg.query('UPDATE "InventarioSede" SET "deboA" = $1 WHERE id = $2', ["IPHONE ANGIE", filaSede.id]);

  const sedeSolicita = db.load("app/api/prestamos/solicitar-pago/route.ts", iphoneOperadorSede);
  const solicitado = await post(sedeSolicita, { id: prestamoId });
  assert.equal(solicitado.status, 200);
  assert.equal(solicitado.body.valorSolicitado, 1200000);
  const sedePaga = db.load("app/api/prestamos/aprobar-pago/route.ts");
  assert.equal((await post(sedePaga, { id: prestamoId })).status, 200);
  const [sedeAlDia] = await items(api);
  assert.equal(sedeAlDia.proveedor, proveedor.nombre);
  assert.equal(sedeAlDia.saldo, 650000);
  assert.equal(sedeAlDia.porRecuperar, 0);
  assert.equal(sedeAlDia.puedeRegresar, false);
  assert.equal(sedeAlDia.puedeEditar, true);
  assert.equal((await post(api, { accion: "regresar", id })).status, 409);
  assert.deepEqual((await db.pg.query('SELECT tipo, concepto, valor, "sedeId" FROM "CajaMovimiento" ORDER BY id')).rows, [
    { tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 250000, sedeId: 1 },
    { tipo: "INGRESO", concepto: "INGRESO BODEGA IPHONE", valor: 1200000, sedeId: 1 },
    { tipo: "EGRESO", concepto: "PAGO PRESTAMO ENTRE SEDES", valor: 1200000, sedeId: 2 },
  ]);

  const prestamoPagadoAntes = (await db.pg.query('SELECT * FROM "PrestamoSede" WHERE id = $1', [prestamoId])).rows;
  const cajaAntes = (await db.pg.query('SELECT * FROM "CajaMovimiento" ORDER BY id')).rows;
  const movimientosPagadosAntes = (await db.pg.query('SELECT * FROM "MovimientoInventario" ORDER BY id')).rows;
  assert.equal((await post(api, { ...ficha, accion: "editar", id, color: "Blanco" })).status, 200);
  const [editadoPagado] = await items(api);
  assert.equal(editadoPagado.color, "Blanco");
  assert.equal(editadoPagado.saldo, 650000);
  assert.equal(editadoPagado.porRecuperar, 0);
  assert.deepEqual((await db.pg.query('SELECT color, "estadoFinanciero", "deboA" FROM "InventarioSede" WHERE id = $1', [filaSede.id])).rows,
    [{ color: "Blanco", estadoFinanciero: "PAGO", deboA: null }]);
  assert.deepEqual((await db.pg.query('SELECT * FROM "PrestamoSede" WHERE id = $1', [prestamoId])).rows, prestamoPagadoAntes);
  assert.deepEqual((await db.pg.query('SELECT * FROM "CajaMovimiento" ORDER BY id')).rows, cajaAntes);
  assert.deepEqual((await db.pg.query('SELECT * FROM "MovimientoInventario" ORDER BY id')).rows, movimientosPagadosAntes);

  assert.equal((await post(api, { ...abono, clave: "liquida-mayorista-qa", pagos: [{ id, valor: 650000 }] })).status, 200);
  const [liquidado] = await items(api);
  assert.equal(liquidado.estadoFinanciero, "CANCELADO");
  assert.equal(liquidado.proveedor, proveedor.nombre);
  assert.equal(liquidado.prestamoId, prestamoId);
  const historial = (await db.pg.query(`
    SELECT tipo, detalle FROM "BodegaIphoneEvento" WHERE "equipoId" = $1
      AND tipo IN ('PAGO_PROVEEDOR', 'PAGO_SEDE') ORDER BY id
  `, [id])).rows;
  assert.deepEqual(historial.map((evento) => evento.tipo), ["PAGO_PROVEEDOR", "PAGO_SEDE", "PAGO_PROVEEDOR"]);
  assert.equal(historial[0].detalle.proveedor, proveedor.nombre);
  assert.equal(historial[1].detalle.prestamoId, prestamoId);
  assert.equal(historial[2].detalle.proveedor, proveedor.nombre);
  const asientos = (await db.pg.query('SELECT id, tipo, concepto, valor, "sedeId" FROM "CajaMovimiento" ORDER BY id')).rows;
  assert.equal(asientos.length, 4);
  assert.deepEqual(asientos[3], { id: asientos[3].id, tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 650000, sedeId: 1 });
  assert.equal(historial[0].detalle.movimientoCajaId, asientos[0].id);
  assert.equal(historial[2].detalle.movimientoCajaId, asientos[3].id);
});

test("regresar, editar y eliminar respetan el estado físico, las obligaciones y el IMEI", async (t) => {
  const db = await crearBaseIphone(t);
  const api = db.load(ruta);
  const proveedor = await crearProveedor(api);
  const consultarBodegaPrincipal = async () => (await db.pg.query('SELECT * FROM "InventarioPrincipal" ORDER BY id')).rows;
  await db.pg.query('INSERT INTO "InventarioPrincipal" (imei) VALUES ($1)', ["001234567890144"]);
  const bodegaPrincipalAntes = await consultarBodegaPrincipal();
  const alta = {
    ...ficha, accion: "ingresar", clave: "compra-operaciones-qa", imeis: ["001234567890142"],
    estadoFinanciero: "CANCELADO",
  };
  assert.equal((await post(api, alta)).status, 400);
  assert.equal((await post(api, { ...alta, proveedorCompraId: proveedor.id })).status, 200);
  const [pagadoEnCompra] = await items(api);
  assert.equal(pagadoEnCompra.proveedor, proveedor.nombre);
  assert.equal(pagadoEnCompra.fechaDeuda, null);
  assert.equal(pagadoEnCompra.vencimiento, null);
  assert.equal(pagadoEnCompra.puedeEliminar, true);
  assert.equal(pagadoEnCompra.puedeEditar, true);
  const { id } = pagadoEnCompra;
  const cajaCompraPagada = (await db.pg.query('SELECT * FROM "CajaMovimiento" ORDER BY id')).rows;
  assert.equal(cajaCompraPagada.length, 1);
  assert.equal(cajaCompraPagada[0].concepto, "EGRESO BODEGA IPHONE");
  assert.equal(cajaCompraPagada[0].valor, ficha.costo);

  assert.equal((await post(api, { accion: "eliminar", id })).status, 200);
  assert.deepEqual(await items(api), []);
  const [archivado] = await items(api, true);
  assert.equal(archivado.archivado, true);
  assert.equal(archivado.proveedor, proveedor.nombre);
  assert.equal(archivado.puedeEditar, false);
  assert.equal((await post(api, { ...alta, clave: "otro-intento-imei-qa", proveedorCompraId: proveedor.id })).status, 409);
  assert.equal((await post(api, { accion: "enviar", ids: [id], sedeId: 2 })).status, 409);
  assert.equal((await post(api, { ...ficha, accion: "editar", id, color: "Blanco" })).status, 409);
  assert.equal((await post(api, { accion: "restaurar", id })).status, 200);
  assert.equal((await items(api))[0].archivado, false);
  assert.equal((await post(api, { ...ficha, accion: "editar", id, color: "Blanco" })).status, 200);
  assert.equal((await items(api))[0].color, "Blanco");
  assert.equal((await post(api, { ...ficha, accion: "editar", id, costo: 1300000 })).status, 409);
  assert.equal((await items(api))[0].costo, ficha.costo);
  assert.deepEqual((await db.pg.query('SELECT * FROM "CajaMovimiento" ORDER BY id')).rows, cajaCompraPagada);

  const imeiDevuelto = "001234567890143";
  assert.equal((await post(api, {
    ...ficha, accion: "ingresar", clave: "compra-devolucion-qa", imeis: [imeiDevuelto],
    proveedorCompraId: proveedor.id, estadoFinanciero: "PENDIENTE", deuda: deudaCompra(),
  })).status, 200);
  const [financiado] = await items(api);
  assert.equal(financiado.puedeEditar, true);
  assert.equal(financiado.puedeEliminar, true);
  const obligacionAntes = (await db.pg.query('SELECT * FROM "BodegaIphoneObligacion" WHERE "equipoId" = $1', [financiado.id])).rows;
  assert.equal((await post(api, { accion: "eliminar", id: financiado.id })).status, 200);
  const financiadoArchivado = (await items(api, true)).find((item) => item.id === financiado.id);
  assert.equal(financiadoArchivado.archivado, true);
  assert.equal(financiadoArchivado.puedeEditar, false);
  assert.equal(financiadoArchivado.saldo, 900000);
  assert.equal(financiadoArchivado.proveedor, proveedor.nombre);
  assert.equal((await post(api, { accion: "restaurar", id: financiado.id })).status, 200);

  const envio = await post(api, { accion: "enviar", ids: [financiado.id], sedeId: 2 });
  assert.equal(envio.status, 200);
  const [prestamoId] = envio.body.prestamoIds;
  const [enSede] = await items(api);
  assert.equal(enSede.estadoFisico, "EN_SEDE");
  assert.equal(enSede.puedeRegresar, true);
  assert.equal(enSede.puedeEditar, true);
  assert.equal(enSede.puedeEliminar, false);
  assert.equal((await post(api, { accion: "eliminar", id: financiado.id })).status, 409);

  const movimientosEnvio = (await db.pg.query('SELECT * FROM "MovimientoInventario" ORDER BY id')).rows;
  const editarSede = {
    ...ficha, accion: "editar", id: financiado.id, referencia: "iPhone 14 actualizado", color: "Azul", capacidad: "256 GB",
    condicion: "CPO", bateria: 92, observaciones: "Ficha corregida en sede",
  };
  const otroProveedor = await post(api, { accion: "agregar-proveedor", nombre: "Otro proveedor QA" });
  assert.equal(otroProveedor.status, 200);
  for (const cambio of [{ costo: 100 }, { fechaIngreso: "2026-12-02" }, { proveedorCompraId: otroProveedor.body.proveedor.id }]) {
    assert.equal((await post(api, { ...editarSede, ...cambio })).status, 409);
  }

  const tablasEdicion = ["BodegaIphoneEquipo", "PrestamoSede", "InventarioSede", "BodegaIphoneEvento"];
  const estadoEdicion = () => Promise.all(tablasEdicion.map(async (tabla) => (await db.pg.query(`SELECT * FROM "${tabla}" ORDER BY id`)).rows));
  const antesDeEditar = await estadoEdicion();
  await db.pg.exec(`ALTER TABLE "InventarioSede" ADD CONSTRAINT "rechazo_edicion_qa" CHECK (color <> 'Azul')`);
  const { editarIphone } = db.load("lib/bodega-iphone-data.ts");
  const { leerFichaIphone } = db.load("lib/bodega-iphone-domain.ts");
  await assert.rejects(editarIphone(financiado.id, leerFichaIphone(editarSede), { id: 1, nombre: "QA" }), { code: "23514" });
  assert.deepEqual(await estadoEdicion(), antesDeEditar);
  await db.pg.exec('ALTER TABLE "InventarioSede" DROP CONSTRAINT "rechazo_edicion_qa"');

  assert.equal((await post(api, editarSede)).status, 200);
  const [editadoEnSede] = await items(api);
  assert.equal(editadoEnSede.referencia, editarSede.referencia);
  assert.equal(editadoEnSede.color, editarSede.color);
  assert.equal(editadoEnSede.capacidad, editarSede.capacidad);
  assert.equal(editadoEnSede.condicion, editarSede.condicion);
  assert.equal(editadoEnSede.bateria, editarSede.bateria);
  assert.equal(editadoEnSede.observaciones, editarSede.observaciones);
  assert.equal(editadoEnSede.costo, ficha.costo);
  assert.equal(editadoEnSede.fechaIngreso, ficha.fechaIngreso);
  assert.equal(editadoEnSede.proveedor, proveedor.nombre);
  assert.equal(editadoEnSede.saldo, 900000);
  assert.equal(editadoEnSede.porRecuperar, 1200000);
  assert.deepEqual((await db.pg.query('SELECT referencia, color, costo, estado FROM "PrestamoSede" WHERE id = $1', [prestamoId])).rows,
    [{ referencia: editarSede.referencia, color: editarSede.color, costo: ficha.costo, estado: "APROBADO" }]);
  assert.deepEqual((await db.pg.query(`
    SELECT referencia, color, "capacidadIphone", "condicionIphone", "bateriaIphone", costo,
      "estadoActual", "estadoFinanciero", "deboA"
    FROM "InventarioSede" WHERE imei = $1`, [imeiDevuelto])).rows, [{
    referencia: editarSede.referencia, color: editarSede.color, capacidadIphone: editarSede.capacidad,
    condicionIphone: editarSede.condicion, bateriaIphone: editarSede.bateria, costo: ficha.costo,
    estadoActual: "BODEGA", estadoFinanciero: "DEUDA", deboA: "IPHONE ANGIE",
  }]);
  const [eventoEdicion] = (await db.pg.query(
    'SELECT detalle FROM "BodegaIphoneEvento" WHERE "equipoId" = $1 AND tipo = \'EDICION\'', [financiado.id],
  )).rows;
  assert.deepEqual(eventoEdicion.detalle.referencia, { antes: ficha.referencia, despues: editarSede.referencia });
  assert.deepEqual((await db.pg.query('SELECT * FROM "BodegaIphoneObligacion" WHERE "equipoId" = $1', [financiado.id])).rows, obligacionAntes);
  assert.deepEqual((await db.pg.query('SELECT * FROM "MovimientoInventario" ORDER BY id')).rows, movimientosEnvio);

  const regreso = await post(api, { accion: "regresar", id: financiado.id });
  assert.equal(regreso.status, 200);
  assert.equal(regreso.body.prestamoId, prestamoId);
  const [devuelto] = await items(api);
  assert.equal(devuelto.estadoFisico, "DEVUELTO");
  assert.equal(devuelto.porRecuperar, 0);
  assert.equal(devuelto.proveedor, proveedor.nombre);
  assert.equal(devuelto.saldo, 900000);
  assert.equal(devuelto.puedeEliminar, true);
  assert.equal(devuelto.puedeEditar, true);
  assert.equal((await post(api, { ...editarSede, color: "Blanco" })).status, 200);
  assert.equal((await items(api))[0].color, "Blanco");
  assert.deepEqual((await db.pg.query('SELECT "estadoActual", "deboA" FROM "InventarioSede"')).rows,
    [{ estadoActual: "TRASLADO", deboA: null }]);
  assert.deepEqual((await db.pg.query('SELECT * FROM "CajaMovimiento" ORDER BY id')).rows, cajaCompraPagada);

  async function consultarHistorial() {
    const respuesta = await api.GET(new Request(url + "?historial=" + financiado.id));
    assert.equal(respuesta.status, 200);
    return (await respuesta.json()).eventos;
  }
  async function consultarTrazabilidad() {
    const { rows: [trazabilidad] } = await db.pg.query(
      'SELECT (SELECT to_jsonb(t) FROM "BodegaIphoneTraslado" t WHERE t."prestamoId" = $1) AS traslado, '
      + '(SELECT to_jsonb(p) FROM "PrestamoSede" p WHERE p.id = $1) AS prestamo, '
      + '(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM "MovimientoInventario" m WHERE m.imei = $2) AS movimientos',
      [prestamoId, imeiDevuelto],
    );
    return trazabilidad;
  }
  const historialAntes = await consultarHistorial();
  const trazabilidadAntes = await consultarTrazabilidad();
  for (const tipo of ["ENVIO", "PRESTAMO_RECIBIDO", "PRESTAMO_DEVUELTO"]) {
    const evento = historialAntes.find((item) => item.tipo === tipo);
    const movimiento = trazabilidadAntes.movimientos.find((item) => item.id === evento?.detalle.movimientoInventarioId);
    assert.equal(evento?.detalle.prestamoId, prestamoId);
    assert.equal(movimiento?.imei, imeiDevuelto);
  }
  assert.equal(trazabilidadAntes.traslado.estado, "DEVUELTO");
  assert.equal(trazabilidadAntes.prestamo.estado, "DEVUELTO");

  assert.equal((await post(api, { accion: "eliminar", id: financiado.id })).status, 200);
  assert.deepEqual((await items(api)).map((item) => item.id), [id]);
  const devueltoArchivado = (await items(api, true)).find((item) => item.id === financiado.id);
  assert.equal(devueltoArchivado.archivado, true);
  assert.equal(devueltoArchivado.estadoFisico, "DEVUELTO");
  assert.equal(devueltoArchivado.proveedor, proveedor.nombre);
  assert.equal(devueltoArchivado.saldo, 900000);
  assert.equal(devueltoArchivado.puedeEditar, false);
  const [eventoArchivo, ...historialTrasArchivo] = await consultarHistorial();
  assert.equal(eventoArchivo.tipo, "ARCHIVADO");
  assert.deepEqual(historialTrasArchivo, historialAntes);
  assert.deepEqual(await consultarTrazabilidad(), trazabilidadAntes);

  assert.equal((await post(api, {
    accion: "pagar", clave: "liquida-devuelto-qa", pagos: [{ id: financiado.id, valor: 900000 }],
    fecha: "2026-12-03", referencia: "LIQUIDA DEVUELTO QA", observaciones: "Pago del proveedor de compra",
  })).status, 200);
  const alDia = (await items(api, true)).find((item) => item.id === financiado.id);
  assert.equal(alDia.archivado, true);
  assert.equal(alDia.estadoFinanciero, "CANCELADO");
  assert.equal(alDia.saldo, 0);
  assert.equal(alDia.pagado, 900000);
  assert.deepEqual((await db.pg.query('SELECT * FROM "BodegaIphoneObligacion" WHERE "equipoId" = $1', [financiado.id])).rows, obligacionAntes);
  const [eventoPago, ...historialTrasPago] = await consultarHistorial();
  assert.equal(eventoPago.tipo, "PAGO_PROVEEDOR");
  assert.deepEqual(historialTrasPago, [eventoArchivo, ...historialAntes]);

  assert.equal((await post(api, { accion: "restaurar", id: financiado.id })).status, 200);
  const [restauradoDevuelto] = await items(api);
  assert.equal(restauradoDevuelto.id, financiado.id);
  assert.equal(restauradoDevuelto.archivado, false);
  assert.equal(restauradoDevuelto.estadoFisico, "DEVUELTO");
  assert.equal(restauradoDevuelto.puedeEditar, true);
  const [eventoRestauracion, ...historialTrasRestaurar] = await consultarHistorial();
  assert.equal(eventoRestauracion.tipo, "RESTAURADO");
  assert.deepEqual(historialTrasRestaurar, [eventoPago, eventoArchivo, ...historialAntes]);
  assert.deepEqual(await consultarTrazabilidad(), trazabilidadAntes);
  assert.deepEqual(await consultarBodegaPrincipal(), bodegaPrincipalAntes);
});
