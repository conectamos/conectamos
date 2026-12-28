import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(file, imports = {}) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', 'console', code)(name => { assert.ok(name in imports, `Dependencia inesperada: ${name}`); return imports[name]; }, loaded, loaded.exports, { error() {} });
  return loaded.exports;
}
const user = { id: 7, sedeId: 2, rolNombre: 'ADMIN', perfilTipo: 'ADMINISTRADOR' };
const policy = load('lib/cash-sede-policy.ts');
const access = load('lib/access-control.ts');
const arqueo = load('lib/arqueo.ts');
const finance = load('lib/ventas-financieras.ts');
const dates = load('lib/ventas-utils.ts', { '@/lib/ventas-financieras': finance });
const timestamp = new Date('2026-10-09T05:00:00Z');
function fixture({ session = user, inventoryOnly = true } = {}) {
  const calls = [], writes = [];
  const sedes = [{ id: 1, nombre: 'STAND OPERATIVO QA', soloInventarioPorCobrar: false }, { id: 2, nombre: 'SEDE SOLO INVENTARIO QA', soloInventarioPorCobrar: inventoryOnly }];
  const record = { id: 10, sedeId: 2, usuarioId: 7, cajaSistema: -193484000, totalContado: 50000, diferencia: 193534000, estado: 'SOBRANTE', billetes50000: 1, fechaCorte: timestamp, createdAt: timestamp, updatedAt: timestamp, observacion: 'Arqueo histórico QA' };
  const records = [record];
  const cash = [{ sedeId: 1, tipo: 'INGRESO', valor: 100000 }, { sedeId: 1, tipo: 'EGRESO', valor: 25000 }, { sedeId: 2, tipo: 'INGRESO', valor: 15000 }, { sedeId: 2, tipo: 'EGRESO', valor: 193499000 }];
  const sales = [{ sedeId: 1, cajaOficina: 5000 }, { sedeId: 2, cajaOficina: 150000 }];
  const matches = (row, where) =>
    (!where.sedeId || row.sedeId === where.sedeId) && (!where.tipo || row.tipo === where.tipo) &&
    (!where.concepto || row.concepto === where.concepto) &&
    (!where.sede || sedes.find(sede => sede.id === row.sedeId)?.soloInventarioPorCobrar === where.sede.soloInventarioPorCobrar) &&
    (!where.AND || where.AND.every(part => matches(row, part))) &&
    (!where.OR || where.OR.some(part => matches(row, part))) &&
    (!where.NOT || !matches(row, where.NOT));
  const aggregate = (name, data) => async args => { calls.push({ name, ...args }); return { _sum: Object.fromEntries(Object.keys(args._sum).map(key => [key, data.filter(row => matches(row, args.where)).reduce((sum, row) => sum + row[key], 0)])) }; };
  const prisma = {
    venta: { aggregate: aggregate('venta', sales) }, cajaMovimiento: { aggregate: aggregate('caja', cash) },
    sede: { findUnique: async args => { calls.push({ name: 'sede', ...args }); return sedes.find(row => row.id === args.where.id) || null; } },
    arqueoDiario: {
      findUnique: async args => { calls.push({ name: 'registro', ...args }); return records.find(row => row.sedeId === args.where.sedeId_fechaCorte.sedeId) || null; },
      findMany: async args => { calls.push({ name: 'historial', ...args }); return records.filter(row => row.sedeId === args.where.sedeId); },
      upsert: async args => { writes.push(args); return { ...record, ...args.create }; },
    },
  };
  const route = load('app/api/arqueo/route.ts', {
    '@/lib/prisma': { default: prisma, __esModule: true }, '@/lib/auth': { getSessionUser: async () => session },
    '@/lib/access-control': access, '@/lib/cash-sede-policy': policy, '@/lib/arqueo': arqueo, '@/lib/ventas-utils': dates,
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
  });
  return { route, calls, writes, records, cash, sales, sedes };
}
const get = async (fixture, params = 'sedeId=2&fecha=2026-10-09') => {
  const response = await fixture.route.GET(new Request(`https://qa.invalid/api/arqueo?${params}`)); return { response, body: await response.json() };
};

test('arqueo aplica caja cero al cálculo y al historial sin reescribir datos existentes', async () => {
  const p = fixture(); const before = structuredClone({ records: p.records, cash: p.cash, sales: p.sales });
  const { response, body } = await get(p); assert.equal(response.status, 200); assert.equal(body.cajaSistema, 0);
  for (const item of [body.registro, ...body.historial]) { assert.equal(item.cajaSistema, 0); assert.equal(item.totalContado, 50000); assert.equal(item.diferencia, 50000); assert.equal(item.estado, 'SOBRANTE'); }
  assert.deepEqual(p.writes, []); assert.deepEqual({ records: p.records, cash: p.cash, sales: p.sales }, before);
  assert.ok(p.calls.filter(call => ['venta', 'caja'].includes(call.name)).every(call => call.where.sede.soloInventarioPorCobrar === false));
});

test('la sede operativa conserva saldo, arqueos capturados y fórmulas anteriores aunque su nombre diga STAND', async () => {
  const p = fixture({ inventoryOnly: false });
  const { body } = await get(p); assert.equal(body.cajaSistema, 150000 + 15000 - 193499000);
  assert.equal(body.registro.cajaSistema, -193484000); assert.equal(body.registro.diferencia, 193534000);
  const operational = await get(p, 'sedeId=1&fecha=2026-10-09'); assert.equal(operational.body.cajaSistema, 80000);
});

test('arqueo de caja física excluye ingresos y egresos de la cuenta iPhone y conserva movimientos históricos', async () => {
  const p = fixture({ inventoryOnly: false });
  p.cash.push(
    { sedeId: 1, tipo: 'INGRESO', concepto: policy.CONCEPTO_CAJA_IPHONE_ANGIE, valor: 400 },
    { sedeId: 1, tipo: 'EGRESO', concepto: policy.CONCEPTO_EGRESO_CAJA_IPHONE, valor: 175 },
    { sedeId: 1, tipo: 'EGRESO', concepto: 'PAGO IPHONE ANGIE', valor: 50 },
  );
  const { body } = await get(p, 'sedeId=1&fecha=2026-10-09');
  assert.equal(body.cajaSistema, 80000 - 50);
});

test('cambiar la configuración real excluye el saldo histórico inmediatamente sin borrar movimientos', async () => {
  const p = fixture({ inventoryOnly: false }); assert.notEqual((await get(p)).body.cajaSistema, 0);
  p.sedes[1].soloInventarioPorCobrar = true;
  const { body } = await get(p); assert.equal(body.cajaSistema, 0); assert.equal(body.historial[0].cajaSistema, 0); assert.equal(p.cash.length, 4); assert.equal(p.writes.length, 0);
});

test('guardar arqueo usa caja cero y conserva el efectivo contado; no crea movimientos de caja', async () => {
  const p = fixture();
  const response = await p.route.POST(new Request('https://qa.invalid/api/arqueo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sedeId: 2, fecha: '2026-10-09', billetes50000: 1, observacion: 'Conteo verificado QA' }) }));
  assert.equal(response.status, 200); const body = await response.json(); assert.equal(body.registro.cajaSistema, 0); assert.equal(body.registro.diferencia, 50000);
  assert.equal(p.writes.length, 1); assert.equal(p.writes[0].create.cajaSistema, 0); assert.equal(p.writes[0].update.cajaSistema, 0); assert.equal(p.writes[0].create.totalContado, 50000);
  assert.equal(p.cash.length, 4);
});

test('permisos de arqueo se mantienen y un supervisor no amplía sede desde consulta o POST', async () => {
  for (const session of [null, { ...user, perfilTipo: 'VENDEDOR' }]) {
    const p = fixture({ session }); assert.equal((await get(p)).response.status, session ? 403 : 401); assert.deepEqual(p.calls, []);
  }
  const p = fixture({ session: { ...user, rolNombre: 'SUPERVISOR', perfilTipo: 'SUPERVISOR_TIENDA' } });
  const { body } = await get(p, 'sedeId=1&fecha=2026-10-09'); assert.equal(body.sedeId, 2); assert.equal(body.cajaSistema, 0);
  const response = await p.route.POST(new Request('https://qa.invalid/api/arqueo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sedeId: 1, fecha: '2026-10-09' }) }));
  assert.equal(response.status, 200); assert.equal(p.writes[0].create.sedeId, 2);
});
