import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
function load(path, imports = {}) {
  const source = readFileSync(`${ROOT}${path}`, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", "console", output)(name => {
    assert.ok(name in imports, `Unexpected dependency: ${name}`);
    return imports[name];
  }, loaded, loaded.exports, { error() {} });
  return loaded.exports;
}
class NextResponse extends Response {
  static json(body, options = {}) {
    return new NextResponse(JSON.stringify(body), { ...options, headers: { "Content-Type": "application/json" } });
  }
}
const access = load("lib/access-control.ts");
const financieras = load("lib/ventas-financieras.ts");
const productTypes = load("lib/product-types.ts");
const iva = load("lib/iva.ts");
const { prepararFacturacionVenta } = load("lib/iva-facturacion.ts", { "@/lib/iva": iva });
const utilidadEquipo = load("lib/iva-utilidad-equipo.ts");
const pausaEmision = load("lib/iva-pausa-emision.ts", { "@/lib/iva-utilidad-equipo": utilidadEquipo });
const IMEI = "001234567890123";
const REVISION = "2026-10-10T02:30:00.000Z";
const ADMIN = { id: 7, nombre: "Administrador QA", rolNombre: "ADMIN", perfilTipo: "ADMINISTRADOR", sedeId: 1, sedeNombre: "BODEGA PRINCIPAL" };
const SEDE = { id: 8, nombre: "Sede QA", rolNombre: "SEDE", perfilTipo: "SUPERVISOR_TIENDA", sedeId: 2, sedeNombre: "SEDE 2" };
const clone = value => structuredClone(value);
function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some(condition => matches(row, condition));
    if (key === "AND") return value.every(condition => matches(row, condition));
    if (value && typeof value === "object" && "equals" in value) {
      return String(row[key]).toUpperCase() === String(value.equals).toUpperCase();
    }
    if (value && typeof value === "object" && "not" in value) return row[key] !== value.not;
    return row[key] === value;
  });
}
function databaseProbe() {
  const state = {
    records: [{ id: 61, sedeId: 2, sede: { nombre: "SEDE 2" }, puntoVenta: "SEDE 2", serialImei: IMEI,
      eliminadoEn: null, ventaIdRelacionada: null, estadoVentaRegistro: "PENDIENTE", siigoInvoiceAttempt: 0, updatedAt: new Date(REVISION), referenciaEquipo: "INFINIX QA",
      asesorNombre: "Cerrador del registro", jaladorNombre: "Jalador del registro", plataformaCredito: "PAYJOY",
      creditoAutorizado: 1450583.5, cuotaInicial: 250000.5, medioPago1Tipo: "TRANSFERENCIA", medioPago1Valor: 250000.5,
      medioPago2Tipo: null, medioPago2Valor: null, financierasDetalle: [], telefono: "3001234567", whatsapp: "3007654321" }],
    inventory: [{ id: 81, imei: IMEI, sedeId: 2, sede: { nombre: "SEDE 2" }, referencia: "INFINIX QA", color: "Plata",
      tipoProducto: "TELEFONIA", costo: 1350000.35, estadoActual: "BODEGA", estadoFinanciero: "DEUDA", origen: "PRESTAMO" }],
    fiscales: [], sales: [], movements: [], loans: [], log: [], failMovement: false, onInventoryLock: null, onRecordLock: null,
    billingEnabled: false, invoiceIds: [],
  };
  let queue = Promise.resolve();
  const models = transactional => {
    const find = key => async ({ where = {}, orderBy, select } = {}) => {
      state.log.push(`${transactional ? "tx" : "outside"}:${key}:read`);
      if (key === "inventory" && !transactional) state.lookupInventorySelect = clone(select);
      const rows = state[key].filter(row => matches(row, where));
      if (orderBy?.id === "desc") rows.sort((a, b) => b.id - a.id);
      return clone(rows);
    };
    return {
      registroVendedorVenta: {
        findFirst: async args => (await find("records")(args))[0] || null,
        findMany: find("records"),
        update: async ({ where, data }) => clone(Object.assign(state.records.find(row => matches(row, where)), clone(data))),
        updateMany: async ({ where, data }) => {
          for (const row of state.records.filter(row => matches(row, where))) Object.assign(row, clone(data));
        },
      },
      inventarioSede: {
        findFirst: async args => (await find("inventory")(args))[0] || null,
        findMany: find("inventory"),
        update: async ({ where, data }) => { Object.assign(state.inventory.find(row => matches(row, where)), clone(data)); },
      },
      inventarioPrincipal: { findUnique: async () => null },
      facturaInventarioStandItem: { findUnique: async () => state.stand ?? null },
      prestamoSede: { findFirst: async args => (await find("loans")(args))[0] || null },
      venta: {
        findFirst: async args => (await find("sales")(args))[0] || null,
        create: async ({ data }) => {
          state.log.push("tx:sales:create");
          const row = { id: state.sales.length + 1, ...clone(data) }; state.sales.push(row);
          return { id: row.id, idVenta: row.idVenta };
        },
      },
      movimientoInventario: { create: async ({ data }) => {
        if (state.failMovement) throw Error("QA inventory movement failure");
        state.movements.push(clone(data));
      } },
    };
  };
  const db = {
    ...models(false),
    $executeRaw: async (template, ...values) => {
      const sql = template.join("?");
      if (sql.includes('UPDATE "ConfiguracionSistema"')) state.billingEnabled = values[0];
    },
    $queryRaw: async sql => sql.join("").includes("VentaFiscal") ? [] : [{ valor: state.billingEnabled }],
    $transaction: async (callback, options) => {
      assert.ok(options.timeout >= 10000);
      const previous = queue; let release;
      queue = new Promise(resolve => { release = resolve; }); await previous;
      const before = clone({ fiscales: state.fiscales, records: state.records, inventory: state.inventory, sales: state.sales, movements: state.movements });
      const tx = { ...models(true), $queryRaw: async (template, ...values) => {
        const sql = template.join("?"); state.log.push({ sql, values });
        if (sql.includes("pg_advisory_xact_lock")) {
          assert.match(sql, /hashtextextended\(\?, 0\)/);
          assert.match(values[0], /^venta-imei:\d{15}$/);
        } else if (sql.includes('"InventarioSede"')) {
          assert.match(sql, /FOR UPDATE/); assert.match(values[0], /^\d{15}$/); assert.ok(Number.isInteger(values[1]));
          state.onInventoryLock?.(state);
        } else if (sql.includes('"ConfiguracionSistema"')) {
          assert.match(sql, /FOR SHARE/);
          return [{ valor: state.billingEnabled }];
        } else {
          assert.match(sql, /"RegistroVendedorVenta"/); assert.match(sql, /FOR UPDATE/);
          state.onRecordLock?.(state);
        }
        return [];
      } };
      try { return await callback(tx); } catch (error) { Object.assign(state, before); throw error; } finally { release(); }
    },
  };
  return { db, state };
}
function serverProbe({ user = ADMIN, database = databaseProbe() } = {}) {
  const imports = {
    "@/lib/cash-sede-policy": load("lib/cash-sede-policy.ts"),
    "next/server": { NextResponse },
    "@/app/generated/prisma/client": { Prisma: { JsonNull: null } },
    "@/lib/prisma": { __esModule: true, default: database.db },
    "@/lib/auth": { getSessionUser: async () => user },
    "@/lib/access-control": access,
    "@/lib/venta-eliminacion": {
      // La integración de eliminación tiene sus propios casos transaccionales.
      // Este harness de aprobación falla si se intenta eliminar o consultar un archivo.
      eliminarVenta: async () => assert.fail("La aprobación no debe eliminar una venta"),
      leerVentaArchivada: async () => assert.fail("La aprobación no debe consultar una venta eliminada"),
      VentaEliminacionError: class extends Error {},
    },
    "@/lib/ventas-financieras": financieras,
    "@/lib/ventas-personal": { obtenerCatalogoPersonalVenta: async () => ({ financieras: [
      { id: 1, nombre: "PAYJOY", aplicaIntermediacion: false },
      { id: 2, nombre: "ADDI", aplicaIntermediacion: true, porcentajeIntermediacion: 8 },
    ] }) },
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    "@/lib/siigo": {
      createSiigoInvoiceForRegistro: async ({ id }) => {
        database.state.invoiceIds.push(id);
        return { id: `invoice-${id}`, name: `FV-${id}` };
      },
      getSiigoInvoiceLabel: invoice => invoice.name,
      getSiigoErrorMessage: error => error.message,
      getSiigoErrorStatus: () => 500,
    },
    "@/lib/iva": iva,
    "@/lib/iva-utilidad-equipo": utilidadEquipo,
    "@/lib/iva-pausa-emision": pausaEmision,
    "@/lib/siigo-fiscal": {
      emitirFacturaFiscal: async ({ id }) => {
        database.state.records.find(r => r.id === id).siigoInvoiceAttempt++;
        database.state.invoiceIds.push(id);
        const invoice = { id: "invoice-" + id, name: "FV-" + id };
        database.state.records.find(r => r.id === id).siigoInvoiceId = invoice.id;
        return invoice;
      },
    },
    "@/lib/iva-server": {
      obtenerVentaFiscal: async (_tx, registroId) => database.state.fiscales.find(v => v.registroId === registroId) || null,
      reglaVigente: async (_tx, categoria) => database.state.regla === null ? null :
        { id: 1, categoria, desde: "2027-01-01", tratamiento: "EXCLUIDO", porcentaje: 0,
          codigoSiigo: "001", impuestoSiigoId: null, ...database.state.regla },
      guardarVentaFiscal: async (_tx, venta, sedeId, autor) => {
        if (database.state.errorFiscal) throw Error("QA almacenamiento");
        database.state.fiscales.push(clone({ ...prepararFacturacionVenta(venta), sedeId, autor }));
      },
    },
    "@/lib/iva-compras": {
      costoContableInventario: async (_tx, _id, costo) => database.state.costoContable ?? costo,
    },
    "@/lib/product-types": productTypes,
  };
  imports["@/lib/siigo-sales-billing"] = load("lib/siigo-sales-billing.ts", {
    "@/lib/prisma": imports["@/lib/prisma"],
    "@/lib/vendor-welcome-message": { ensureSystemConfigSchema: async () => {} },
  });
  const route = load("app/api/ventas/route.ts", imports);
  const lookup = load("app/api/ventas/buscar-imei/route.ts", imports);
  const siigo = load("app/api/facturador/siigo/route.ts", imports);
  const payload = { registroVendedorId: 61, serial: IMEI, servicio: "FINANCIERA", descripcion: "INFINIX QA", jalador: "Jalador QA",
    cerrador: "Cerrador QA", ingreso1Base: 100000.25, tipoIngreso1: "EFECTIVO", ingreso2Base: 20000.5, tipoIngreso2: "VOUCHER",
    comision: 10000.1, salida: 5000.2, fin1Nombre: "PAYJOY", fin1Valor: 1450583.5, fin2Nombre: "ADDI", fin2Valor: 100000.25,
    confirmoEfectivoRecibido: true, confirmoTransferenciaValidada: true };
  const request = async (handler, values, method = "POST") => {
    const result = await handler(new Request("http://qa.test/api/ventas", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) }));
    return { status: result.status, body: await result.json() };
  };
  return {
    ...database,
    approve: (values = {}) => request(route.POST, { ...payload, ...values }),
    lookup: (values = {}) => request(lookup.POST, { serial: IMEI, registroVendedorId: 61, ...values }),
    readBilling: siigo.GET,
    updateBilling: (habilitada) => request(siigo.PATCH, { habilitada }, "PATCH"),
    emitInvoice: (values) => request(siigo.POST, values),
  };
}

test("solo las dos ventas registradas despues de reactivar se envian a Siigo", async () => {
  const server = serverProbe();
  const { state } = server;
  const registro = { ...state.records.pop(), numeroFactura: null, siigoInvoiceId: null, siigoCreditNoteId: null, siigoInvoiceError: null };
  const equipo = state.inventory.pop();
  const vender = async (id) => {
    const serial = String(id).padStart(15, "0");
    state.records.push({ ...registro, id, serialImei: serial });
    state.inventory.push({ ...equipo, id, imei: serial });
    const result = await server.approve({ registroVendedorId: id, serial });
    assert.equal(result.status, 200, JSON.stringify(result.body));
  };

  assert.equal((await server.updateBilling(true)).status, 200);
  assert.equal((await server.updateBilling(false)).status, 200);
  for (let id = 1; id <= 50; id++) await vender(id);
  assert.deepEqual(state.invoiceIds, []);
  assert.ok(state.records.every(row => row.siigoOmitidaPorPausa && row.ventaIdRelacionada));
  assert.equal((await server.emitInvoice({ id: 1 })).status, 409);
  assert.equal((await server.emitInvoice({ modo: "FACTURAR_PENDIENTES" })).status, 409);

  assert.equal((await server.updateBilling(true)).status, 200);
  assert.deepEqual(await (await server.readBilling()).json(), { facturacionSiigoHabilitada: true });
  await vender(51);
  await vender(52);
  const lote = await server.emitInvoice({ modo: "FACTURAR_PENDIENTES" });
  assert.equal(lote.status, 200);
  assert.equal(lote.body.resumen.procesadas, 0);
  assert.deepEqual(state.invoiceIds, [51, 52]);
  assert.equal(state.records.filter(row => row.siigoOmitidaPorPausa && !row.siigoInvoiceId).length, 50);
  assert.equal(state.sales.length, 52);
});

test("auditoria puede consultar la pausa y solo el administrador central puede cambiarla", async () => {
  const auditor = serverProbe({ user: { ...ADMIN, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" } });
  assert.equal((await auditor.readBilling()).status, 200);
  assert.equal((await auditor.updateBilling(true)).status, 403);
  assert.equal(auditor.state.billingEnabled, false);
  const admin = serverProbe();
  assert.equal((await admin.updateBilling("true")).status, 400);
});

test("una tercera inicial que no cabe en los cobros exige conciliación antes de facturar", async () => {
  const server = serverProbe();
  server.state.records[0].financierasDetalle = [{ cuotaInicial: 100000 }, { cuotaInicial: 0 }, { cuotaInicial: 100000 }];
  const result = await server.approve({});
  assert.equal(result.status, 409);
  assert.match(result.body.error, /inicial adicional/);
  assert.equal(server.state.sales.length, 0);
  assert.equal(server.state.invoiceIds.length, 0);
});

test("server recalculates the voucher, finance, commission and cash amounts using current inventory cost", async () => {
  const server = serverProbe();
  const result = await server.approve({ costoEquipo: 1, utilidad: 999999999, cajaOficina: 999999999 });
  assert.equal(result.status, 200); assert.equal(result.body.ok, true);
  const sale = server.state.sales[0];
  assert.equal(sale.serial, IMEI); assert.equal(sale.sedeId, 2); assert.equal(sale.inventarioSedeId, 81);
  assert.equal(sale.primerValor, 100000.25); assert.equal(sale.segundoValor, 19000.47);
  assert.ok(Math.abs(sale.ingreso - 119000.72) < 0.00001);
  // Comisión voucher $1.000,025 redondeada a $1.000,03 para el libro fiscal.
  assert.equal(server.state.fiscales[0].comisionMedios, 1000.03);
  assert.equal(sale.segundoValor + server.state.fiscales[0].comisionMedios, 20000.5);
  assert.ok(Math.abs(sale.utilidad - 296583.80) < 0.00001);
  assert.ok(Math.abs(sale.cajaOficina - 104000.42) < 0.00001);
  assert.equal(sale.financierasDetalle.length, 2); assert.equal(sale.addi, 100000.25);
  assert.equal(sale.financierasDetalle[1].valorNeto, 92000.23);
  assert.equal(server.state.inventory[0].estadoActual, "VENDIDO"); assert.equal(server.state.movements.length, 1);
  assert.equal(server.state.records[0].ventaIdRelacionada, sale.id);
  assert.equal(server.state.records[0].estadoVentaRegistro, "CONVERTIDO_EN_VENTA");
  assert.ok(!server.state.log.some(entry => typeof entry === "string" && entry.startsWith("outside:")), "approval preconditions must be read inside the locked transaction");
  const log = server.state.log;
  assert.ok(log.findIndex(entry => entry.sql?.includes('"RegistroVendedorVenta"')) < log.indexOf("tx:records:read"));
  assert.ok(log.findIndex(entry => entry.sql?.includes('"InventarioSede"')) < log.indexOf("tx:inventory:read"));
});

test("a retry and simultaneous approval create only one sale, one movement and one conversion", async () => {
  const server = serverProbe();
  const concurrent = await Promise.all([server.approve(), server.approve()]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 409]);
  assert.equal((await server.approve()).status, 409);
  assert.equal(server.state.sales.length, 1); assert.equal(server.state.movements.length, 1);
});

test("different records cannot sell the same IMEI twice, even with duplicate historical stock in another sede", async () => {
  const server = serverProbe();
  server.state.records.push({ ...clone(server.state.records[0]), id: 62, sedeId: 3 });
  server.state.inventory.push({ ...clone(server.state.inventory[0]), id: 82, sedeId: 3 });
  const results = await Promise.all([server.approve(), server.approve({ registroVendedorId: 62 })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal(server.state.sales.length, 1); assert.equal(server.state.movements.length, 1);
  assert.equal(server.state.records.filter(record => record.ventaIdRelacionada).length, 1);
});

test("the same record cannot be approved twice using two different admin-selected IMEIs", async () => {
  const server = serverProbe(); const second = "101234567890123";
  server.state.inventory.push({ ...clone(server.state.inventory[0]), id: 82, imei: second });
  const results = await Promise.all([server.approve(), server.approve({ serial: second })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal(server.state.sales.length, 1); assert.equal(server.state.movements.length, 1);
  const locks = server.state.log.filter(entry => entry.sql?.includes('"RegistroVendedorVenta"'));
  assert.equal(locks.length, 2); assert.deepEqual(locks.map(entry => entry.values), [[61], [61]]);
});

test("a matching record revision and expected cost approve normally, while malformed concurrency metadata is rejected", async () => {
  const valid = serverProbe();
  assert.equal((await valid.approve({ registroRevision: REVISION, costoEquipoEsperado: 1350000.35 })).status, 200);
  for (const registroRevision of [null, 1, "", "wrong", "2026-10-10T02:30:00Z", "2026-02-31T02:30:00.000Z"]) {
    const server = serverProbe(); assert.equal((await server.approve({ registroRevision })).status, 400);
    assert.equal(server.state.sales.length, 0); assert.equal(server.state.log.length, 0);
  }
  for (const costoEquipoEsperado of [null, true, "", -1, "Infinity", "wrong"]) {
    const server = serverProbe(); assert.equal((await server.approve({ costoEquipoEsperado })).status, 400);
    assert.equal(server.state.sales.length, 0); assert.equal(server.state.log.length, 0);
  }
});

test("record changes are detected under the record lock for admin and sede without overwriting or approving the draft", async () => {
  for (const user of [ADMIN, SEDE]) {
    const server = serverProbe({ user });
    server.state.onRecordLock = state => {
      state.records[0].updatedAt = new Date("2026-10-10T02:31:00.000Z");
      state.records[0].medioPago1Valor = 500000;
    };
    const changed = await server.approve({ registroRevision: REVISION });
    assert.equal(changed.status, 409); assert.equal(changed.body.code, "REGISTRO_CAMBIO");
    assert.equal(server.state.sales.length, 0); assert.equal(server.state.movements.length, 0);
    assert.equal(server.state.inventory[0].estadoActual, "BODEGA"); assert.equal(server.state.records[0].ventaIdRelacionada, null);
  }
});

test("cost changes between lookup and the locked approval are rejected atomically without accounting effects", async () => {
  const server = serverProbe();
  server.state.onInventoryLock = state => { state.inventory[0].costo = 1450000.35; };
  const changed = await server.approve({ registroRevision: REVISION, costoEquipoEsperado: 1350000.35 });
  assert.equal(changed.status, 409); assert.equal(changed.body.code, "COSTO_CAMBIO");
  assert.equal(server.state.sales.length, 0); assert.equal(server.state.movements.length, 0);
  assert.equal(server.state.inventory[0].estadoActual, "BODEGA"); assert.equal(server.state.records[0].ventaIdRelacionada, null);
  server.state.onInventoryLock = null;
  assert.equal((await server.approve({ registroRevision: REVISION, costoEquipoEsperado: 1450000.35 })).status, 200);
  assert.equal(server.state.sales.length, 1); assert.equal(server.state.movements.length, 1);
});

test("a failed movement rolls back the sale, stock and record, then permits a single successful retry", async () => {
  const server = serverProbe(); server.state.failMovement = true;
  assert.equal((await server.approve()).status, 500);
  assert.equal(server.state.sales.length, 0); assert.equal(server.state.movements.length, 0);
  assert.equal(server.state.inventory[0].estadoActual, "BODEGA"); assert.equal(server.state.records[0].ventaIdRelacionada, null);
  server.state.failMovement = false; assert.equal((await server.approve()).status, 200);
  assert.equal(server.state.sales.length, 1); assert.equal(server.state.movements.length, 1);
});

test("sale approval rejects numeric, malformed, truncated and scientific-notation IMEIs without repairing them", async () => {
  for (const serial of [123456789012345, "00123456789012", "0012345678901234", "00A234567890123", "1.23456789012345e14", null]) {
    const server = serverProbe();
    assert.equal((await server.approve({ serial })).status, 400, String(serial));
    assert.equal(server.state.sales.length, 0); assert.equal(server.state.log.length, 0);
  }
});

test("server rejects invalid money and missing receipt confirmations", async () => {
  for (const values of [{ ingreso1Base: -1 }, { ingreso1Base: "" }, { ingreso1Base: null }, { ingreso1Base: "invalid" }, { ingreso2Base: -1 }, { ingreso2Base: 10, tipoIngreso2: "" },
    { comision: -1 }, { salida: "Infinity" }, { fin1Valor: -1 }, { fin1Nombre: "", fin1Valor: 100 }, { confirmoEfectivoRecibido: false },
    { ingreso1Base: 10, tipoIngreso1: "TRANSFERENCIA", confirmoTransferenciaValidada: false }]) {
    const server = serverProbe(); assert.equal((await server.approve(values)).status, 400, JSON.stringify(values));
    assert.equal(server.state.sales.length, 0); assert.equal(server.state.movements.length, 0);
  }
  const zero = serverProbe(); assert.equal((await zero.approve({ ingreso1Base: 0 })).status, 200);
  const missing = serverProbe({ user: SEDE });
  Object.assign(missing.state.records[0], { medioPago1Valor: null, cuotaInicial: null });
  assert.equal((await missing.approve({ ingreso1Base: 999999 })).status, 400);
});

test("sede permissions and readonly financial values are enforced by the server, including every registered financiera", async () => {
  const server = serverProbe({ user: SEDE });
  const all = ["PAYJOY", "ADDI", "SISTECREDITO", "ALCANOS", "FINSER PAY"].map((name, index) => ({ plataformaCredito: name, creditoAutorizado: 100000.25 + index }));
  server.state.records[0].financierasDetalle = all;
  const result = await server.approve({ servicio: "CONTADO", descripcion: "Alterado", cerrador: "Otro cerrador", ingreso1Base: 999999,
    tipoIngreso1: "EFECTIVO", fin1Valor: 999999, financierasDetalle: [{ nombre: "ADDI", valor: 1 }] });
  assert.equal(result.status, 200);
  const sale = server.state.sales[0];
  assert.equal(sale.servicio, "FINANCIERA"); assert.equal(sale.descripcion, "INFINIX QA"); assert.equal(sale.cerrador, "Cerrador del registro");
  assert.equal(sale.ingreso, 250000.5); assert.equal(sale.primerValor, 250000.5); assert.equal(sale.ingreso1, "TRANSFERENCIA");
  assert.equal(sale.financierasDetalle.length, 5); assert.equal(sale.financierasDetalle[4].nombre, "FINSER PAY");
  assert.equal(sale.financierasDetalle[4].valorBruto, 100004.25); assert.ok(Math.abs(sale.cajaOficina + 15000.3) < 0.00001);
  const denied = serverProbe({ user: { ...SEDE, sedeId: 3, sedeNombre: "SEDE 3" } });
  assert.equal((await denied.approve()).status, 409); assert.equal(denied.state.sales.length, 0);
  const vendedor = serverProbe({ user: { ...SEDE, perfilTipo: "VENDEDOR" } });
  assert.equal((await vendedor.approve()).status, 403); assert.equal(vendedor.state.log.length, 0);
  assert.equal((await serverProbe({ user: null }).approve()).status, 401);
});

test("admin array payload preserves all financieras instead of silently limiting them to four", async () => {
  const server = serverProbe();
  const all = ["PAYJOY", "ADDI", "SISTECREDITO", "ALCANOS", "FINSER PAY"].map((nombre, index) => ({ nombre, valor: 100000.25 + index }));
  assert.equal((await server.approve({ financierasDetalle: all })).status, 200);
  assert.equal(server.state.sales[0].financierasDetalle.length, 5);
  assert.equal(server.state.sales[0].financierasDetalle[4].valorBruto, 100004.25);
});

test("one registered financiera and an explicitly zero initial remain valid; contado still excludes hidden financieras", async () => {
  const one = serverProbe({ user: SEDE });
  Object.assign(one.state.records[0], { cuotaInicial: 0, medioPago1Valor: 0 });
  assert.equal((await one.approve()).status, 200);
  assert.equal(one.state.sales[0].financierasDetalle.length, 1);
  assert.equal(one.state.sales[0].ingreso, 0); assert.equal(one.state.sales[0].payjoy, 1450583.5);
  const contado = serverProbe();
  assert.equal((await contado.approve({ servicio: "CONTADO", fin1Valor: 999999999 })).status, 200);
  assert.equal(contado.state.sales[0].financierasDetalle, null); assert.equal(contado.state.sales[0].payjoy, null);
  assert.ok(Math.abs(contado.state.sales[0].utilidad + 1245999.93) < 0.00001);
});

test("current record and availability are revalidated after locks; cancelled, sold, missing and return-pending stock cannot be approved", async () => {
  const cases = [
    state => { state.records[0].estadoVentaRegistro = "CANCELADO"; },
    state => { state.records[0].eliminadoEn = new Date(); },
    state => { state.inventory[0].estadoActual = "VENDIDO"; },
    state => { state.inventory[0].sedeId = 3; },
    state => { state.loans.push({ id: 1, imei: IMEI, estado: "DEVOLUCION_PENDIENTE" }); },
    state => { state.stand = { facturaId: 18 }; },
    state => { state.sales.push({ id: 1, serial: IMEI }); },
  ];
  for (const arrange of cases) {
    const server = serverProbe(); arrange(server.state);
    const before = server.state.sales.length;
    const result = await server.approve(); assert.ok([400, 404, 409].includes(result.status));
    assert.equal(server.state.sales.length, before); assert.equal(server.state.movements.length, 0);
  }
  const moved = serverProbe(); moved.state.onInventoryLock = state => { state.inventory[0].estadoActual = "TRASLADO"; };
  assert.equal((await moved.approve()).status, 400); assert.equal(moved.state.sales.length, 0);
  const cost = serverProbe(); cost.state.onInventoryLock = state => { state.inventory[0].costo += 100000; };
  assert.equal((await cost.approve()).status, 200); assert.ok(Math.abs(cost.state.sales[0].utilidad - 196583.80) < 0.00001);
});

test("lookup reports actual sede, full IMEI and telephone and refuses closed, return-pending and previously sold records", async () => {
  const server = serverProbe();
  const found = await server.lookup(); assert.equal(found.status, 200);
  assert.equal(found.body.imei, IMEI); assert.equal(found.body.sedeId, 2); assert.equal(found.body.sedeNombre, "SEDE 2");
  assert.equal(found.body.estadoActual, "BODEGA"); assert.equal(found.body.registroVenta.telefono, "3001234567");
  assert.equal(found.body.registroVenta.updatedAt, REVISION);
  for (const arrange of [state => { state.records[0].estadoVentaRegistro = "CANCELADO"; },
    state => { state.records[0].ventaIdRelacionada = 1; }, state => { state.loans.push({ id: 1, imei: IMEI, estado: "DEVOLUCION_PENDIENTE" }); },
    state => { state.sales.push({ id: 1, serial: IMEI }); }]) {
    const blocked = serverProbe(); arrange(blocked.state); assert.ok([400, 409].includes((await blocked.lookup()).status));
  }
  assert.equal((await server.lookup({ serial: 123456789012345 })).status, 400);
  const foreign = serverProbe({ user: { ...SEDE, sedeId: 3, sedeNombre: "SEDE 3" } });
  assert.equal((await foreign.lookup()).status, 409);
  const undisclosed = await foreign.lookup({ registroVendedorId: null });
  assert.equal(undisclosed.status, 404); assert.equal(undisclosed.body.costo, undefined);
});

test("buscar IMEI clasifica iPhone con la referencia y el origen del inventario sin aceptar los datos del cliente", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-02-01T04:59:59.999Z") });
  for (const [referencia, origen, tipoProducto, esIphone] of [
    ["IPHONE13 128GB USADO", "TRASLADO", "TELEFONIA", true],
    ["13 PRO MAX", "BODEGA_IPHONE", "TELEFONIA", true],
    ["16 PRO MAX DE EXHIBICION", "PRESTAMO", "TELEFONIA", true],
    ["SAMSUNG A37", "PRINCIPAL", "TELEFONIA", false],
    ["SAMSUNG A37", "BODEGA_IPHONE", "TELEFONIA", false],
    ["FUNDA IPHONE 13", "BODEGA_IPHONE", "TELEFONIA", false],
    ["APPLE IPAD PRO", "BODEGA_IPHONE", "TELEFONIA", false],
    ["IPHONE 13", "BODEGA_IPHONE", "ELECTRODOMESTICO", false],
  ]) {
    const server = serverProbe();
    Object.assign(server.state.inventory[0], { referencia, origen, tipoProducto });
    server.state.records[0].referenciaEquipo = esIphone ? "SAMSUNG A37" : "IPHONE 13";
    const antes = clone({ records: server.state.records, inventory: server.state.inventory });
    const result = await server.lookup({ referencia: esIphone ? "SAMSUNG A37" : "IPHONE 13", esIphone: !esIphone });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.esIphone, esIphone, referencia);
    assert.equal(result.body.fecha, "2027-01-31");
    assert.equal(result.body.origen, "SEDE_ACTUAL");
    assert.equal(server.state.lookupInventorySelect.origen, true);
    assert.equal(server.state.lookupInventorySelect.tipoProducto, true);
    assert.equal(server.state.lookupInventorySelect.referencia, true);
    assert.deepEqual({ records: server.state.records, inventory: server.state.inventory }, antes);
    assert.equal(server.state.sales.length, 0);
    assert.equal(server.state.fiscales.length, 0);
    assert.equal(server.state.movements.length, 0);
  }
});

test("la aprobación iPhone conserva utilidad y proyección fiscal pero pausa la emisión aunque ADMIN edite la descripción", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-18T17:00:00Z") });
  const server = serverProbe();
  server.state.regla = { tratamiento: "GRAVADO", porcentaje: 19, impuestoSiigoId: 7 };
  server.state.billingEnabled = true;
  Object.assign(server.state.inventory[0], { referencia: "IPHONE 13 128GB", costo: 785000, origen: "TRASLADO" });
  const obsoleto = await server.approve({ ingreso1Base: 100000, ingreso2Base: 0,
    financierasDetalle: [{ nombre: "PAYJOY", valor: 1000000 }], precioFinal: 1100000,
    comision: 10000, salida: 5000, esIphoneEsperado: false });
  assert.equal(obsoleto.status, 409);
  assert.equal(obsoleto.body.code, "COSTO_CAMBIO");
  assert.equal(server.state.sales.length, 0);
  const result = await server.approve({ descripcion: "NOTE 17 editado", ingreso1Base: 100000, ingreso2Base: 0,
    financierasDetalle: [{ nombre: "PAYJOY", valor: 1000000 }], precioFinal: 1100000,
    comision: 10000, salida: 5000, esIphone: false, esIphoneEsperado: true });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const [fiscal] = server.state.fiscales;
  assert.equal(server.state.sales[0].utilidad, 300000);
  assert.equal(fiscal.utilidad, 300000);
  assert.deepEqual(fiscal.ajusteUtilidad, { motivo: "IPHONE", ivaOmitido: 175630.25, utilidadSinExcepcion: 124369.75 });
  assert.deepEqual([fiscal.total, fiscal.neto, fiscal.iva], [1100000, 924369.75, 175630.25]);
  assert.equal(fiscal.lineas[0].descripcion, "NOTE 17 editado");
  assert.deepEqual([fiscal.facturacion.total, fiscal.facturacion.neto, fiscal.facturacion.iva],
    [1000000, 840336.13, 159663.87]);
  assert.equal(fiscal.facturacion.pendienteInicial.total, 100000);
  assert.match(fiscal.pausaFacturacion, /iPhone/i);
  assert.match(result.body.mensaje, /en pausa/);
  assert.equal(result.body.siigo, undefined);
  assert.equal(server.state.sales[0].cajaOficina, 85000);
  assert.deepEqual(server.state.invoiceIds, []);
  assert.equal(server.state.records[0].siigoInvoiceAttempt, 0);
  const manual = await server.emitInvoice({ id: 61 });
  assert.equal(manual.status, 409);
  assert.match(manual.body.error, /iPhone/i);
  const lote = await server.emitInvoice({ modo: "FACTURAR_PENDIENTES" });
  assert.equal(lote.status, 200);
  assert.equal(lote.body.resumen.emitidas, 0);
  assert.deepEqual(server.state.invoiceIds, []);
  assert.equal(server.state.records[0].siigoInvoiceAttempt, 0);
});

test("contado omite IVA solo de utilidad y sigue en pausa con caja e IVA fiscal documentados", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-18T17:00:00Z") });
  const server = serverProbe();
  server.state.regla = { tratamiento: "GRAVADO", porcentaje: 19, impuestoSiigoId: 7 };
  server.state.billingEnabled = true;
  server.state.inventory[0].costo = 785000;
  const result = await server.approve({ servicio: "CONTADO", ingreso1Base: 1100000, ingreso2Base: 0,
    financierasDetalle: [{ nombre: "PAYJOY", valor: 9999999 }], precioFinal: 1100000, comision: 10000, salida: 5000 });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const [fiscal] = server.state.fiscales;
  assert.deepEqual([fiscal.total, fiscal.neto, fiscal.iva, fiscal.utilidad], [1100000, 924369.75, 175630.25, 300000]);
  assert.equal(fiscal.ajusteUtilidad.motivo, "CONTADO");
  assert.deepEqual([fiscal.facturacion.total, fiscal.facturacion.neto, fiscal.facturacion.iva],
    [1100000, 924369.75, 175630.25]);
  assert.equal(fiscal.facturacion.pendienteInicial.total, 0);
  assert.match(fiscal.pausaFacturacion, /contado/);
  assert.equal(server.state.sales[0].cajaOficina, 1085000);
  assert.equal(server.state.sales[0].financierasDetalle, null);
  assert.deepEqual(server.state.invoiceIds, []);
  assert.equal(server.state.records[0].siigoInvoiceAttempt, 0);
});

test("un financiado mixto superior al tope descuenta el IVA de toda la venta sin emitir factura", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-18T17:00:00Z") });
  const server = serverProbe();
  server.state.regla = { tratamiento: "GRAVADO", porcentaje: 19, impuestoSiigoId: 7 };
  server.state.billingEnabled = true;
  server.state.inventory[0].costo = 785000;
  const result = await server.approve({ ingreso1Base: 100000, ingreso2Base: 100000, tipoIngreso2: "TRANSFERENCIA",
    financierasDetalle: [{ nombre: "PAYJOY", valor: 2800000 }], precioFinal: 3000000,
    comision: 10000, salida: 5000, esIphone: true });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const [fiscal] = server.state.fiscales;
  assert.deepEqual([fiscal.total, fiscal.neto, fiscal.iva, fiscal.utilidad], [3000000, 2521008.40, 478991.60, 1721008.40]);
  assert.equal(fiscal.ajusteUtilidad, undefined);
  assert.equal(fiscal.contado, false);
  assert.equal(fiscal.comisionFinanciera, 0);
  assert.equal(fiscal.facturacion.total, 2800000);
  assert.equal(fiscal.facturacion.pendienteInicial.total, 200000);
  assert.match(fiscal.pausaFacturacion, /2\.500\.000/);
  assert.equal(server.state.sales[0].cajaOficina, 85000);
  assert.deepEqual(server.state.invoiceIds, []);
  assert.equal(server.state.records[0].siigoInvoiceAttempt, 0);
});

test("IVA en venta de varias financieras conserva el precio aprobado y separa caja, costo y comisión", async () => {
  const server = serverProbe();
  const {state} = server;
  state.regla = { tratamiento: "GRAVADO", porcentaje: 19, impuestoSiigoId: 7 };
  state.costoContable = 1100000;
  const payload = { ingreso1Base: 200000, ingreso2Base: 100000, fin1Valor: 1000000, fin2Valor: 400000,
    comision: 10000, salida: 5000, precioFinal: 1700000, reglaId: 1 };
  const mismatch = await server.approve({ ...payload, precioFinal: 1600000 });
  assert.equal(mismatch.status, 400);
  assert.equal((await server.approve({ ...payload, reglaId: 2 })).status, 409);
  assert.equal((await server.approve({ ...payload, registroVendedorId: null })).status, 409);
  assert.equal(state.sales.length, 0);
  const result = await server.approve(payload);
  assert.equal(result.status, 200);
  assert.equal(state.fiscales.length, 1);
  const [f] = state.fiscales;
  assert.equal(f.iva, 271428.57);
  assert.equal(f.neto, 1428571.43);
  assert.equal(f.total, 1700000);
  assert.equal(f.comisionMedios, 5000);
  assert.equal(f.comisionFinanciera, 32000);
  assert.equal(f.utilidad, 276571.43);
  assert.equal(f.costoBruto, 1350000.35);
  assert.equal(f.costoContable, 1100000);
  assert.equal(f.serial, IMEI);
  assert.equal(f.lineas.length, 1);
  assert.equal(state.sales[0].utilidad, f.utilidad);
  assert.equal(state.sales[0].cajaOficina, 280000);
  assert.equal(state.sales[0].ingreso, 295000);
});

test("la pausa se decide en el servidor por el total con IVA y por el crédito efectivamente aplicado", async () => {
  for (const [precioFinal, contado, bloqueada] of [
    [2000000, false, false], [2000000.01, false, false], [2500000, false, false], [2500000.01, false, true],
    [1700000, true, true], [2100000, true, true], [2500001, true, true],
  ]) {
    const server = serverProbe();
    const {state} = server;
    state.regla = { tratamiento: "GRAVADO", porcentaje: 19, impuestoSiigoId: 7 };
    state.billingEnabled = true;
    const result = await server.approve({ precioFinal, servicio: contado ? "CONTADO" : "FINANCIERA",
      ingreso1Base: contado ? precioFinal - 100000 : 100000, tipoIngreso1: "TRANSFERENCIA",
      ingreso2Base: 100000, tipoIngreso2: "VOUCHER",
      fin1Valor: contado ? 999 : precioFinal - 300000, fin2Valor: 100000,
      pausaFacturacion: null, contado: false, total: 1 });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(state.sales.length, 1);
    assert.equal(state.movements.length, 1);
    assert.equal(state.inventory[0].estadoActual, "VENDIDO");
    const [fiscal] = state.fiscales;
    assert.equal(fiscal.total, precioFinal);
    assert.equal(fiscal.contado, contado);
    assert.equal(fiscal.iva, Math.round(precioFinal * 19 / 119 * 100) / 100);
    assert.equal(state.records[0].siigoOmitidaPorPausa, false);
    assert.equal(!!fiscal.pausaFacturacion, bloqueada);
    if (bloqueada) {
      if (contado) assert.match(fiscal.pausaFacturacion, /contado/);
      if (precioFinal > 2500000) assert.match(fiscal.pausaFacturacion, /2\.500\.000/);
      assert.match(result.body.mensaje, /en pausa/);
      assert.equal(result.body.siigo, undefined);
      assert.equal((await server.emitInvoice({ id: 61 })).status, 409);
      assert.equal((await server.updateBilling(false)).status, 200);
      assert.equal((await server.updateBilling(true)).status, 200);
      assert.equal((await server.emitInvoice({ id: 61 })).status, 409);
    }
    assert.deepEqual(state.invoiceIds, bloqueada ? [] : [61]);
  }
});

test("ausencia de regla o error fiscal revierte toda la aprobación", async () => {
  const server = serverProbe();
  server.state.regla = null;
  assert.equal((await server.approve()).status, 409);
  server.state.regla = {};
  server.state.errorFiscal = true;
  assert.equal((await server.approve()).status, 500);
  assert.equal(server.state.sales.length, 0);
  assert.equal(server.state.movements.length, 0);
  assert.equal(server.state.inventory[0].estadoActual, "BODEGA");
});
