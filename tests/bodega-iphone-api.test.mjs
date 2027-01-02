import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { crearBaseIphone, iphoneAdmin } from "./helpers/bodega-iphone-db.mjs";

const route = "app/api/bodega-iphone/route.ts";
const url = "http://qa.local/api/bodega-iphone";
const equipo = {
  compra: { fechaAdquisicion: "2026-10-31", tratamiento: "EXCLUIDA", ivaProveedor: "0", ivaDescontable: "0", soporte: "CC-1022" },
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

async function agregarProveedor(api, nombre = "Mayorista QA") {
  const response = await post(api, { accion: "agregar-proveedor", nombre });
  assert.equal(response.status, 200);
  return response.body.proveedor;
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
  const proveedor = await agregarProveedor(api);
  const compra = { ...equipo, proveedorCompraId: proveedor.id };
  await db.pg.query('INSERT INTO "Inventario" (imei) VALUES ($1)', [` ${equipo.imeis[1]} `]);
  assert.deepEqual(await post(api, { ...equipo, accion: "previsualizar" }), {
    status: 200, body: { existentes: [equipo.imeis[1]] },
  });
  assert.equal((await post(api, compra)).status, 409);
  assert.equal((await get(api)).body.items.length, 0);
  assert.equal((await post(api, { ...compra, imeis: [equipo.imeis[0]], bateria: null })).status, 400);
  assert.equal((await post(api, { ...compra, imeis: [equipo.imeis[0], equipo.imeis[0]] })).status, 400);
  const alta = { ...compra, imeis: [equipo.imeis[0]], condicion: "NUEVO", bateria: null };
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
  const proveedor = await agregarProveedor(api);
  assert.equal((await post(api, { ...equipo, proveedorCompraId: proveedor.id })).status, 200);
  assert.equal((await post(api, {
    ...equipo, imeis: ["001234567890127"], clave: "ingreso-pagado-qa",
    estadoFinanciero: "CANCELADO", deuda: undefined, proveedorCompraId: proveedor.id,
  })).status, 200);
  const [cancelado, segundo, primero] = (await get(api)).body.items;
  assert.equal(cancelado.pagado, 1500000.25);
  assert.equal(cancelado.vencimiento, null);
  assert.equal(cancelado.saldo, 0);
  const cajaCompra = (await db.pg.query('SELECT id, tipo, concepto, valor, "sedeId" FROM "CajaMovimiento"')).rows;
  assert.equal(cajaCompra.length, 1);
  assert.deepEqual(cajaCompra[0], { id: cajaCompra[0].id, tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 1500000.25, sedeId: 1 });
  assert.equal((await get(api, `?historial=${cancelado.id}`)).body.eventos[0].detalle.movimientoCajaId, cajaCompra[0].id);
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
  const egresos = (await db.pg.query('SELECT id, tipo, concepto, valor, "sedeId" FROM "CajaMovimiento" ORDER BY id')).rows;
  assert.deepEqual(egresos.map(({ tipo, concepto, valor, sedeId }) => ({ tipo, concepto, valor, sedeId })), [
    { tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 1500000.25, sedeId: 1 },
    { tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 500000.3, sedeId: 1 },
    { tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 1200000.15, sedeId: 1 },
  ]);
  assert.equal(eventos[1].detalle.movimientoCajaId, egresos[2].id);
  assert.equal(eventos[2].detalle.movimientoCajaId, egresos[1].id);
  assert.ok(eventos[1].detalle.pagoProveedorId > 0);
});

test("la migración conserva la obligación histórica con iPhone Angie y reserva el nombre para la deuda de sede", async (t) => {
  const db = await crearBaseIphone(t, { aplicarProveedores: false });
  await db.pg.exec(`
    INSERT INTO "BodegaIphoneEquipo" (
      imei, referencia, capacidad, condicion, bateria, color, costo, "fechaIngreso", "creadoPorId", "creadoPor"
    ) VALUES ('001234567890128', 'iPhone prueba', '128 GB', 'USADO', 85, 'Negro', 1500000, '2026-11-02', 1, 'QA');
    INSERT INTO "BodegaIphoneObligacion" ("equipoId", "valor", "fecha", "vencimiento")
    VALUES (1, 1200000, '2026-11-01', '2026-12-01');
  `);
  await db.aplicarMigracionProveedores();
  await db.aplicarMigracionProveedores();
  await db.aplicarMigracionCompra();
  await db.aplicarMigracionArchivo();

  const api = db.load(route);
  const inicial = (await get(api)).body;
  assert.equal(inicial.proveedores.length, 1);
  assert.equal(inicial.proveedores[0].nombre, "IPHONE ANGIE");
  assert.equal(inicial.items[0].proveedor, "IPHONE ANGIE");
  assert.equal(inicial.items[0].proveedorId, inicial.proveedores[0].id);
  assert.equal(inicial.items[0].saldo, 1200000);

  // The previous build can still receive inventory during the schema-first rollout.
  await db.pg.exec(`
    INSERT INTO "BodegaIphoneEquipo" (
      imei, referencia, capacidad, condicion, bateria, color, costo, "fechaIngreso", "creadoPorId", "creadoPor"
    ) SELECT '001234567890134', referencia, capacidad, condicion, bateria, color, costo, "fechaIngreso",
      "creadoPorId", "creadoPor" FROM "BodegaIphoneEquipo" WHERE id = 1;
    INSERT INTO "BodegaIphoneObligacion" ("equipoId", "valor", "fecha", "vencimiento")
    VALUES (2, 1000000, '2026-11-01', '2026-12-01');
  `);
  const legado = (await get(api)).body.items[0];
  assert.equal(legado.proveedor, "IPHONE ANGIE");
  assert.equal(legado.proveedorId, inicial.proveedores[0].id);

  const anterior = { ...equipo, imeis: ["001234567890129"], clave: "alta-cliente-anterior" };
  const acreedorSedeId = inicial.proveedores[0].id;
  const reservado = await post(api, { ...anterior, deuda: { ...equipo.deuda, proveedorId: acreedorSedeId } });
  assert.equal(reservado.status, 400);
  assert.match(reservado.body.error, /iPhone Angie/);
  assert.equal((await post(api, { ...anterior, proveedorCompraId: acreedorSedeId, estadoFinanciero: "CANCELADO", deuda: undefined })).status, 400);
  const proveedor = await agregarProveedor(api);
  const compra = { ...anterior, deuda: { ...equipo.deuda, proveedorId: proveedor.id } };
  assert.equal((await post(api, compra)).status, 200);
  assert.equal((await post(api, compra)).status, 200);
  assert.equal((await get(api)).body.items[0].proveedor, proveedor.nombre);
});

test("el catálogo deja seleccionar y retirar proveedores, con pagos e historial por identidad", async (t) => {
  const db = await crearBaseIphone(t);
  const api = db.load(route);
  const auditor = db.load(route, { ...iphoneAdmin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" });
  const restringido = db.load(route, { ...iphoneAdmin, perfilTipo: "VENDEDOR" });
  assert.equal((await post(restringido, { accion: "agregar-proveedor", nombre: "Mayorista Norte" })).status, 403);
  assert.equal((await post(auditor, { accion: "agregar-proveedor", nombre: "   " })).status, 400);

  const alta = await post(auditor, { accion: "agregar-proveedor", nombre: "   Mayorista   Norte  " });
  assert.equal(alta.status, 200);
  const proveedor = alta.body.proveedor;
  assert.match(proveedor.nombre, /^Mayorista Norte$/i);
  const repetido = await post(api, { accion: "agregar-proveedor", nombre: "MAYORISTA NORTE" });
  assert.ok([200, 409].includes(repetido.status));
  assert.equal((await get(api)).body.proveedores.filter(({ id }) => id === proveedor.id).length, 1);
  assert.equal((await get(api)).body.proveedores.length, 2);

  const primerIngreso = { ...equipo, imeis: ["001234567890130"], clave: "alta-mayorista-a",
    deuda: { ...equipo.deuda, proveedorId: proveedor.id } };
  assert.equal((await post(api, primerIngreso)).status, 200);
  const renombrado = await post(api, { accion: "editar-proveedor", id: proveedor.id, nombre: "Mayorista Andino" });
  assert.equal(renombrado.status, 200);
  assert.equal(renombrado.body.proveedor.id, proveedor.id);
  const segundoIngreso = { ...primerIngreso, imeis: ["001234567890131"], clave: "alta-mayorista-b" };
  assert.equal((await post(api, segundoIngreso)).status, 200);
  const otroProveedor = await agregarProveedor(api, "Mayorista Oriente");
  assert.equal((await post(api, {
    ...equipo, imeis: ["001234567890132"], clave: "alta-oriente", proveedorCompraId: otroProveedor.id,
  })).status, 200);

  const quitar = await post(api, { accion: "quitar-proveedor", id: proveedor.id });
  assert.equal(quitar.status, 200);
  assert.ok(quitar.body.proveedores.every((item) => item.id !== proveedor.id));
  assert.equal((await post(api, primerIngreso)).status, 200);
  const nuevoRetirado = await post(api, { ...primerIngreso, imeis: ["001234567890133"], clave: "alta-retirado-qa" });
  assert.equal(nuevoRetirado.status, 409);

  const [tercero, segundo, primero] = (await get(api)).body.items;
  assert.equal(primero.proveedor, proveedor.nombre);
  assert.equal(segundo.proveedor, renombrado.body.proveedor.nombre);
  assert.equal(primero.proveedorId, segundo.proveedorId);
  const pago = {
    accion: "pagar", clave: "pago-proveedores-qa", fecha: "2026-11-05", referencia: "TRX-QA", observaciones: "Abono",
    pagos: [{ id: primero.id, valor: "100000.00" }, { id: tercero.id, valor: "100000.00" }],
  };
  assert.equal((await post(api, pago)).status, 409);
  assert.equal(Number((await db.pg.query('SELECT count(*) AS cantidad FROM "BodegaIphonePago"')).rows[0].cantidad), 0);
  assert.equal((await get(api)).body.items[2].saldo, 1450000.25);
  const mismoProveedor = [{ id: primero.id, valor: "100000.00" }, { id: segundo.id, valor: "100000.00" }];
  assert.equal((await post(api, { ...pago, pagos: mismoProveedor })).status, 200);
  const { eventos } = (await get(api, `?historial=${primero.id}`)).body;
  assert.equal(eventos[0].tipo, "PAGO_PROVEEDOR");
  assert.equal(eventos[0].detalle.proveedor, proveedor.nombre);
  assert.equal(eventos[1].detalle.proveedor, proveedor.nombre);
});

test("una compra histórica sin proveedor conserva su reintento y permite completar el dato una vez", async (t) => {
  const db = await crearBaseIphone(t, { aplicarCompra: false });
  const anterior = {
    ...equipo, compra: undefined, imeis: ["001234567890136"], estadoFinanciero: "CANCELADO", deuda: undefined,
    clave: "compra-historica-qa",
  };
  const ficha = db.load("lib/bodega-iphone-domain.ts").leerFichaIphone(anterior);
  await db.pg.exec(`
    INSERT INTO "BodegaIphoneEquipo" (
      imei, referencia, capacidad, condicion, bateria, color, costo, "fechaIngreso", "creadoPorId", "creadoPor"
    ) VALUES ('001234567890136', 'iPhone 14', '128 GB', 'USADO', 85, 'Negro', 1500000.25, '2026-11-02', 1, 'QA');
  `);
  await db.pg.query(`
    INSERT INTO "BodegaIphoneSolicitud" ("usuarioId", "accion", "clave", "solicitud", "resultado")
    VALUES ($1, 'INGRESAR', $2, $3::jsonb, '{"cantidad": 1}')
  `, [iphoneAdmin.id, anterior.clave, JSON.stringify({ imeis: anterior.imeis, ficha, deuda: null })]);
  await db.aplicarMigracionCompra();
  await db.aplicarMigracionCompra();

  const api = db.load(route);
  const [original] = (await get(api)).body.items;
  assert.equal(original.proveedor, null);
  assert.equal(original.proveedorId, null);
  assert.deepEqual(await post(api, anterior), { status: 200, body: { cantidad: 1 } });
  assert.equal((await post(api, {
    ...equipo, imeis: ["001234567890137"], clave: "compra-nueva-sin-proveedor",
    deuda: { ...equipo.deuda, proveedorId: undefined },
  })).status, 400);
  const alta = await post(api, { accion: "agregar-proveedor", nombre: "Proveedor histórico comprobado" });
  const id = alta.body.proveedor.id;
  assert.equal((await post(api, { ...ficha, accion: "editar", id: original.id, proveedorCompraId: id })).status, 200);
  const [actualizado] = (await get(api)).body.items;
  assert.equal(actualizado.proveedor, "Proveedor histórico comprobado");
  assert.equal(actualizado.estadoFinanciero, "CANCELADO");
  assert.equal((await post(api, { ...ficha, accion: "editar", id: original.id, proveedorCompraId: 1 })).status, 409);
  const historial = (await get(api, `?historial=${original.id}`)).body.eventos;
  assert.equal(historial[0].detalle.proveedor.despues, actualizado.proveedor);
});

test("egresos iPhone de compra masiva y abonos son atómicos, idempotentes y no recontabilizan pagos históricos", async (t) => {
  const db = await crearBaseIphone(t);
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" ADD COLUMN "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  const api = db.load(route);
  const proveedor = await agregarProveedor(api);
  const credito = { ...equipo, proveedorCompraId: proveedor.id, imeis: [equipo.imeis[0]] };
  assert.equal((await post(api, credito)).status, 200);
  const [deudor] = (await get(api)).body.items;
  const keyAntigua = "pago-proveedor-historico";
  const historica = {
    accion: "pagar", clave: keyAntigua, pagos: [{ id: deudor.id, valor: 100000 }],
    fecha: "2026-11-03", referencia: "HIST-1", observaciones: "Pago previo al cambio",
  };
  // Datos anteriores que ya fueron aprobados, sin movimiento de Caja iPhone.
  await db.pg.query(`
    INSERT INTO "BodegaIphonePago" ("equipoId", "valor", "fecha", "referencia", "observaciones", "usuarioId", "usuario")
    VALUES ($1, 100000, $2::date, $3, $4, $5, $6)
  `, [deudor.id, historica.fecha, historica.referencia, historica.observaciones, iphoneAdmin.id, iphoneAdmin.nombre]);
  const solicitudAnterior = { pagos: [{ id: deudor.id, centavos: 10000000 }], fecha: historica.fecha, referencia: historica.referencia, observaciones: historica.observaciones };
  await db.pg.query(`
    INSERT INTO "BodegaIphoneSolicitud" ("usuarioId", "accion", "clave", "solicitud", "resultado")
    VALUES ($1, 'PAGAR_PROVEEDOR', $2, $3::jsonb, '{"cantidad":1}'::jsonb)
  `, [iphoneAdmin.id, keyAntigua, JSON.stringify(solicitudAnterior)]);
  assert.equal((await post(api, historica)).status, 200);
  assert.equal((await db.pg.query('SELECT id FROM "CajaMovimiento"')).rows.length, 0);
  assert.equal((await db.pg.query('SELECT id FROM "BodegaIphonePago"')).rows.length, 1);
  const pagado = {
    ...equipo, proveedorCompraId: proveedor.id, estadoFinanciero: "CANCELADO", deuda: undefined,
    imeis: ["001234567890127", "001234567890128"], clave: "compra-pagada-masiva-qa",
  };
  const abono = {
    ...historica, clave: "pago-proveedor-nuevo", pagos: [{ id: deudor.id, valor: "200000.25" }],
    fecha: "2026-11-06", referencia: "TRX-NUEVA",
  };
  const tablas = ["BodegaIphoneEquipo", "BodegaIphonePago", "BodegaIphoneEvento", "BodegaIphoneSolicitud", "CajaMovimiento"];
  const estado = async () => Promise.all(tablas.map(async (tabla) =>
    (await db.pg.query(`SELECT * FROM "${tabla}" ORDER BY ${tabla === "BodegaIphoneSolicitud" ? '"clave"' : 'id'}`)).rows));
  const antes = await estado();
  assert.equal((await post(db.load(route, { ...iphoneAdmin, perfilTipo: "VENDEDOR" }), abono)).status, 403);
  assert.deepEqual(await estado(), antes);
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" ADD CONSTRAINT "rechazo_egreso_prueba" CHECK (tipo <> 'EGRESO')`);
  assert.equal((await post(api, pagado)).status, 500);
  assert.deepEqual(await estado(), antes);
  assert.equal((await post(api, abono)).status, 500);
  assert.deepEqual(await estado(), antes);
  await db.pg.exec(`ALTER TABLE "CajaMovimiento" DROP CONSTRAINT "rechazo_egreso_prueba"`);
  assert.equal((await post(api, pagado)).status, 200);
  assert.equal((await post(api, abono)).status, 200);
  const despues = await estado();
  assert.equal((await post(api, abono)).status, 200);
  assert.equal((await post(api, pagado)).status, 200);
  assert.deepEqual(await estado(), despues);
  const egresos = (await db.pg.query('SELECT id, tipo, concepto, valor, "sedeId" FROM "CajaMovimiento" ORDER BY id')).rows;
  assert.deepEqual(egresos.map(({ tipo, concepto, valor, sedeId }) => ({ tipo, concepto, valor, sedeId })), [
    { tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 3000000.5, sedeId: 1 },
    { tipo: "EGRESO", concepto: "EGRESO BODEGA IPHONE", valor: 200000.25, sedeId: 1 },
  ]);
  const pagos = (await db.pg.query('SELECT id, valor::float8 AS valor FROM "BodegaIphonePago" ORDER BY id')).rows;
  assert.deepEqual(pagos.map(({ valor }) => valor), [100000, 200000.25]);
  const eventosPago = (await db.pg.query('SELECT detalle FROM "BodegaIphoneEvento" WHERE tipo = $1', ["PAGO_PROVEEDOR"])).rows;
  assert.equal(eventosPago.length, 1);
  assert.equal(eventosPago[0].detalle.pagoProveedorId, pagos[1].id);
  assert.equal(eventosPago[0].detalle.movimientoCajaId, egresos[1].id);
  const entradasPagadas = (await db.pg.query(`SELECT detalle FROM "BodegaIphoneEvento" WHERE tipo = 'INGRESO'
    AND detalle->>'estadoFinanciero' = 'CANCELADO'`)).rows;
  assert.equal(entradasPagadas.length, 2);
  assert.ok(entradasPagadas.every(({ detalle }) => detalle.movimientoCajaId === egresos[0].id && detalle.valorPagado === 1500000.25));
  const cajaIphone = (await get(api, "?caja=1")).body.caja;
  assert.equal(cajaIphone.ingresos, 0);
  assert.equal(cajaIphone.egresos, 3200000.75);
  assert.equal(cajaIphone.saldo, -3200000.75);
  assert.equal(cajaIphone.cantidad, 2);

  const antiguaPagada = { ...pagado, compra: undefined, compra: undefined, imeis: ["001234567890129"], clave: "compra-pagada-historica" };
  const { leerFichaIphone } = db.load("lib/bodega-iphone-domain.ts");
  const fichaAnterior = leerFichaIphone(antiguaPagada);
  await db.pg.query(`
    INSERT INTO "BodegaIphoneEquipo" ("imei", "referencia", "capacidad", "condicion", "bateria", "color", "costo",
      "fechaIngreso", "observaciones", "creadoPorId", "creadoPor", "proveedorCompraId", "proveedorCompra")
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13)
  `, [antiguaPagada.imeis[0], fichaAnterior.referencia, fichaAnterior.capacidad, fichaAnterior.condicion, fichaAnterior.bateria,
    fichaAnterior.color, fichaAnterior.costo, fichaAnterior.fechaIngreso, fichaAnterior.observaciones,
    iphoneAdmin.id, iphoneAdmin.nombre, proveedor.id, proveedor.nombre]);
  await db.pg.query(`
    INSERT INTO "BodegaIphoneSolicitud" ("usuarioId", "accion", "clave", "solicitud", "resultado")
    VALUES ($1, 'INGRESAR', $2, $3::jsonb, '{"cantidad":1}'::jsonb)
  `, [iphoneAdmin.id, antiguaPagada.clave,
    JSON.stringify({ imeis: antiguaPagada.imeis, ficha: fichaAnterior, deuda: null, proveedorCompraId: proveedor.id })]);
  const previoReintento = await estado();
  assert.equal((await post(api, antiguaPagada)).status, 200);
  assert.deepEqual(await estado(), previoReintento);
  assert.equal((await get(api, "?caja=1")).body.caja.egresos, 3200000.75);
});
