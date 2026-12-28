import test from "node:test";
import assert from "node:assert/strict";
import { modules, admin } from "./invoice-payments-test-helpers.mjs";

const copy = value => structuredClone(value);
const responseMock = { NextResponse: { json: (body, init) => Response.json(body, init) } };
function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some(part => matches(row, part));
    if (value && typeof value === "object") {
      if ("in" in value) return value.in.includes(row[key]);
      if ("equals" in value) return value.mode === "insensitive" ? row[key]?.toLowerCase() === value.equals.toLowerCase() : row[key] === value.equals;
    }
    return row[key] === value;
  });
}
function setup({ destinationOnly = false, originOnly = false, warehouse = true, count = 1, beforeTransaction, failAudit = false, iphone = false, needsRequest = false, assigned = true } = {}) {
  const originId = warehouse ? 99 : 1;
  const loanRows = Array.from({ length: count }, (_, index) => ({ id: index + 1, imei: `00000000000000${index + 1}`, referencia: "Equipo QA", color: "Negro", costo: 490000 + index * 100000,
    montoPago: 490000 + index * 100000, sedeOrigenId: originId, sedeDestinoId: 2, estado: "PAGO_PENDIENTE_APROBACION" }));
  if (needsRequest) loanRows.forEach((row) => Object.assign(row, { estado: "APROBADO", montoPago: null }));
  const state = {
    sede: [{ id: 99, nombre: "BODEGA PRINCIPAL", soloInventarioPorCobrar: warehouse ? originOnly : false },
      { id: 1, nombre: "ACREEDOR QA", soloInventarioPorCobrar: !warehouse && originOnly },
      { id: 2, nombre: destinationOnly ? "CLIENTE INVENTARIO QA" : "STAND QUE OPERA CAJA", soloInventarioPorCobrar: destinationOnly }],
    prestamoSede: copy(loanRows),
    inventarioSede: loanRows.flatMap(loan => [
      { id: loan.id * 10, imei: loan.imei, sedeId: 2, estadoActual: iphone ? "VENDIDO" : "BODEGA", estadoFinanciero: "DEUDA", deboA: iphone ? "IPHONE ANGIE" : warehouse ? "Proveedor Finser" : `SEDE ${originId}`, origen: iphone ? "VENTA" : warehouse ? "PRINCIPAL" : "PRESTAMO_SEDE", inventarioPrincipalId: warehouse && !iphone ? loan.id : null },
      ...(!warehouse ? [{ id: loan.id * 10 + 1, imei: loan.imei, sedeId: originId, estadoActual: "PRESTAMO", estadoFinanciero: "PAGO", deboA: null, origen: "PRESTAMO_SEDE", inventarioPrincipalId: null }] : []),
    ]),
    inventarioPrincipal: loanRows.map(loan => ({ id: loan.id, imei: loan.imei, estado: "PRESTAMO", estadoCobro: "PENDIENTE" })),
    movimientoCajaSede: loanRows.map(loan => ({ id: loan.id, sedeId: originId, tipo: "PENDIENTE_APROBACION", concepto: "PAGO PRESTAMO ENTRE SEDES", valor: loan.costo, prestamoId: loan.id })),
    cajaMovimiento: [{ id: 1, sedeId: 2, tipo: "EGRESO", concepto: "HISTORICO", valor: 123456 }],
    movimientoInventario: [],
    eventosIphone: [],
  };
  const calls = []; let nextId = 100;
  function client(tables, transaction = false) {
    const db = {
      async $queryRaw(_sql, ids) {
        assert.ok(transaction);
        const sql = _sql.join(" ");
        if (sql.includes("pg_advisory_xact_lock") || sql.includes('"InventarioSolicitudPagoProveedor"')) return [];
        const result = tables.inventarioSede.filter((row) => (Array.isArray(ids) ? ids : [ids]).includes(row.id));
        return copy(result);
      },
      async $executeRaw(sql) {
        assert.ok(transaction);
        assert.match(sql.join(" "), /CREATE (TABLE|(?:UNIQUE )?INDEX) IF NOT EXISTS/);
        return 0;
      },
    };
    for (const name of Object.keys(tables)) {
      db[name] = {
        async findMany(args = {}) { calls.push({ model: name, operation: "findMany", transaction, args: copy(args) }); return copy(tables[name].filter(row => matches(row, args.where))); },
        async findFirst(args) { return (await this.findMany(args))[0] ?? null; },
        async findUnique(args) { return this.findFirst(args); },
        async findUniqueOrThrow(args) { const row = await this.findFirst(args); assert.ok(row); return row; },
        async create({ data }) { assert.ok(transaction); if (failAudit && name === "movimientoInventario") throw new Error("Synthetic audit error"); const row = { id: nextId++, ...copy(data) }; tables[name].push(row); return copy(row); },
        async update({ where, data }) { assert.ok(transaction); const row = tables[name].find(item => matches(item, where)); assert.ok(row); Object.assign(row, copy(data)); return copy(row); },
        async updateMany({ where, data }) { assert.ok(transaction); const rows = tables[name].filter(item => matches(item, where)); rows.forEach(row => Object.assign(row, copy(data))); return { count: rows.length }; },
        async delete({ where }) { assert.ok(transaction); const index = tables[name].findIndex(row => matches(row, where)); assert.ok(index >= 0); return copy(tables[name].splice(index, 1)[0]); },
      };
    }
    return db;
  }
  const prisma = client(state);
  prisma.$transaction = async callback => {
    beforeTransaction?.(state); const draft = copy(state);
    const result = await callback(client(draft, true)); Object.assign(state, draft); return result;
  };
  const traslados = iphone && assigned ? loanRows.map((row) => ({
    id: row.id, equipoId: row.id + 100, prestamoId: row.id, inventarioSedeId: row.id * 10, estado: "RECIBIDO",
  })) : [];
  const session = { ...admin, nombre: "Administrador QA" };
  const loader = modules(prisma, { session, mocks: {
    "next/server": responseMock,
    "@/lib/bodega-iphone-data": {
      obtenerTrasladosIphone: async (_db, ids) => traslados.filter((row) => ids.includes(row.prestamoId)),
      obtenerTrasladoIphonePorInventario: async (_db, id) => traslados.find((row) => row.inventarioSedeId === id) ?? null,
      agregarEventoIphone: async (db, equipoId, tipo, actor, detalle) =>
        db.eventosIphone.create({ data: { equipoId, tipo, actor: actor.nombre, detalle } }),
    },
  } });
  async function post(endpoint, body) {
    const route = loader.load(`app/api/${endpoint}/route.ts`);
    return route.POST(new Request(`https://qa.test/api/${endpoint}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  }
  return {
    state, calls, loanRows,
    approve: (batch = false, extra = {}) => post(batch ? "prestamos/aprobar-pago-lote" : "prestamos/aprobar-pago", batch
      ? { prestamoIds: loanRows.map((row) => row.id), ...extra }
      : { prestamoId: loanRows[0].id, ...extra }),
    request: (batch = false, extra = {}) => post(batch ? "prestamos/solicitar-pago-lote" : "prestamos/solicitar-pago", batch
      ? { prestamoIds: loanRows.map((row) => row.id), ...extra }
      : { id: loanRows[0].id, ...extra }),
    requestFromInventory: () => post("inventario/pagar-deuda", { id: loanRows[0].id * 10 }),
  };
}

for (const batch of [false, true]) {
  test(`${batch ? "lote" : "individual"}: destino sólo inventario no debita caja; conserva ingreso acreedor, pagos, recibos y registros históricos`, async () => {
    for (const warehouse of [true, false]) for (const destinationOnly of [true, false]) {
      const x = setup({ warehouse, destinationOnly, count: batch ? 2 : 1 });
      const historicalCash = copy(x.state.cajaMovimiento[0]);
      const response = await x.approve(batch, { soloInventarioPorCobrar: !destinationOnly, valor: 1 });
      assert.equal(response.status, 200);
      const origin = warehouse ? 99 : 1; const total = x.loanRows.reduce((sum, row) => sum + row.costo, 0);
      assert.deepEqual(x.state.cajaMovimiento[0], historicalCash, "No se elimina ni altera ningún egreso histórico");
      assert.deepEqual(x.state.cajaMovimiento.slice(1).map(row => [row.tipo, row.sedeId, row.valor]), destinationOnly ? [["INGRESO", origin, total]] : [["INGRESO", origin, total], ["EGRESO", 2, total]]);
      assert.ok(x.state.prestamoSede.every(row => row.estado === "PAGADO" && row.fechaAprobacionPago));
      for (const loan of x.loanRows) {
        const ledger = x.state.movimientoCajaSede.filter(row => row.prestamoId === loan.id).sort((a, b) => a.tipo.localeCompare(b.tipo));
        assert.deepEqual(ledger.map(row => [row.tipo, row.sedeId, row.valor]), [["EGRESO", 2, loan.costo], ["INGRESO", origin, loan.costo]]);
      }
      assert.equal(x.state.movimientoInventario.length, x.loanRows.length);
      assert.ok(x.state.movimientoInventario.every(row => row.estadoFinanciero === "PAGO"));
      assert.equal(x.state.inventarioSede.filter(row => row.sedeId === 2).length, destinationOnly ? 0 : x.loanRows.length);
      if (warehouse) assert.ok(x.state.inventarioPrincipal.every(row => row.estadoCobro === "PAGADO"));
      assert.ok(x.calls.some(call => call.transaction && call.model === "sede" && call.args.where.id === 2 && call.args.select.soloInventarioPorCobrar === true));
      const after = copy(x.state); assert.equal((await x.approve(batch)).status, 400); assert.deepEqual(x.state, after, "Un pago ya aprobado no se repite");
    }
  });

  test(`${batch ? "lote" : "individual"}: se consulta flag de destino al escribir y no se confunde con el del acreedor`, async () => {
    const changed = setup({ destinationOnly: false, count: batch ? 2 : 1, beforeTransaction: state => { state.sede.find(row => row.id === 2).soloInventarioPorCobrar = true; } });
    assert.equal((await changed.approve(batch)).status, 200);
    assert.deepEqual(changed.state.cajaMovimiento.slice(1).map(row => row.tipo), ["INGRESO"]);
    const creditorOnly = setup({ originOnly: true, destinationOnly: false, count: batch ? 2 : 1 });
    assert.equal((await creditorOnly.approve(batch)).status, 200);
    assert.deepEqual(creditorOnly.state.cajaMovimiento.slice(1).map(row => row.tipo), ["INGRESO", "EGRESO"]);
  });

  test(`${batch ? "lote" : "individual"}: error de historial revierte pago y todos los movimientos`, async () => {
    const x = setup({ destinationOnly: true, count: batch ? 2 : 1, failAudit: true }); const before = copy(x.state);
    const original = console.error; console.error = () => {};
    try { assert.equal((await x.approve(batch)).status, 500); } finally { console.error = original; }
    assert.deepEqual(x.state, before);
  });
}

function seleccionDesdeInventario() {
  const x = setup({ warehouse: false, needsRequest: true, count: 2 });
  x.state.sede.find((row) => row.id === 1).nombre = "SEDE 1";
  const contextosInventario = x.loanRows.map((row) => ({
    prestamoId: row.id,
    inventarioId: row.id * 10,
    sedeOrigenId: row.sedeOrigenId,
    sedeDestinoId: row.sedeDestinoId,
    costo: row.costo,
  }));
  return { x, contextosInventario };
}

test("solicitud desde Inventario conserva el contexto exacto confirmado y los importes del servidor", async () => {
  const { x, contextosInventario } = seleccionDesdeInventario();
  const response = await x.request(true, { contextosInventario });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.total, x.loanRows.reduce((sum, row) => sum + row.costo, 0));
  assert.ok(x.state.prestamoSede.every((row) => row.estado === "PAGO_PENDIENTE_APROBACION"));
});

test("solicitud desde Inventario rechaza antes de escribir un préstamo reasignado, un importe o registro destino modificado", async () => {
  const cambios = [
    (state) => { state.prestamoSede[0].sedeDestinoId = 3; },
    (state) => { state.prestamoSede[0].sedeOrigenId = 3; },
    (state) => { state.prestamoSede[0].costo = 123; },
    (state) => { state.prestamoSede[0].estado = "PAGO_PENDIENTE_APROBACION"; },
    (state) => { state.prestamoSede.shift(); },
    (state) => { state.inventarioSede.find((row) => row.id === 10).id = 99; },
    (state) => { state.inventarioSede = state.inventarioSede.filter((row) => row.id !== 10); },
    (state) => { state.inventarioSede.push({ ...state.inventarioSede[0], id: 99 }); },
    (state) => { state.inventarioSede[0].deboA = "SEDE 3"; },
    (state) => { state.inventarioSede[0].estadoFinanciero = "PAGO"; },
  ];
  for (const cambiar of cambios) {
    const { x, contextosInventario } = seleccionDesdeInventario();
    cambiar(x.state);
    const antes = copy(x.state);
    const response = await x.request(true, { contextosInventario });
    assert.equal(response.status, 409);
    assert.deepEqual(x.state, antes);
    assert.ok(x.calls.every((call) => !call.transaction));
  }
});

test("solicitud desde Inventario valida contextos completos, IDs únicos y correspondencia exacta del lote", async () => {
  const configuraciones = [
    () => ({ contextosInventario: null }),
    () => ({ contextosInventario: {} }),
    () => ({ contextosInventario: [] }),
    (contextos) => ({ contextosInventario: [contextos[0]] }),
    (contextos) => ({ contextosInventario: [contextos[0], contextos[0]] }),
    (contextos) => ({ contextosInventario: [contextos[0], { ...contextos[1], inventarioId: contextos[0].inventarioId }] }),
    (contextos) => ({ contextosInventario: [contextos[0], { ...contextos[1], prestamoId: 999 }] }),
    (contextos) => ({ contextosInventario: [contextos[0], { ...contextos[1], sedeDestinoId: "2" }] }),
    (contextos) => ({ contextosInventario: [contextos[0], { ...contextos[1], costo: "500" }] }),
    (contextos) => ({ contextosInventario: [contextos[0], { ...contextos[1], costo: 0 }] }),
    (contextos) => ({ contextosInventario: contextos, prestamoIds: [1, 1, 2] }),
    (contextos) => ({ contextosInventario: contextos, prestamoIds: ["1", 2] }),
  ];
  for (const configuracion of configuraciones) {
    const { x, contextosInventario } = seleccionDesdeInventario();
    const antes = copy(x.state);
    const response = await x.request(true, configuracion(contextosInventario));
    assert.equal(response.status, 400);
    assert.deepEqual(x.state, antes);
    assert.equal(x.calls.length, 0);
  }
});

for (const batch of [false, true]) {
  test(`cobro iPhone ${batch ? "en lote" : "individual"}: pagar tras la venta actualiza únicamente el préstamo de sede y su caja`, async () => {
    const x = setup({ destinationOnly: true, count: batch ? 2 : 1, iphone: true, needsRequest: true });
    const principal = copy(x.state.inventarioPrincipal);
    assert.equal((await x.request(batch)).status, 200);
    assert.ok(x.state.prestamoSede.every((row) => row.estado === "PAGO_PENDIENTE_APROBACION"));
    assert.ok(x.state.inventarioSede.every((row) => row.deboA === "IPHONE ANGIE"));
    assert.equal((await x.approve(batch)).status, 200);
    assert.ok(x.state.prestamoSede.every((row) => row.estado === "PAGADO"));
    assert.ok(x.state.inventarioSede.every((row) => row.estadoActual === "VENDIDO" && row.estadoFinanciero === "PAGO"));
    assert.equal(x.state.inventarioSede.length, x.loanRows.length, "El inventario de iPhone se conserva aun con destino solo inventario");
    assert.deepEqual(x.state.inventarioPrincipal, principal, "El cobro iPhone no cambia la bodega principal");
    assert.deepEqual(x.state.cajaMovimiento.slice(1).map((row) => [row.tipo, row.sedeId, row.concepto]), [["INGRESO", 99, "INGRESO BODEGA IPHONE"]]);
    assert.match(x.state.cajaMovimiento[1].descripcion, /Bodega iPhone/);
    for (const loan of x.loanRows) assert.ok(x.state.cajaMovimiento[1].descripcion.includes("#" + loan.id));
    assert.deepEqual(x.state.eventosIphone.map(({ tipo, actor }) => [tipo, actor]), [
      ...x.loanRows.map(() => ["SOLICITUD_PAGO_SEDE", "Administrador QA"]),
      ...x.loanRows.map(() => ["PAGO_SEDE", "Administrador QA"]),
    ]);
  });
}

test("el cobro desde Inventario usa el préstamo iPhone original y no crea un egreso al proveedor", async () => {
  const x = setup({ iphone: true, needsRequest: true });
  x.state.inventarioSede[0].costo = 100;
  const principal = copy(x.state.inventarioPrincipal);
  assert.equal((await x.requestFromInventory()).status, 200);
  assert.equal(x.state.prestamoSede.length, 1);
  assert.equal(x.state.prestamoSede[0].montoPago, x.loanRows[0].costo);
  assert.equal(x.state.cajaMovimiento.length, 1);
  assert.deepEqual(x.state.inventarioPrincipal, principal);
});

test("la etiqueta IPHONE ANGIE por sí sola no habilita un cobro iPhone", async () => {
  const x = setup({ iphone: true, needsRequest: true, assigned: false });
  const before = copy(x.state);
  assert.equal((await x.request()).status, 400);
  assert.deepEqual(x.state, before);
});

test("el cobro iPhone cancela solicitudes y aprobaciones si otra operación cambió el préstamo", async () => {
  for (const needsRequest of [true, false]) {
    for (const batch of [true, false]) {
      const x = setup({
        iphone: true, needsRequest, count: batch ? 2 : 1,
        beforeTransaction: (state) => { state.prestamoSede.at(-1).estado = "DEVOLUCION_PENDIENTE"; },
      });
      const response = needsRequest ? await x.request(batch) : await x.approve(batch);
      assert.equal(response.status, 409);
      assert.equal(x.state.eventosIphone.length, 0);
      assert.equal(x.state.movimientoInventario.length, 0);
      assert.equal(x.state.cajaMovimiento.length, 1);
      assert.ok(x.state.inventarioSede.every((row) => row.estadoFinanciero === "DEUDA"));
    }
  }
});

for (const batch of [false, true]) {
  test(`solicitud intersede ${batch ? "por lote" : "individual"}: un equipo vendido conserva deuda hasta aprobación`, async () => {
    const x = setup({ warehouse: false, needsRequest: true, count: batch ? 2 : 1 });
    for (const row of x.state.inventarioSede.filter((item) => item.sedeId === 2)) row.estadoActual = "VENDIDO";
    assert.equal((await x.request(batch)).status, 200);
    assert.ok(x.state.prestamoSede.every((row) => row.estado === "PAGO_PENDIENTE_APROBACION"));
    assert.ok(x.state.inventarioSede.filter((row) => row.sedeId === 2).every((row) => row.estadoFinanciero === "DEUDA"));
    assert.equal(x.state.cajaMovimiento.length, 1);
    assert.equal(x.state.movimientoInventario.length, x.loanRows.length);
    const pending = copy(x.state);
    assert.equal((await x.request(batch)).status, 400);
    assert.deepEqual(x.state, pending);
    assert.equal((await x.approve(batch)).status, 200);
    assert.ok(x.state.inventarioSede.filter((row) => row.sedeId === 2).every(
      (row) => row.estadoActual === "VENDIDO" && row.estadoFinanciero === "PAGO" && row.deboA === null
    ));
  });

  test(`solicitud intersede ${batch ? "por lote" : "individual"}: rechaza una deuda que cambió antes de adquirir el turno de escritura`, async () => {
    for (const changes of [{ estado: "PAGO_PENDIENTE_APROBACION" }, { sedeDestinoId: 3 }, { costo: 1 }]) {
      const x = setup({
        warehouse: false, needsRequest: true, count: batch ? 2 : 1,
        beforeTransaction: (state) => { Object.assign(state.prestamoSede.at(-1), changes); },
      });
      const caja = copy(x.state.movimientoCajaSede);
      const response = await x.request(batch);
      assert.equal(response.status, 409);
      assert.deepEqual(x.state.movimientoCajaSede, caja);
      assert.equal(x.state.movimientoInventario.length, 0);
      assert.equal(x.state.cajaMovimiento.length, 1);
      if (batch) assert.equal(x.state.prestamoSede[0].estado, "APROBADO", "La otra solicitud del lote también se revierte");
    }
  });
}

test("lote iPhone se separa de Finser aunque las sedes sean las mismas; cada uno conserva su cobro", async () => {
  const x = setup({ iphone: true, count: 2 });
  x.state.inventarioSede[0].deboA = "Proveedor IPHONE ANGIE";
  Object.assign(x.state.inventarioSede[1], {
    deboA: "Proveedor FINSER", origen: "PRINCIPAL", inventarioPrincipalId: 2,
  });
  const antes = copy(x.state);
  for (const ids of [[1, 2], [2, 1]]) {
    const response = await x.approve(true, { prestamoIds: ids });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Bodega iPhone.*lote separado/);
    assert.deepEqual(x.state, antes);
  }
  assert.equal((await x.approve(true, { prestamoIds: [1] })).status, 200);
  assert.equal(x.state.eventosIphone.length, 1);
  assert.deepEqual(x.state.inventarioPrincipal, antes.inventarioPrincipal);
  assert.equal((await x.approve(true, { prestamoIds: [2] })).status, 200);
  assert.equal(x.state.eventosIphone.length, 1);
  assert.equal(x.state.inventarioPrincipal[1].estadoCobro, "PAGADO");
  assert.ok(x.state.prestamoSede.every((row) => row.estado === "PAGADO"));
});

test("lote de cobros reales iPhone reconoce Proveedor IPHONE ANGIE y genera un único par de caja", async () => {
  const x = setup({ iphone: true, count: 3 });
  x.state.inventarioSede.forEach((row) => { row.deboA = "Proveedor IPHONE ANGIE"; });
  const principal = copy(x.state.inventarioPrincipal);
  const total = x.loanRows.reduce((sum, row) => sum + row.costo, 0);
  assert.equal((await x.approve(true)).status, 200);
  assert.deepEqual(x.state.cajaMovimiento.slice(1).map((row) => [row.tipo, row.sedeId, row.valor, row.concepto]), [
    ["INGRESO", 99, total, "INGRESO BODEGA IPHONE"], ["EGRESO", 2, total, "PAGO PRESTAMO ENTRE SEDES"],
  ]);
  assert.equal(x.state.eventosIphone.length, 3);
  assert.equal((await x.approve(true)).status, 400);
  assert.equal(x.state.cajaMovimiento.length, 3);
  assert.deepEqual(x.state.inventarioPrincipal, principal);
  assert.ok(x.state.inventarioSede.every((row) => row.estadoFinanciero === "PAGO"));
});

test("fallo en auditoría vinculada iPhone revierte también el crédito de caja iPhone", async () => {
  for (const batch of [false, true]) {
    const x = setup({ iphone: true, count: batch ? 2 : 1, failAudit: true });
    const antes = copy(x.state);
    assert.equal((await x.approve(batch)).status, 500);
    assert.deepEqual(x.state, antes);
  }
});
