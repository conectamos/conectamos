import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { crearBaseIphone, iphoneOperadorSede } from "./helpers/bodega-iphone-db.mjs";

const migracion = readFileSync(new URL("../scripts/apply-bodega-iphone-condiciones-schema.sql", import.meta.url), "utf8");
const rutaBodega = "app/api/bodega-iphone/route.ts";
const urlBodega = "http://qa.local/api/bodega-iphone";
const equiposNuevos = [
  { imei: "001234567891101", condicion: "ACTIVO", bateria: 85 },
  { imei: "001234567891102", condicion: "REACONDICIONADO EN CAJA", bateria: 100 },
];

async function restriccion(pg) {
  const { rows } = await pg.query(`
    SELECT oid::text, pg_get_constraintdef(oid) AS regla
    FROM pg_constraint
    WHERE conrelid = '"BodegaIphoneEquipo"'::regclass
      AND conname = 'BodegaIphoneEquipo_condiciones_validas'
  `);
  return rows[0];
}

async function post(api, payload, url = urlBodega) {
  const response = await api.POST(new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }));
  return { status: response.status, body: await response.json() };
}

test("la migración de condiciones se omite sin Bodega iPhone y no reemplaza la regla en una instalación nueva", async (t) => {
  const { pg, aplicarMigracion } = await crearBaseIphone(t, { aplicarMigracion: false });
  await pg.exec(migracion);
  const { rows } = await pg.query(`SELECT to_regclass('"BodegaIphoneEquipo"')::text AS tabla`);
  assert.equal(rows[0].tabla, null);

  await aplicarMigracion();
  const reglaInicial = await restriccion(pg);
  assert.match(reglaInicial.regla, /'ACTIVO'/);
  assert.match(reglaInicial.regla, /'REACONDICIONADO EN CAJA'/);
  await pg.exec(migracion);
  assert.deepEqual(await restriccion(pg), reglaInicial);
});

test("la migración conserva condiciones anteriores y las condiciones nuevas llegan a la sede", async (t) => {
  const db = await crearBaseIphone(t);
  const { pg } = db;
  await pg.exec(`
    ALTER TABLE "BodegaIphoneEquipo"
      DROP CONSTRAINT "BodegaIphoneEquipo_condiciones_validas",
      ADD CONSTRAINT "BodegaIphoneEquipo_condicion_check" CHECK ("condicion" IN ('NUEVO', 'USADO', 'CPO'));
    INSERT INTO "BodegaIphoneEquipo" (imei, referencia, capacidad, condicion, bateria, color, costo, "fechaIngreso", "creadoPorId", "creadoPor")
    VALUES ('001234567891001', 'iPhone de prueba', '128 GB', 'NUEVO', NULL, 'Verde', 1800000, '2026-12-01', 1, 'QA'),
           ('001234567891002', 'iPhone de prueba', '128 GB', 'USADO', 85, 'Verde', 1800000, '2026-12-01', 1, 'QA'),
           ('001234567891003', 'iPhone de prueba', '128 GB', 'CPO', 90, 'Verde', 1800000, '2026-12-01', 1, 'QA');
  `);
  const consultarEquipos = () => pg.query('SELECT id, imei, referencia, condicion, bateria FROM "BodegaIphoneEquipo" ORDER BY id');
  const anteriores = (await consultarEquipos()).rows;
  await assert.rejects(pg.exec(`UPDATE "BodegaIphoneEquipo" SET condicion = 'ACTIVO' WHERE id = 2`), {
    code: "23514", constraint: "BodegaIphoneEquipo_condicion_check",
  });

  await pg.exec(migracion);
  const reglaNueva = await restriccion(pg);
  await pg.exec(migracion);
  assert.deepEqual(await restriccion(pg), reglaNueva);
  assert.deepEqual((await consultarEquipos()).rows, anteriores);

  const api = db.load(rutaBodega);
  const proveedor = await post(api, { accion: "agregar-proveedor", nombre: "Mayorista QA" });
  assert.equal(proveedor.status, 200);

  for (const { imei, condicion, bateria } of equiposNuevos) {
    const alta = {
      accion: "ingresar", compra: { fechaAdquisicion: "2026-10-31", tratamiento: "EXCLUIDA", ivaProveedor: "0", ivaDescontable: "0", soporte: "CC-1022" }, imeis: [imei], clave: `qa-ingreso-${imei}`,
      referencia: "iPhone de prueba", capacidad: "256 GB", color: "Negro",
      condicion, bateria, costo: 1500000, fechaIngreso: "2026-12-01",
      estadoFinanciero: "CANCELADO", proveedorCompraId: proveedor.body.proveedor.id,
    };
    assert.equal((await post(api, { ...alta, bateria: null })).status, 400);
    assert.deepEqual(await post(api, alta), { status: 200, body: { cantidad: 1 } });
  }

  const equipos = (await consultarEquipos()).rows;
  const ingresados = equipos.slice(anteriores.length);
  assert.deepEqual(ingresados.map(({ imei, condicion, bateria }) => ({ imei, condicion, bateria })), equiposNuevos);
  await assert.rejects(pg.query('UPDATE "BodegaIphoneEquipo" SET bateria = NULL WHERE id = $1', [ingresados[0].id]), {
    code: "23514", constraint: "BodegaIphoneEquipo_check",
  });
  await assert.rejects(pg.query('UPDATE "BodegaIphoneEquipo" SET bateria = 101 WHERE id = $1', [ingresados[0].id]), {
    code: "23514", constraint: "BodegaIphoneEquipo_bateria_check",
  });
  await assert.rejects(pg.query('UPDATE "BodegaIphoneEquipo" SET condicion = $1 WHERE id = $2', ["DESCONOCIDO", ingresados[0].id]), {
    code: "23514", constraint: "BodegaIphoneEquipo_condiciones_validas",
  });

  const envio = await post(api, { accion: "enviar", ids: ingresados.map(({ id }) => id), sedeId: iphoneOperadorSede.sedeId });
  assert.equal(envio.status, 200);
  const sedeRecibe = db.load("app/api/prestamos/aprobar/route.ts", iphoneOperadorSede);
  for (const id of envio.body.prestamoIds) {
    assert.equal((await post(sedeRecibe, { id }, "http://qa.local/api/prestamos/aprobar")).status, 409);
  }
  const recibidos = await pg.query(`
    SELECT imei, "condicionIphone" AS condicion, "bateriaIphone" AS bateria
    FROM "InventarioSede" ORDER BY imei
  `);
  assert.deepEqual(recibidos.rows, equiposNuevos);
  assert.deepEqual((await consultarEquipos()).rows.slice(0, anteriores.length), anteriores);
});
