import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { createFixture, administrator, supervisor, historicalDescription, longDescription, syntheticRecords } from "./helpers/cierre-dia-fixture.mjs";

const request = (params = {}) => new Request(`https://qa.invalid/api/caja/cierre-dia?${new URLSearchParams({ fecha: "2026-10-29", sedeId: "6", vista: "tabla", formato: "excel", ...params })}`);
async function workbook(fixture, params) {
  const response = await fixture.GET(request(params));
  assert.equal(response.status, 200, JSON.stringify(fixture.errors));
  assert.match(response.headers.get("content-type"), /spreadsheetml/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(await response.arrayBuffer()));
  const sheet = book.getWorksheet("Movimientos de caja");
  assert.ok(sheet, "el detalle de caja debe estar en la hoja anunciada");
  const rows = [];
  sheet.eachRow((row) => {
    if (/^(?:#\d+|GC-\d+)(?:\b|$)/.test(String(row.getCell(1).value))) rows.push(row);
  });
  return { response, book, sheet, rows };
}
const reference = (row) => String(row.getCell(1).value).match(/^#?((?:GC-)?\d+)/)?.[1];
const byId = (rows, id) => rows.find((row) => reference(row) === String(id));
const metric = (sheet, label) => {
  let value;
  sheet.eachRow((row) => row.eachCell((cell, column) => {
    const nextValue = row.getCell(column + 1).value;
    if (cell.value === label && typeof nextValue === "number") value = nextValue;
  }));
  return value;
};

test("Excel conserva destinatario e IMEI históricos, referencia y fecha Bogotá desde SELECT real", async () => {
  const fixture = createFixture();
  const { response, rows } = await workbook(fixture);
  assert.match(response.headers.get("content-disposition"), /cierre-2026-10-29-sede-6.xlsx/);
  const row = byId(rows, 101);
  assert.ok(row);
  assert.equal(row.getCell(3).value, "EGRESO");
  assert.ok(String(row.getCell(4).value).includes(historicalDescription));
  assert.equal(row.getCell(5).value, "SEDE 6 QA");
  assert.equal(row.getCell(6).value, 1250000);
  const date = row.getCell(2).value;
  if (date instanceof Date) assert.equal(date.toISOString(), "2026-10-29T19:17:39.000Z");
  else assert.match(String(date), /29\/10\/2026.*19:17/);
  const query = fixture.calls.find((call) => call.table === "cajaMovimiento" && call.method === "findMany");
  for (const field of ["id", "createdAt", "descripcion"]) assert.equal(query.select[field], true);
});

test("detalle ausente no inventa acreedor; texto largo y gasto cartera conservan todo su contenido", async () => {
  const { rows } = await workbook(createFixture());
  assert.match(String(byId(rows, 103).getCell(4).value), /Sin detalle registrado/i);
  const fullDetail = rows.filter((row) => reference(row) === "104").map((row) => row.getCell(4).value).join(" ").replace(/\s+/g, " ");
  assert.ok(fullDetail.includes(longDescription));
  const expense = byId(rows, "GC-201");
  assert.ok(expense);
  assert.match(String(expense.getCell(4).value), /Gestión de cartera QA/);
  assert.equal(expense.getCell(6).value, 15000);
});

test("agregar detalle no altera valores, totales diarios ni ventas del Excel", async () => {
  const { book, rows } = await workbook(createFixture());
  assert.equal(new Set(rows.map(reference)).size, 7);
  const ingresos = rows.filter((row) => row.getCell(3).value === "INGRESO").reduce((sum, row) => sum + Number(row.getCell(6).value || 0), 0);
  const egresos = rows.filter((row) => row.getCell(3).value === "EGRESO").reduce((sum, row) => sum + Number(row.getCell(6).value || 0), 0);
  assert.equal(ingresos, 260000);
  assert.equal(egresos, 2070000);
  const summary = book.getWorksheet("Cierre del dia");
  assert.equal(summary.getCell(4, 3).value, "Cierre con ventas, financieras y caja.");
  assert.doesNotMatch(JSON.stringify(summary.getSheetValues()), /antes de notas crédito/i);
  assert.equal(metric(summary, "INGRESOS CAJA"), ingresos);
  assert.equal(metric(summary, "EGRESOS CAJA"), egresos);
  assert.equal(metric(summary, "NETO CAJA DIA"), ingresos - egresos);
  assert.equal(metric(summary, "VENTAS"), 1);
  assert.equal(metric(summary, "INGRESOS"), 460000);
  assert.match(JSON.stringify(summary.getSheetValues()), /VENTA-QA-301/);
});

test("periodo día respeta límites de Bogotá y alcance global o por sede", async () => {
  const own = await workbook(createFixture());
  const ownIds = own.rows.map(reference);
  for (const id of ["101", "108", "109"]) assert.ok(ownIds.includes(id));
  for (const id of ["105", "106", "107"]) assert.ok(!ownIds.includes(id));
  const all = await workbook(createFixture(), { sedeId: "" });
  assert.ok(byId(all.rows, 105));
  const month = await workbook(createFixture(), { mes: "2026-10" });
  assert.ok(byId(month.rows, 106));
  assert.ok(byId(month.rows, 107));
  const range = await workbook(createFixture(), { fechaInicio: "2026-10-28", fechaFin: "2026-10-29" });
  assert.ok(byId(range.rows, 106));
  assert.ok(!byId(range.rows, 107));
});

test("supervisor no amplía su sede al manipular filtros; sólo roles ADMIN/AUDITOR ven consolidado", async () => {
  for (const user of [supervisor, { ...supervisor, perfilTipo: "ADMINISTRADOR" }]) {
    const fixture = createFixture({ user });
    const { rows } = await workbook(fixture, { sedeId: "8" });
    assert.ok(byId(rows, 101));
    assert.ok(!byId(rows, 105));
    for (const call of fixture.calls.filter((call) => call.table !== "sede")) assert.equal(call.where.sedeId, 6);
  }
  const auditor = createFixture({ user: { ...administrator, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" } });
  assert.ok(byId((await workbook(auditor, { sedeId: "8" })).rows, 105));
});

test("rechaza sesión ausente y perfiles sin permiso antes de consultar la base", async () => {
  for (const user of [null, ...["VENDEDOR", "APOYO_OPERATIVO", "FACTURADOR"].map((perfilTipo) => ({ ...administrator, perfilTipo }))]) {
    const fixture = createFixture({ user });
    const response = await fixture.GET(request());
    assert.equal(response.status, user ? 403 : 401);
    assert.deepEqual(fixture.calls, []);
  }
});

test("ambas vistas PDF generan un archivo real con destinatario, IMEI y final del detalle largo", async () => {
  for (const vista of ["tabla", "resumen"]) {
    const fixture = createFixture();
    const response = await fixture.GET(request({ vista, formato: "pdf" }));
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    assert.equal(response.headers.get("content-type"), "application/pdf");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    const text = fixture.pdfText.join(" ").replace(/\s+/g, " ");
    assert.ok(fixture.pdfText.some((label, index) => label === "UTILIDAD" && fixture.pdfText[index + 1] === "$ " + (30000).toLocaleString("es-CO")), vista);
    assert.doesNotMatch(text, /antes de notas crédito/i);
    assert.ok(text.includes(historicalDescription));
    assert.match(text, /FIN DEL DETALLE QA/);
    assert.match(text, /Sin detalle registrado/i);
    assert.match(text, /#?101/);
    assert.match(text, /29\/10\/2026/);
    assert.doesNotMatch(text, /DESTINATARIO SEDE AJENA QA|DIA ANTERIOR QA|DIA SIGUIENTE QA/);
  }
});

function inventoryOnlyRecords() {
  const records = structuredClone(syntheticRecords);
  for (const items of [records.movimientos, records.gastos, records.ventas]) {
    for (const row of items) row.sede.soloInventarioPorCobrar = row.sedeId === 6;
  }
  records.ventas.push({ ...records.ventas[0], id: 302, idVenta: 'VENTA-OPERATIVA-QA', sedeId: 8, sede: { nombre: 'STAND CON CAJA QA', soloInventarioPorCobrar: false }, cajaOficina: 75000 });
  return records;
}

test('cierre Excel separa caja cero de las ventas de la sede solo inventario y excluye sus movimientos del global', async () => {
  const records = inventoryOnlyRecords(); const original = structuredClone(records);
  for (const period of [{}, { mes: '2026-10' }, { fechaInicio: '2026-10-01', fechaFin: '2026-10-31' }]) {
    const own = await workbook(createFixture({ records }), period);
    assert.equal(own.rows.length, 0);
    const sheet = own.book.getWorksheet('Cierre del dia');
    for (const label of ['CAJA ACUMULADA', 'INGRESOS CAJA', 'EGRESOS CAJA', 'NETO CAJA DIA']) assert.equal(metric(sheet, label), 0, label);
    assert.equal(metric(sheet, 'VENTAS'), 1); assert.match(JSON.stringify(sheet.getSheetValues()), /VENTA-QA-301/);
    let cashColumn = 0, saleCash;
    sheet.eachRow(row => row.eachCell((cell, column) => { if (cell.value === 'CAJA') cashColumn = column; }));
    sheet.eachRow(row => { if (row.getCell(1).value === 'VENTA-QA-301') saleCash = row.getCell(cashColumn).value; });
    assert.equal(saleCash, 0, 'La venta permanece, pero su columna caja es cero');
    const global = await workbook(createFixture({ records }), { ...period, sedeId: '' });
    assert.deepEqual(global.rows.map(reference), ['105']);
    assert.equal(metric(global.book.getWorksheet('Cierre del dia'), 'CAJA ACUMULADA'), 75000 - 999999);
    assert.equal(metric(global.book.getWorksheet('Cierre del dia'), 'VENTAS'), 2);
  }
  assert.deepEqual(records, original, 'El cierre no muta ventas ni pagos históricos');
});

test('PDF de tabla y resumen calculan caja operativa con la misma política y conservan ventas', async () => {
  for (const vista of ['tabla', 'resumen']) {
    for (const sedeId of ['6', '']) {
      const fixture = createFixture({ records: inventoryOnlyRecords() });
      const response = await fixture.GET(request({ vista, sedeId, formato: 'pdf' }));
      assert.equal(response.status, 200, JSON.stringify(fixture.errors));
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
      const rendered = fixture.pdfText.join(' ');
      assert.doesNotMatch(rendered, /Proveedor Histórico QA|FIN DEL DETALLE QA/);
      assert.match(rendered, /VENTA-QA-301/);
      const cashQueries = fixture.calls.filter(call => call.table === 'cajaMovimiento' || call.table === 'gastoCartera' || (call.table === 'venta' && call.method === 'aggregate' && call._sum?.cajaOficina));
      assert.ok(cashQueries.length >= 5);
      assert.ok(cashQueries.every(call => sedeId || call.table !== 'cajaMovimiento'
        ? call.where.sede.soloInventarioPorCobrar === false
        : call.where.AND.some(part => part.OR.some(other => other.sede?.soloInventarioPorCobrar === false))));
      if (sedeId) assert.ok(cashQueries.every(call => call.where.sedeId === 6));
    }
  }
});

test('Cierre diario exporta la cuenta iPhone sólo en global y conserva el egreso manual anterior', async () => {
  const { CONCEPTO_CAJA_IPHONE_ANGIE: marca, CONCEPTO_EGRESO_CAJA_IPHONE: marcaEgreso } = createFixture().cashPolicy;
  const row = { ...syntheticRecords.movimientos[1], sedeId: 6, sede: { nombre: 'BODEGA PRINCIPAL' } };
  const records = {
    ...syntheticRecords,
    movimientos: [
      ...syntheticRecords.movimientos,
      { ...row, id: 901, tipo: "INGRESO", concepto: marca, valor: 400, descripcion: "Ingreso de Bodega iPhone QA" },
      { ...row, id: 902, tipo: "EGRESO", concepto: "PAGO IPHONE ANGIE", valor: 50, descripcion: "Movimiento histórico QA" },
      { ...row, id: 903, tipo: "EGRESO", concepto: marcaEgreso, valor: 175, descripcion: "Pago proveedor de Bodega iPhone QA" },
    ],
  };
  const global = await workbook(createFixture({ records }), { sedeId: '' });
  assert.equal(byId(global.rows, 901).getCell(5).value, "Bodega iPhone");
  assert.equal(byId(global.rows, 902).getCell(5).value, "BODEGA PRINCIPAL");
  assert.equal(byId(global.rows, 903).getCell(5).value, "Bodega iPhone");
  assert.equal(byId(global.rows, 903).getCell(6).value, 175);
  const principal = await workbook(createFixture({ records }), { sedeId: '6' });
  assert.equal(byId(principal.rows, 901), undefined);
  assert.equal(byId(principal.rows, 903), undefined);
  assert.equal(byId(principal.rows, 902).getCell(5).value, "BODEGA PRINCIPAL");
});
