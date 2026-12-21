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

test("el envío masivo requiere recepción por la sede y conserva la obligación al proveedor", async t => {
  const base = await crearBaseIphone(t);
  const { pg, load } = base;
  await registrarEquipos(pg);
  const { enviarIphones, listarSedesIphone } = load("lib/bodega-iphone-logistica.ts");
  assert.deepEqual((await listarSedesIphone()).map(sede => sede.id), [2, 3]);
  await assert.rejects(enviarIphones([1, 20], 2, iphoneAdmin), { status: 404 });
  await assert.rejects(enviarIphones([1, 2], 4, iphoneAdmin), { status: 409 });
  assert.equal((await consultar(pg, 'SELECT id FROM "PrestamoSede"')).length, 0);

  const enviado = await enviarIphones([2, 1], 2, iphoneAdmin);
  const [pagado, deuda] = enviado.prestamoIds;
  assert.equal(enviado.cantidad, 2);
  assert.equal((await consultar(pg, 'SELECT id FROM "InventarioSede"')).length, 0);
  const { GET: alertas } = load("app/api/prestamos/pendientes-destino/route.ts", iphoneOperadorSede);
  const aviso = await (await alertas()).json();
  assert.equal(aviso.total, 2);
  assert.ok(aviso.items.every(item => item.sedeOrigenNombre === "BODEGA IPHONE"));
  assert.equal((await accion(base, "aprobar", rolBodega, { id: pagado })).status, 403);
  assert.equal((await accion(base, "aprobar", otraSede, { id: pagado })).status, 403);
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: pagado })).status, 200);
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: deuda })).status, 200);
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: deuda })).status, 409);
  assert.deepEqual(await consultar(pg, `SELECT imei, "capacidadIphone", "condicionIphone", "bateriaIphone", "deboA", "estadoFinanciero"
    FROM "InventarioSede" ORDER BY imei`), [
    { imei: "012345678900001", capacidadIphone: "128 GB", condicionIphone: "NUEVO", bateriaIphone: null, deboA: "IPHONE ANGIE", estadoFinanciero: "DEUDA" },
    { imei: "012345678900002", capacidadIphone: "256 GB", condicionIphone: "USADO", bateriaIphone: 85, deboA: "IPHONE ANGIE", estadoFinanciero: "DEUDA" },
  ]);
  const lista = await (await load("app/api/prestamos/route.ts", iphoneOperadorSede).GET(new Request(prestamoUrl))).json();
  assert.equal(lista.length, 2);
  assert.ok(lista.every(item => item.requiereAprobacionEntreSedes && !item.prestamoDesdePrincipal && item.sedeOrigenNombre === "BODEGA IPHONE"));
  const listaBodega = await (await load("app/api/prestamos/route.ts", rolBodega).GET(new Request(prestamoUrl))).json();
  assert.deepEqual(listaBodega, []);
  const saldos = await consultar(pg, 'SELECT valor::int FROM "BodegaIphoneObligacion"');
  assert.deepEqual(saldos, [{ valor: 950000 }]);
  assert.equal((await consultar(pg, 'SELECT id FROM "BodegaIphonePago"')).length, 0);

  await pg.exec(`
    INSERT INTO "Usuario" VALUES (22, 'Vendedora QA', 'vendedora-qa');
    INSERT INTO "Venta" ("idVenta", serial, "usuarioId", "sedeId", "inventarioSedeId")
    SELECT 'VTA-QA', imei, 22, "sedeId", id FROM "InventarioSede" WHERE imei = '012345678900002';
    UPDATE "InventarioSede" SET "estadoActual" = 'VENDIDO', origen = 'VENTA' WHERE imei = '012345678900002';
  `);
  const { listarIphones } = load("lib/bodega-iphone-data.ts");
  const vendido = (await listarIphones()).find(item => item.imei === "012345678900002");
  assert.equal(vendido.estadoFisico, "VENDIDO");
  assert.equal(vendido.estadoFinanciero, "PENDIENTE");
  assert.equal(vendido.saldo, 950000);
  assert.equal(vendido.porRecuperar, 1200000);
  const [venta] = await consultar(pg, `SELECT usuario, detalle FROM "BodegaIphoneEvento" WHERE tipo = 'VENTA'`);
  assert.equal(venta.usuario, "Vendedora QA");
  assert.equal(venta.detalle.venta, "VTA-QA");
});

test("rechazo, devolución y reenvío mantienen una sola fila activa de inventario", async t => {
  const base = await crearBaseIphone(t);
  const { pg, load } = base;
  await registrarEquipos(pg);
  const { enviarIphones } = load("lib/bodega-iphone-logistica.ts");
  const enviar = async () => (await enviarIphones([2], 2, iphoneAdmin)).prestamoIds[0];
  const rechazado = await enviar();
  assert.equal((await accion(base, "cerrar-pendiente", iphoneOperadorSede, { id: rechazado, accion: "RECHAZADO" })).status, 200);
  const recibido = await enviar();
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: recibido })).status, 200);
  assert.equal((await accion(base, "solicitar-devolucion", iphoneOperadorSede, { id: recibido })).status, 200);
  assert.equal((await accion(base, "devolver", rolBodega, { id: recibido })).status, 403);
  assert.equal((await accion(base, "rechazar-devolucion", iphoneAdmin, { id: recibido })).status, 200);
  assert.equal((await accion(base, "solicitar-devolucion", iphoneOperadorSede, { id: recibido })).status, 200);
  assert.equal((await accion(base, "devolver", iphoneAdmin, { id: recibido })).status, 200);
  const [devuelto] = await consultar(pg, 'SELECT id, "estadoActual", "deboA" FROM "InventarioSede"');
  assert.equal(devuelto.estadoActual, "TRASLADO");
  assert.equal(devuelto.deboA, null);
  const reenviado = await enviar();
  assert.equal((await accion(base, "aprobar", iphoneOperadorSede, { id: reenviado })).status, 200);
  assert.deepEqual(await consultar(pg, 'SELECT id, "estadoActual", "deboA" FROM "InventarioSede"'), [
    { id: devuelto.id, estadoActual: "BODEGA", deboA: "IPHONE ANGIE" },
  ]);
  assert.deepEqual((await consultar(pg, 'SELECT estado FROM "BodegaIphoneTraslado" ORDER BY id')).map(item => item.estado), [
    "CANCELADO", "DEVUELTO", "RECIBIDO",
  ]);
  const eventos = await consultar(pg, 'SELECT tipo, usuario FROM "BodegaIphoneEvento" ORDER BY id');
  assert.ok(eventos.some(evento => evento.tipo === "PRESTAMO_DEVUELTO" && evento.usuario === iphoneAdmin.nombre));
  assert.ok(eventos.some(evento => evento.tipo === "PRESTAMO_RECIBIDO" && evento.usuario === iphoneOperadorSede.nombre));
});
