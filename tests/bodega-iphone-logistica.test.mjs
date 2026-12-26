import assert from "node:assert/strict";
import test from "node:test";
import { crearBaseIphone, iphoneAdmin, iphoneOperadorSede } from "./helpers/bodega-iphone-db.mjs";

const prestamoUrl = "http://localhost/api/prestamos";
const otraSede = { ...iphoneOperadorSede, sedeId: 3 };
const rolBodega = { ...iphoneAdmin, rolNombre: "BODEGA", perfilTipo: "BODEGA" };

const consultar = async (pg, sql, params = []) => (await pg.query(sql, params)).rows;

async function registrarEquipos(pg) {
  await pg.exec(`
    INSERT INTO "BodegaIphoneEquipo" (imei, referencia, capacidad, condicion, bateria, color, costo, "fechaIngreso", "creadoPorId", "creadoPor")
    VALUES ('012345678900001', 'iPhone 15', '128 GB', 'NUEVO', NULL, 'Verde', 1800000, '2026-12-01', 1, 'QA'),
           ('012345678900002', 'iPhone 14', '256 GB', 'USADO', 85, 'Azul', 1200000, '2026-12-01', 1, 'QA');
    INSERT INTO "BodegaIphoneObligacion" ("equipoId", valor, fecha, vencimiento) VALUES (2, 950000, '2026-12-01', '2026-12-25');
  `);
}

async function accion(base, nombre, usuario, datos) {
  const handler = base.load(`app/api/prestamos/${nombre}/route.ts`, usuario);
  return handler.POST(new Request(`${prestamoUrl}/${nombre}`, { method: "POST", body: JSON.stringify(datos) }));
}

test("el envío masivo ingresa directamente a la sede y conserva la obligación al proveedor", async t => {
  const base = await crearBaseIphone(t);
  const { pg, load } = base;
  await registrarEquipos(pg);
  await pg.query('INSERT INTO "InventarioPrincipal" (imei) VALUES ($1)', ["012345678900003"]);
  const principalAntes = await consultar(pg, 'SELECT * FROM "InventarioPrincipal" ORDER BY id');
  const { enviarIphones, listarSedesIphone } = load("lib/bodega-iphone-logistica.ts");
  assert.deepEqual((await listarSedesIphone()).map(sede => sede.id), [2, 3]);
  await assert.rejects(enviarIphones([1, 20], 2, iphoneAdmin), { status: 404 });
  await assert.rejects(enviarIphones([1, 2], 4, iphoneAdmin), { status: 409 });
  assert.equal((await consultar(pg, 'SELECT id FROM "PrestamoSede"')).length, 0);

  const enviado = await enviarIphones([2, 1], 2, iphoneAdmin);
  const [pagado, deuda] = enviado.prestamoIds;
  assert.equal(enviado.cantidad, 2);
  assert.deepEqual(await consultar(pg, 'SELECT id, estado FROM "PrestamoSede" ORDER BY id'), [
    { id: pagado, estado: "APROBADO" }, { id: deuda, estado: "APROBADO" },
  ]);
  assert.deepEqual(await consultar(pg, 'SELECT "prestamoId", estado FROM "BodegaIphoneTraslado" ORDER BY id'), [
    { prestamoId: pagado, estado: "RECIBIDO" }, { prestamoId: deuda, estado: "RECIBIDO" },
  ]);
  await assert.rejects(enviarIphones([1, 2], 2, iphoneAdmin), { status: 409 });
  const { GET: alertas } = load("app/api/prestamos/pendientes-destino/route.ts", iphoneOperadorSede);
  const aviso = await (await alertas()).json();
  assert.equal(aviso.total, 0);
  assert.deepEqual(aviso.items, []);
  assert.equal((await accion(base, "aprobar", rolBodega, { id: pagado })).status, 403);
  assert.equal((await accion(base, "aprobar", otraSede, { id: pagado })).status, 403);
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: pagado })).status, 409);
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: deuda })).status, 409);
  assert.deepEqual(await consultar(pg, `SELECT imei, "capacidadIphone", "condicionIphone", "bateriaIphone", "deboA", "estadoFinanciero"
    FROM "InventarioSede" ORDER BY imei`), [
    { imei: "012345678900001", capacidadIphone: "128 GB", condicionIphone: "NUEVO", bateriaIphone: null, deboA: "IPHONE ANGIE", estadoFinanciero: "DEUDA" },
    { imei: "012345678900002", capacidadIphone: "256 GB", condicionIphone: "USADO", bateriaIphone: 85, deboA: "IPHONE ANGIE", estadoFinanciero: "DEUDA" },
  ]);
  const lista = await (await load("app/api/prestamos/route.ts", iphoneOperadorSede).GET(new Request(prestamoUrl))).json();
  assert.equal(lista.length, 2);
  assert.ok(lista.every(item => item.estado === "APROBADO" && item.requiereAprobacionEntreSedes && !item.prestamoDesdePrincipal && item.sedeOrigenNombre === "BODEGA IPHONE"));
  const listaBodega = await (await load("app/api/prestamos/route.ts", rolBodega).GET(new Request(prestamoUrl))).json();
  assert.deepEqual(listaBodega, []);
  const saldos = await consultar(pg, 'SELECT valor::int FROM "BodegaIphoneObligacion"');
  assert.deepEqual(saldos, [{ valor: 950000 }]);
  assert.equal((await consultar(pg, 'SELECT id FROM "BodegaIphonePago"')).length, 0);
  assert.deepEqual(await consultar(pg, 'SELECT id FROM "CajaMovimiento"'), []);
  assert.deepEqual(await consultar(pg, 'SELECT * FROM "InventarioPrincipal" ORDER BY id'), principalAntes);
  const recepciones = await consultar(pg, 'SELECT "usuarioId", usuario FROM "BodegaIphoneEvento" WHERE tipo = \'PRESTAMO_RECIBIDO\'');
  assert.deepEqual(recepciones, Array.from({ length: 2 }, () => ({ usuarioId: iphoneAdmin.id, usuario: iphoneAdmin.nombre })));

  await pg.exec(`
    INSERT INTO "Usuario" VALUES (22, 'Vendedora QA', 'vendedora-qa');
    INSERT INTO "Venta" ("idVenta", serial, "usuarioId", "sedeId", "inventarioSedeId")
    SELECT 'VTA-QA', imei, 22, "sedeId", id FROM "InventarioSede" WHERE imei = '012345678900002';
    UPDATE "InventarioSede" SET "estadoActual" = 'VENDIDO', origen = 'VENTA' WHERE imei = '012345678900002';
  `);
  const { listarIphones, editarIphone } = load("lib/bodega-iphone-data.ts");
  const vendido = (await listarIphones()).find(item => item.imei === "012345678900002");
  assert.equal(vendido.estadoFisico, "VENDIDO");
  assert.equal(vendido.estadoFinanciero, "PENDIENTE");
  assert.equal(vendido.saldo, 950000);
  assert.equal(vendido.porRecuperar, 1200000);
  assert.equal(vendido.puedeEditar, false);
  assert.equal(vendido.puedeEliminar, false);
  await assert.rejects(editarIphone(vendido.id, { ...vendido, color: "Blanco" }, iphoneAdmin), { status: 409 });
  assert.equal((await listarIphones()).find(item => item.id === vendido.id).color, vendido.color);
  const [venta] = await consultar(pg, `SELECT usuario, detalle FROM "BodegaIphoneEvento" WHERE tipo = 'VENTA'`);
  assert.equal(venta.usuario, "Vendedora QA");
  assert.equal(venta.detalle.venta, "VTA-QA");
});

test("los envíos pendientes legados se pueden procesar y la devolución y reenvío directo conservan una sola fila activa", async t => {
  const base = await crearBaseIphone(t);
  const { pg, load } = base;
  await registrarEquipos(pg);
  const { enviarIphones } = load("lib/bodega-iphone-logistica.ts");
  const enviar = async () => (await enviarIphones([2], 2, iphoneAdmin)).prestamoIds[0];
  async function pendienteLegado(equipoId) {
    const [{ id }] = await consultar(pg, `
      INSERT INTO "PrestamoSede" (imei, referencia, color, costo, "sedeOrigenId", "sedeDestinoId", estado)
      SELECT imei, referencia, color, costo, 1, 2, 'PENDIENTE'
      FROM "BodegaIphoneEquipo" WHERE id = $1 RETURNING id
    `, [equipoId]);
    await pg.query(`INSERT INTO "BodegaIphoneTraslado" ("equipoId", "prestamoId", estado)
      VALUES ($1, $2, 'PENDIENTE')`, [equipoId, id]);
    return id;
  }
  const pendiente = await pendienteLegado(1);
  const rechazado = await pendienteLegado(2);
  const { listarIphones, editarIphone } = load("lib/bodega-iphone-data.ts");
  const equipoPendiente = (await listarIphones()).find(item => item.id === 1);
  assert.equal(equipoPendiente.estadoFisico, "PENDIENTE_RECEPCION");
  assert.equal(equipoPendiente.puedeEditar, true);
  const correccionLegado = { referencia: "iPhone 15 QA", capacidad: "512 GB", condicion: "USADO", bateria: 96,
    color: "Negro", costo: 1800000, fechaIngreso: "2026-12-01", observaciones: "Corrección antes de recibir" };
  await editarIphone(1, correccionLegado, iphoneAdmin);
  assert.deepEqual(await consultar(pg, 'SELECT referencia, color, costo, estado FROM "PrestamoSede" WHERE id = $1', [pendiente]),
    [{ referencia: correccionLegado.referencia, color: correccionLegado.color, costo: correccionLegado.costo, estado: "PENDIENTE" }]);
  assert.deepEqual(await consultar(pg, 'SELECT id FROM "InventarioSede"'), []);
  const { GET: alertas } = load("app/api/prestamos/pendientes-destino/route.ts", iphoneOperadorSede);
  const avisosLegados = await (await alertas()).json();
  assert.equal(avisosLegados.total, 2);
  assert.ok(avisosLegados.items.every(item => item.sedeOrigenNombre === "BODEGA IPHONE"));
  assert.equal((await accion(base, "aprobar", rolBodega, { id: pendiente })).status, 403);
  assert.equal((await accion(base, "aprobar", otraSede, { id: pendiente })).status, 403);
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: pendiente })).status, 200);
  assert.deepEqual(await consultar(pg, `SELECT referencia, color, "capacidadIphone", "condicionIphone", "bateriaIphone", costo,
    "estadoActual", "estadoFinanciero", "deboA" FROM "InventarioSede" WHERE imei = $1`, [equipoPendiente.imei]), [{
    referencia: correccionLegado.referencia, color: correccionLegado.color, capacidadIphone: correccionLegado.capacidad,
    condicionIphone: correccionLegado.condicion, bateriaIphone: correccionLegado.bateria, costo: correccionLegado.costo,
    estadoActual: "BODEGA", estadoFinanciero: "DEUDA", deboA: "IPHONE ANGIE",
  }]);
  assert.equal((await accion(base, "cerrar-pendiente", iphoneOperadorSede, { id: rechazado, accion: "RECHAZADO" })).status, 200);
  const recibido = await enviar();
  assert.equal((await accion(base, "solicitar-devolucion", iphoneOperadorSede, { id: recibido })).status, 200);
  const pendienteDevolucion = (await listarIphones()).find(item => item.id === 2);
  assert.equal(pendienteDevolucion.puedeEditar, false);
  await assert.rejects(editarIphone(2, { ...pendienteDevolucion, color: "Blanco" }, iphoneAdmin), { status: 409 });
  assert.equal((await accion(base, "devolver", rolBodega, { id: recibido })).status, 403);
  assert.equal((await accion(base, "rechazar-devolucion", iphoneAdmin, { id: recibido })).status, 200);
  assert.equal((await accion(base, "solicitar-devolucion", iphoneOperadorSede, { id: recibido })).status, 200);
  assert.equal((await accion(base, "devolver", iphoneAdmin, { id: recibido })).status, 200);
  const [devuelto] = await consultar(pg, 'SELECT id, "estadoActual", "deboA" FROM "InventarioSede" WHERE imei = $1', ["012345678900002"]);
  assert.equal(devuelto.estadoActual, "TRASLADO");
  assert.equal(devuelto.deboA, null);
  const reenviado = await enviar();
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: reenviado })).status, 409);
  assert.deepEqual(await consultar(pg, 'SELECT id, "estadoActual", "deboA" FROM "InventarioSede" WHERE imei = $1', ["012345678900002"]), [
    { id: devuelto.id, estadoActual: "BODEGA", deboA: "IPHONE ANGIE" },
  ]);
  assert.deepEqual((await consultar(pg, 'SELECT estado FROM "BodegaIphoneTraslado" WHERE "equipoId" = 2 ORDER BY id')).map(item => item.estado), [
    "CANCELADO", "DEVUELTO", "RECIBIDO",
  ]);
  const eventos = await consultar(pg, 'SELECT tipo, usuario FROM "BodegaIphoneEvento" ORDER BY id');
  assert.ok(eventos.some(evento => evento.tipo === "PRESTAMO_DEVUELTO" && evento.usuario === iphoneAdmin.nombre));
  assert.ok(eventos.some(evento => evento.tipo === "PRESTAMO_RECIBIDO" && evento.usuario === iphoneOperadorSede.nombre));
  assert.ok(eventos.some(evento => evento.tipo === "PRESTAMO_RECIBIDO" && evento.usuario === iphoneAdmin.nombre));
});

test("si el segundo equipo no puede ingresar a la sede, el envío masivo revierte inventarios, préstamos, deudas y trazabilidad", async t => {
  const { pg, load } = await crearBaseIphone(t);
  await registrarEquipos(pg);
  const { enviarIphones } = load("lib/bodega-iphone-logistica.ts");
  await pg.query('INSERT INTO "InventarioPrincipal" (imei) VALUES ($1)', ["012345678900003"]);
  const tablas = ["InventarioPrincipal", "InventarioSede", "PrestamoSede", "BodegaIphoneEquipo", "BodegaIphoneTraslado",
    "BodegaIphoneObligacion", "BodegaIphonePago", "BodegaIphoneEvento", "MovimientoInventario", "CajaMovimiento"];
  const estado = () => Promise.all(tablas.map(tabla => consultar(pg, `SELECT * FROM "${tabla}"`)));
  const antes = await estado();
  await pg.exec(`ALTER TABLE "InventarioSede" ADD CONSTRAINT "rechazo_qa_segundo_equipo" CHECK (imei <> '012345678900002')`);
  await assert.rejects(enviarIphones([1, 2], 2, iphoneAdmin), { code: "23514" });
  assert.deepEqual(await estado(), antes);
  await pg.exec('ALTER TABLE "InventarioSede" DROP CONSTRAINT "rechazo_qa_segundo_equipo"');
  assert.equal((await enviarIphones([1, 2], 2, iphoneAdmin)).cantidad, 2);
  assert.deepEqual(await consultar(pg, 'SELECT estado FROM "PrestamoSede" ORDER BY id'), [
    { estado: "APROBADO" }, { estado: "APROBADO" },
  ]);
});
