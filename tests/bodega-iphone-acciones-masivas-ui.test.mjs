import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const jsx = require('react/jsx-runtime');
const folder = 'app/dashboard/bodega-iphone/';
const css = { __esModule: true, default: new Proxy({}, { get: (_target, key) => String(key) }) };

function load(file, imports = {}, globals = {}) {
  const output = ts.transpileModule(readFileSync(join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const testModule = { exports: {} };
  new Function('require', 'module', 'exports', ...Object.keys(globals), output)(name => {
    assert.ok(name in imports, 'Dependencia inesperada: ' + name);
    return imports[name];
  }, testModule, testModule.exports, ...Object.values(globals));
  return testModule.exports;
}

const dates = { shiftDateKey: date => date, normalizeDateKey: date => date };
const imeis = { extraerImeisMasivos: () => [], revisarEntradasImeis: () => ({}) };
const domain = load('lib/bodega-iphone-domain.ts', { '@/lib/credit-date-utils': dates, '@/lib/inventory-imeis': imeis });
const formatting = load('lib/monthly-reports-view.ts');
const payments = load('lib/proveedores-pagos.ts');

function item(id, overrides = {}) {
  return {
    id, imei: String(350735531230000 + id), referencia: 'IPHONE QA ' + id, capacidad: '128 GB',
    condicion: 'USADO', bateria: 87, color: 'NEGRO', costo: 1100000, fechaIngreso: '2026-12-26',
    observaciones: 'Observación ' + id, estadoFisico: 'DISPONIBLE', sedeId: null, sedeNombre: null,
    prestamoId: null, estadoFinanciero: 'PENDIENTE', proveedor: 'Proveedor QA', proveedorId: 5,
    deuda: 100000, saldo: 100000, pagado: 0, fechaDeuda: '2026-12-26', vencimiento: '2027-01-10',
    porRecuperar: 0, enviado: false, puedeEditar: true, puedeRegresar: false, puedeEliminar: true,
    archivado: false, ...overrides,
  };
}
const stock = [item(1), item(2, { saldo: 200000, deuda: 200000 })];
const sent = [
  item(3, { estadoFisico: 'EN_SEDE', sedeId: 2, sedeNombre: 'SEDE 1', prestamoId: 21, porRecuperar: 1100000, enviado: true, puedeRegresar: true, puedeEliminar: false }),
  item(4, { estadoFisico: 'EN_SEDE', sedeId: 3, sedeNombre: 'SEDE 2', prestamoId: 22, porRecuperar: 850000, enviado: true, puedeRegresar: true, puedeEliminar: false }),
];
const sold = item(5, { estadoFisico: 'VENDIDO', enviado: true, puedeEditar: false, puedeRegresar: false, puedeEliminar: false });
const archived = item(6, { archivado: true, puedeEditar: false, puedeEliminar: false, saldo: 420000, deuda: 420000 });
const fixtures = [...stock, ...sent, sold, archived];

function resolve(node) {
  if (node == null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(resolve);
  if (typeof node.type === 'function') return resolve(node.type(node.props));
  return { ...node, props: { ...node.props, children: resolve(node.props?.children) } };
}

function elements(node) {
  if (node == null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return typeof node === 'object' ? textOf(node.props?.children) : String(node);
}

function normalizedText(node) { return textOf(node).replace(/\s+/g, ' ').trim(); }
function control(tree, predicate) {
  const node = elements(tree).find(predicate);
  assert.ok(node, 'Control no encontrado');
  return node;
}
function button(tree, label) {
  return control(tree, node => node.type === 'button' && normalizedText(node) === label);
}

function moneyField(tree, name) {
  const label = control(tree, node => node.type === 'label' && elements(node).some(child =>
    child.type === 'input' && child.props.type === 'hidden' && child.props.name === name));
  assert.match(normalizedText(label), /\$/);
  const input = control(label, node => node.type === 'input' && node.props.type === 'text');
  assert.equal(input.props.inputMode, 'decimal');
  const raw = control(label, node => node.type === 'input' && node.props.name === name && node.props.type === 'hidden');
  return { input, raw };
}

function enterMoney(field, value, inputType = 'insertFromPaste') {
  const validity = [];
  const input = { value, selectionStart: value.length, setCustomValidity: message => validity.push(message) };
  field.input.props.onChange({ currentTarget: input, target: input, nativeEvent: { inputType, data: value.at(-1) } });
  return validity.at(-1);
}

function probe(type, action, items = fixtures, historyEvents = null, cashResponses = null) {
  const calls = [], cashCalls = [], inventoryCalls = [], closed = [], success = [], states = [], refs = [], exports = [], effects = [];
  const data = { items, hoy: '2026-12-26', sedes: [{ id: 2, nombre: 'SEDE 1' }, { id: 3, nombre: 'SEDE 2' }], proveedores: [{ id: 5, nombre: 'Proveedor QA' }] };
  if (type === 'workspace') states[0] = { data };
  let cursor = 0, refCursor = 0, idCursor = 0, effectCursor = 0;
  let historyLoaded = false;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useRef(value) { return refs[refCursor++] ??= { current: value }; },
    useEffect(effect, dependencies) {
      if (type === 'workspace' && cashResponses) {
        const index = effectCursor++;
        const previous = effects[index];
        if (!previous || !dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) {
          previous?.cleanup?.();
          effects[index] = { dependencies, cleanup: effect() };
        }
        return;
      }
      if (historyEvents && dependencies?.length && !historyLoaded) {
        historyLoaded = true;
        effect();
      }
    },
    useId() { return 'qa-' + idCursor++; },
  };
  const view = load(folder + 'warehouse-view.ts', { '@/lib/bodega-iphone-domain': domain, '@/lib/credit-date-utils': dates }, {
    fetch: async (url, options) => {
      if (historyEvents && url.includes('?historial=')) return Response.json({ eventos: historyEvents });
      if (cashResponses && url.endsWith('?caja=1')) {
        const response = cashResponses[cashCalls.length];
        cashCalls.push({ url, options });
        return Response.json(response.body, { status: response.status ?? 200 });
      }
      if (type === 'workspace' && url.endsWith('?archivados=1')) inventoryCalls.push({ url, options });
      if (options?.method !== 'POST') return Response.json(data);
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      return Response.json({ ok: true, cantidad: body.ids?.length || 0 });
    },
  });
  view.exportInventory = async records => { exports.push(records.map(record => record.imei)); };
  const imports = {
    react, 'react/jsx-runtime': jsx, '@/lib/bodega-iphone-domain': domain,
    'next/link': { __esModule: true, default: props => jsx.jsx('a', props) },
    '@/lib/monthly-reports-view': formatting,
    '@/app/dashboard/_components/dashboard-icon': { __esModule: true, default: () => null },
    './warehouse.module.css': css, './warehouse-view': view,
  };
  const file = type === 'workspace' ? 'workspace.tsx' : 'warehouse-dialog.tsx';
  if (type === 'workspace') imports['./warehouse-dialog'] = { __esModule: true, default: props => jsx.jsx('div', { 'data-dialog': true, action: props.action, onSuccess: props.onSuccess }) };
  else Object.assign(imports, {
    '@/lib/inventory-imeis': imeis, '@/lib/proveedores-pagos': payments,
    './iphone-reference-field': { __esModule: true, default: () => jsx.jsx('input', { name: 'referencia', required: true }) },
    './supplier-selector': { __esModule: true, default: () => null, isPurchaseSupplierName: () => true },
    './warehouse-intake.module.css': css,
  });
  const component = load(folder + file, imports, {
    FormData: class { constructor(form) { this.values = form.values; } get(name) { return this.values[name] ?? null; } },
  }).default;
  return {
    calls, cashCalls, inventoryCalls, closed, success, exports,
    render() {
      cursor = refCursor = idCursor = effectCursor = 0;
      return resolve(component({ action, ...data, today: data.hoy, onProveedoresChange() {}, onClose: () => closed.push(true), onSuccess: value => success.push(value) }));
    },
    select(items) {
      for (const record of items) {
        const tree = this.render();
        control(tree, node => node.type === 'input' && node.props['aria-label'] === 'Seleccionar ' + record.imei).props.onChange();
      }
      return this.render();
    },
    toggleField(label) {
      const field = control(this.render(), node => node.type === 'label' && normalizedText(node) === 'Cambiar ' + label);
      control(field, node => node.type === 'input' && node.props.type === 'checkbox').props.onChange();
      return this.render();
    },
    async submit(values = {}) {
      const form = control(this.render(), node => node.type === 'form');
      await form.props.onSubmit({ preventDefault() {}, currentTarget: { values } });
    },
  };
}

test('la caja de Bodega iPhone consulta ingresos, egresos y saldo reales y permite actualizarlos sin afectar el inventario', async () => {
  const cash = {
    ingresos: 7850000.5, egresos: 950000.5, saldo: 6900000, cantidad: 42,
    movimientos: [
      { id: 91, fecha: '2027-01-03T15:30:00.000Z', tipo: 'INGRESO', valor: 1700000, descripcion: 'SEDE 2 · 2 equipos · Solicitudes 101, 102' },
      { id: 90, fecha: '2027-01-02T23:12:00.000Z', tipo: 'EGRESO', valor: 950000.5, descripcion: 'Pago a proveedor · Factura 99' },
    ],
  };
  const warehouse = probe('workspace', undefined, fixtures, null, [
    { body: { caja: cash } },
    { status: 503, body: { error: 'No se pudo consultar la caja.' } },
    { body: { caja: { ingresos: 0, egresos: 0, saldo: 0, cantidad: 0, movimientos: [] } } },
  ]);
  const cashPanel = tree => control(tree, node => node.type === 'section' && node.props['aria-labelledby'] === 'iphone-cash-title');
  const settle = () => new Promise(resolve => setImmediate(resolve));
  assert.match(normalizedText(cashPanel(warehouse.render())), /Consultando caja de Bodega iPhone/);
  await settle();
  let tree = warehouse.render();
  let panel = cashPanel(tree);
  assert.match(normalizedText(panel), /Saldo disponible \$ 6\.900\.000/);
  assert.match(normalizedText(panel), /Ingresos acumulados \$ 7\.850\.000,50/);
  assert.match(normalizedText(panel), /Egresos acumulados \$ 950\.000,50/);
  assert.match(normalizedText(panel), /Movimientos registrados 42/);
  assert.match(normalizedText(panel), /Últimos movimientos 2 de 42/);
  assert.match(normalizedText(panel), /SEDE 2 · 2 equipos · Solicitudes 101, 102/);
  assert.match(normalizedText(panel), /Egreso Pago a proveedor · Factura 99 -\$ 950\.000,50/);
  const times = elements(panel).filter(node => node.type === 'time');
  assert.equal(times[0].props.dateTime, cash.movimientos[0].fecha);
  assert.ok(normalizedText(times[0]).includes(formatting.formatoFechaHora(cash.movimientos[0].fecha)));
  assert.equal(control(panel, node => node.type === 'a' && normalizedText(node) === 'Ver movimientos').props.href, '/caja?cuenta=BODEGA_IPHONE');
  assert.equal(warehouse.cashCalls[0].url, '/api/bodega-iphone?caja=1');
  assert.equal(warehouse.cashCalls[0].options.cache, 'no-store');
  assert.equal(button(tree, 'Ingresar equipos').props.disabled, false);

  button(panel, 'Actualizar caja').props.onClick();
  assert.match(normalizedText(cashPanel(warehouse.render())), /Consultando caja/);
  await settle();
  tree = warehouse.render();
  panel = cashPanel(tree);
  assert.match(normalizedText(panel), /No se pudo consultar la caja\./);
  assert.doesNotMatch(normalizedText(panel), /Ingresos acumulados/);
  assert.equal(button(tree, 'Ingresar equipos').props.disabled, false);

  button(panel, 'Actualizar caja').props.onClick();
  warehouse.render();
  await settle();
  panel = cashPanel(warehouse.render());
  assert.match(normalizedText(panel), /Ingresos acumulados \$ 0/);
  assert.match(normalizedText(panel), /Todavía no hay movimientos registrados/);
  assert.equal(warehouse.cashCalls.length, 3);
  assert.deepEqual(warehouse.calls, []);
});

test('guardar un pago al proveedor o un ingreso pagado vuelve a consultar caja e inventario y admite saldo negativo', async () => {
  const responses = [100000, 200000, 1100000.25].map((egresos, index) => ({ body: { caja: {
    ingresos: 1000000, egresos, saldo: 1000000 - egresos, cantidad: index + 2,
    movimientos: [{ id: index + 1, fecha: '2027-01-03T15:30:00.000Z', tipo: 'EGRESO', valor: egresos, descripcion: 'Compra pagada' }],
  } } }));
  const warehouse = probe('workspace', undefined, fixtures, null, responses);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  warehouse.render();
  await settle();
  const selected = warehouse.select(stock);
  button(selected, 'Pagar al proveedor').props.onClick();
  const payment = control(warehouse.render(), node => node.props?.['data-dialog']);
  assert.equal(payment.props.action.type, 'payment');
  assert.equal(warehouse.cashCalls.length, 1, 'Abrir el diálogo no cambia la caja');
  payment.props.onSuccess('Pago registrado.');
  assert.match(normalizedText(warehouse.render()), /Consultando caja de Bodega iPhone/);
  await settle();
  let tree = warehouse.render();
  assert.equal(warehouse.cashCalls.length, 2);
  assert.equal(warehouse.inventoryCalls.length, 2);
  assert.match(normalizedText(tree), /Saldo disponible \$ 800\.000/);
  button(tree, 'Ingresar equipos').props.onClick();
  const intake = control(warehouse.render(), node => node.props?.['data-dialog']);
  assert.equal(intake.props.action.type, 'intake');
  intake.props.onSuccess('Equipo ingresado.');
  warehouse.render();
  await settle();
  tree = warehouse.render();
  assert.equal(warehouse.cashCalls.length, 3);
  assert.equal(warehouse.inventoryCalls.length, 3);
  const negative = control(tree, node => node.type === 'dd' && node.props['data-tone'] === 'negative');
  assert.equal(normalizedText(negative), '-$ 100.000,25');
  assert.match(normalizedText(tree), /Egreso Compra pagada -\$ 1\.100\.000,25/);
});

test('la selección muestra las tres acciones masivas y comprueba todos los equipos', () => {
  const warehouse = probe('workspace');
  let tree = warehouse.select(stock);
  assert.equal(button(tree, 'Editar selección').props.disabled, false);
  assert.equal(button(tree, 'Devolver a bodega').props.disabled, true);
  assert.equal(button(tree, 'Eliminar selección').props.disabled, false);
  button(tree, 'Editar selección').props.onClick();
  assert.deepEqual(control(warehouse.render(), node => node.props?.['data-dialog']).props.action, { type: 'editBatch', items: stock });
  assert.deepEqual(warehouse.calls, []);

  const returns = probe('workspace');
  tree = returns.select(sent);
  assert.equal(button(tree, 'Editar selección').props.disabled, false);
  assert.equal(button(tree, 'Devolver a bodega').props.disabled, false);
  assert.equal(button(tree, 'Eliminar selección').props.disabled, true);
  button(tree, 'Devolver a bodega').props.onClick();
  assert.deepEqual(control(returns.render(), node => node.props?.['data-dialog']).props.action, { type: 'returnBatch', items: sent });

  const archive = probe('workspace');
  tree = archive.select(stock);
  button(tree, 'Eliminar selección').props.onClick();
  assert.deepEqual(control(archive.render(), node => node.props?.['data-dialog']).props.action, { type: 'archiveBatch', items: stock });

  const mixed = probe('workspace');
  tree = mixed.select([stock[0], sent[0]]);
  assert.equal(button(tree, 'Editar selección').props.disabled, false);
  assert.equal(button(tree, 'Devolver a bodega').props.disabled, true);
  assert.equal(button(tree, 'Eliminar selección').props.disabled, true);
  tree = mixed.select([sold]);
  assert.equal(button(tree, 'Editar selección').props.disabled, true);
  assert.equal(button(tree, 'Devolver a bodega').props.disabled, true);
  assert.equal(button(tree, 'Eliminar selección').props.disabled, true);
  assert.match(normalizedText(tree), /2 editables · 1 para devolver · 1 para eliminar/);
});

test('editar selección envía únicamente los campos activos y conserva la información financiera protegida', async () => {
  const selected = [stock[0], sent[0]];
  const dialog = probe('dialog', { type: 'editBatch', items: selected });
  let tree = dialog.render();
  assert.equal(button(tree, 'Guardar cambios').props.disabled, true);
  assert.ok(selected.every(record => normalizedText(tree).includes(record.imei)));
  assert.doesNotMatch(normalizedText(tree), /Cambiar costo|Cambiar fecha de ingreso/);
  assert.match(normalizedText(tree), /El costo y la fecha de ingreso se conservan/);
  dialog.toggleField('color');
  tree = dialog.toggleField('observaciones');
  assert.equal(button(tree, 'Guardar cambios').props.disabled, false);
  await dialog.submit({ color: 'AZUL', observaciones: '', referencia: 'Ignorada', costo: '987654', bateria: '91' });
  assert.deepEqual(dialog.calls, [{ url: '/api/bodega-iphone', body: { accion: 'editar-lote', ids: selected.map(record => record.id), cambios: { color: 'AZUL', observaciones: null } } }]);
  assert.deepEqual(dialog.success, ['2 equipos actualizados.']);

  const free = item(7, { deuda: 0, saldo: 0, fechaDeuda: null, vencimiento: null, estadoFinanciero: 'CANCELADO' });
  const unlocked = probe('dialog', { type: 'editBatch', items: [free] });
  assert.match(normalizedText(unlocked.render()), /Cambiar costo/);
  assert.match(normalizedText(unlocked.render()), /Cambiar fecha de ingreso/);
});

test('la condición y la batería admiten una limpieza explícita en equipos nuevos, y la cancelación no envía solicitudes', async () => {
  const dialog = probe('dialog', { type: 'editBatch', items: stock });
  dialog.toggleField('condición');
  let tree = dialog.toggleField('batería');
  const condition = control(tree, node => node.type === 'select' && node.props.name === 'condicion');
  condition.props.onChange({ target: { value: 'NUEVO' } });
  tree = dialog.render();
  assert.equal(control(tree, node => node.type === 'input' && node.props.name === 'bateria').props.required, false);
  await dialog.submit({ condicion: 'NUEVO', bateria: '' });
  assert.deepEqual(dialog.calls[0].body.cambios, { condicion: 'NUEVO', bateria: null });

  const cancelled = probe('dialog', { type: 'editBatch', items: stock });
  cancelled.toggleField('color');
  button(cancelled.render(), 'Cancelar').props.onClick();
  assert.equal(cancelled.closed.length, 1);
  assert.deepEqual(cancelled.calls, []);
});

test('los diálogos masivos identifican los equipos y conservan la deuda correspondiente', async () => {
  const cancelReturn = probe('dialog', { type: 'returnBatch', items: sent });
  let tree = cancelReturn.render();
  assert.match(normalizedText(tree), /físicamente en Bodega iPhone/);
  assert.match(normalizedText(tree), /iPhone Angie por un total de \$ 1\.950\.000 COP/);
  assert.ok(sent.every(record => normalizedText(tree).includes(record.imei)));
  button(tree, 'Cancelar').props.onClick();
  assert.deepEqual(cancelReturn.calls, []);
  const returning = probe('dialog', { type: 'returnBatch', items: sent });
  await returning.submit();
  assert.deepEqual(returning.calls[0].body, { accion: 'regresar-lote', ids: [3, 4] });
  assert.deepEqual(returning.success, ['2 equipos recibidos en Bodega iPhone.']);

  const archiving = probe('dialog', { type: 'archiveBatch', items: stock });
  tree = archiving.render();
  assert.match(normalizedText(tree), /consultar el historial y restaurarlos desde Equipos eliminados/);
  assert.match(normalizedText(tree), /saldo pendiente total de \$ 300\.000 COP con los proveedores se conserva/);
  assert.ok(stock.every(record => normalizedText(tree).includes(record.imei)));
  await archiving.submit();
  assert.deepEqual(archiving.calls[0].body, { accion: 'eliminar-lote', ids: [1, 2] });
  assert.deepEqual(archiving.success, ['2 equipos retirados del inventario activo.']);
});

test('los saldos archivados permanecen en los indicadores y en la vista de equipos eliminados', () => {
  const warehouse = probe('workspace');
  let tree = warehouse.render();
  assert.match(normalizedText(tree), /Pendiente \$ 1\.020\.000 6 equipos/);
  button(tree, 'Equipos eliminados').props.onClick();
  tree = warehouse.render();
  const archivedRow = control(tree, node => node.type === 'tr' && normalizedText(node).includes(archived.imei));
  assert.match(normalizedText(archivedRow), /Saldo \$ 420\.000/);
  assert.equal(button(archivedRow, 'Pagar al proveedor').props.disabled, false);
  assert.equal(button(archivedRow, 'Restaurar').props.disabled, false);
});

test('todos los importes de ingreso, edición y edición masiva tienen formato de pesos colombianos', async () => {
  const intake = probe('dialog', { type: 'intake' });
  let tree = intake.render();
  assert.equal(moneyField(tree, 'costo').input.props.value, '');
  assert.equal(moneyField(tree, 'valorDeuda').input.props.value, '');
  assert.equal(enterMoney(moneyField(tree, 'costo'), '$ 2.100.000,05'), '');
  tree = intake.render();
  assert.equal(moneyField(tree, 'costo').input.props.value, '2.100.000,05');
  assert.equal(moneyField(tree, 'costo').raw.props.value, '2100000.05');
  assert.equal(enterMoney(moneyField(tree, 'valorDeuda'), '1500000', 'insertText'), '');
  tree = intake.render();
  assert.equal(moneyField(tree, 'valorDeuda').input.props.value, '1.500.000');
  assert.equal(moneyField(tree, 'valorDeuda').raw.props.value, '1500000');
  control(tree, node => node.type === 'select' && node.props.name === 'estadoFinanciero').props.onChange({ target: { value: 'CANCELADO' } });
  assert.match(normalizedText(intake.render()), /El costo registrado por cada equipo se descontará de la Caja de Bodega iPhone al guardar/);

  const unlocked = item(13, { costo: 2100000.05, deuda: 0, saldo: 0, fechaDeuda: null, vencimiento: null, estadoFinanciero: 'CANCELADO' });
  const edit = probe('dialog', { type: 'edit', item: unlocked });
  assert.equal(moneyField(edit.render(), 'costo').input.props.value, '2.100.000,05');
  assert.equal(moneyField(edit.render(), 'costo').raw.props.value, '2100000.05');
  const locked = probe('dialog', { type: 'edit', item: stock[0] });
  assert.equal(moneyField(locked.render(), 'costo').input.props.readOnly, true);

  const batch = probe('dialog', { type: 'editBatch', items: [unlocked] });
  tree = batch.toggleField('costo');
  assert.equal(enterMoney(moneyField(tree, 'costo'), '$ 980.000,75'), '');
  tree = batch.render();
  const cost = moneyField(tree, 'costo');
  assert.equal(cost.input.props.value, '980.000,75');
  assert.equal(cost.raw.props.value, '980000.75');
  await batch.submit({ costo: cost.raw.props.value });
  assert.deepEqual(batch.calls[0].body.cambios, { costo: '980000.75' });
});

test('el pago al proveedor muestra pesos con separadores y conserva los centavos de cada equipo', async () => {
  const first = item(14, { saldo: 2100000, deuda: 2100000 });
  const second = item(15, { saldo: 850000.25, deuda: 850000.25 });
  const dialog = probe('dialog', { type: 'payment', items: [first, second] });
  let tree = dialog.render();
  assert.equal(moneyField(tree, `pago-${first.id}`).input.props.value, '2.100.000');
  assert.equal(moneyField(tree, `pago-${second.id}`).input.props.value, '850.000,25');
  assert.match(normalizedText(tree), /Total a descontar de Caja de Bodega iPhone \$ 2\.950\.000,25/);

  assert.equal(enterMoney(moneyField(tree, `pago-${first.id}`), '$ 1.050.000,50'), '');
  tree = dialog.render();
  assert.equal(enterMoney(moneyField(tree, `pago-${second.id}`), '0,01', 'insertText'), '');
  tree = dialog.render();
  assert.match(normalizedText(tree), /Total a descontar de Caja de Bodega iPhone \$ 1\.050\.000,51/);
  const firstPayment = moneyField(tree, `pago-${first.id}`);
  const secondPayment = moneyField(tree, `pago-${second.id}`);
  assert.match(firstPayment.input.props.value, /^1\.050\.000,5(?:0)?$/);
  assert.equal(secondPayment.input.props.value, '0,01');
  assert.equal(domain.leerCentavosIphone(firstPayment.raw.props.value, 'el pago'), 105000050);
  assert.equal(secondPayment.raw.props.value, '0.01');
  await dialog.submit({
    [`pago-${first.id}`]: firstPayment.raw.props.value, [`pago-${second.id}`]: secondPayment.raw.props.value,
    fecha: '2026-12-26', referencia: 'Transferencia QA', observaciones: 'Pago parcial',
  });
  assert.equal(dialog.calls.length, 1);
  assert.equal(dialog.calls[0].body.accion, 'pagar');
  assert.deepEqual(dialog.calls[0].body.pagos, [
    { id: first.id, valor: firstPayment.raw.props.value }, { id: second.id, valor: '0.01' },
  ]);
  assert.deepEqual(dialog.success, ['2 pagos registrados.']);
});

test('el pago rechaza importes negativos, cero o superiores al saldo del equipo', async () => {
  const record = item(16, { saldo: 2100000, deuda: 2100000 });
  const dialog = probe('dialog', { type: 'payment', items: [record] });
  const field = moneyField(dialog.render(), `pago-${record.id}`);
  assert.ok(enterMoney(field, '-1000'));
  assert.ok(enterMoney(field, '0'));
  assert.ok(enterMoney(moneyField(dialog.render(), `pago-${record.id}`), '$ 2.100.000,01'));
  assert.match(normalizedText(dialog.render()), /Total a descontar de Caja de Bodega iPhone Revisa los importes/);
  for (const value of ['0', '2100000.01', '-1000']) {
    await dialog.submit({ [`pago-${record.id}`]: value, fecha: '2026-12-26', referencia: 'QA', observaciones: 'Prueba' });
    assert.equal(dialog.calls.length, 0);
    assert.equal(dialog.success.length, 0);
    assert.ok(normalizedText(control(dialog.render(), node => node.type === 'p' && node.props.role === 'alert')));
  }
});

test('el historial muestra los valores monetarios como COP y conserva los identificadores numéricos', async () => {
  const record = item(17);
  const history = probe('dialog', { type: 'history', item: record }, [record], [
    { tipo: 'INGRESO', fecha: '2026-12-26T12:00:00Z', usuario: 'QA', detalle: { costo: 2100000, valor: 1800000.25, bateria: 87 } },
    { tipo: 'PAGO_PROVEEDOR', fecha: '2026-12-26T13:00:00Z', usuario: 'QA', detalle: { valor: 750000.05 } },
    { tipo: 'ENVIO', fecha: '2026-12-26T14:00:00Z', usuario: 'QA', detalle: { costo: 2100000, prestamoId: 14000, sedeId: 2 } },
  ]);
  history.render();
  await new Promise(resolve => setImmediate(resolve));
  const monetaryHistory = elements(history.render()).filter(node => node.type === 'dd').map(normalizedText);
  assert.deepEqual(monetaryHistory, ['$ 2.100.000', '$ 1.800.000,25', '87', '$ 750.000,05', '$ 2.100.000', '14000', '2']);
});

const destinationFixtures = [
  item(7),
  item(8, { estadoFisico: 'DEVUELTO', prestamoId: 91, enviado: true }),
  item(9, { estadoFisico: 'PENDIENTE_RECEPCION', sedeId: 3, sedeNombre: 'SEDE 2', prestamoId: 92, enviado: true, puedeEliminar: false }),
  sent[0],
  item(10, { estadoFisico: 'VENDIDO', sedeId: 2, sedeNombre: 'SEDE 1', prestamoId: 93, enviado: true, puedeEditar: false, puedeEliminar: false }),
  item(11, { archivado: true, estadoFisico: 'DEVUELTO', prestamoId: 94, enviado: true, puedeEditar: false, puedeEliminar: false }),
];

function inventoryCell(tree, imei, heading) {
  const headers = elements(tree).filter(node => node.type === 'th' && node.props.scope === 'col');
  const column = headers.findIndex(header => normalizedText(header) === heading);
  assert.notEqual(column, -1, 'Columna no encontrada: ' + heading);
  const row = control(tree, node => node.type === 'tr' && normalizedText(node).includes(imei));
  return normalizedText(elements(row).filter(node => node.type === 'td' || node.type === 'th')[column]);
}

test('la tabla identifica la sede destino de los envíos actuales y distingue los traslados cerrados', () => {
  const warehouse = probe('workspace', undefined, destinationFixtures);
  let tree = warehouse.render();
  const [available, returned, pending, inBranch, soldAtBranch, archivedReturned] = destinationFixtures;
  const destination = record => inventoryCell(tree, record.imei, 'Sede destino actual');
  assert.equal(destination(available), 'Sin envío activo');
  assert.equal(destination(returned), 'Sin envío activo');
  assert.match(destination(pending), /SEDE 2/);
  assert.match(destination(inBranch), /SEDE 1/);
  assert.match(destination(soldAtBranch), /SEDE 1/);
  assert.doesNotMatch(inventoryCell(tree, returned.imei, 'Por recuperar de sede'), /Envío\s*#?\s*91/);
  assert.match(inventoryCell(tree, inBranch.imei, 'Por recuperar de sede'), /Envío\s*#?\s*21/);

  button(tree, 'Equipos eliminados').props.onClick();
  tree = warehouse.render();
  assert.equal(destination(archivedReturned), 'Sin envío activo');
  assert.doesNotMatch(inventoryCell(tree, archivedReturned.imei, 'Por recuperar de sede'), /Envío\s*#?\s*94/);
});

test('el indicador de envíos cuenta stock en sede y vendidos pendientes de cobro', () => {
  const [available, returned, pending, inBranch, soldAtBranch, archivedReturned] = destinationFixtures;
  const returnedWithHistory = { ...returned, sedeId: 2, sedeNombre: 'SEDE 1' };
  const soldWithBalance = { ...soldAtBranch, porRecuperar: 350000 };
  const branchWithoutName = item(18, { estadoFisico: 'EN_SEDE', sedeId: 3, prestamoId: 96, enviado: true });
  const archivedInBranch = item(19, { estadoFisico: 'EN_SEDE', sedeId: 3, sedeNombre: 'SEDE 2', prestamoId: 97, enviado: true, archivado: true });
  const records = [available, returnedWithHistory, pending, inBranch, soldWithBalance, archivedReturned, branchWithoutName, archivedInBranch];
  const warehouse = probe('workspace', undefined, records);

  function metric(tree, label) {
    const group = control(tree, node => node.type === 'div' && Array.isArray(node.props.children) &&
      node.props.children.some(child => child?.type === 'dt' && normalizedText(child) === label));
    return normalizedText(control(group, node => node.type === 'dd'));
  }

  let tree = warehouse.render();
  assert.equal(metric(tree, 'Equipos enviados'), '3');
  assert.equal(metric(tree, 'Por recuperar de las sedes'), '$ 1.450.000');

  button(tree, 'Equipos eliminados').props.onClick();
  tree = warehouse.render();
  assert.equal(metric(tree, 'Equipos enviados'), '3');
  assert.equal(metric(tree, 'Por recuperar de las sedes'), '$ 1.450.000');
  const archivedRow = control(tree, node => node.type === 'tr' && normalizedText(node).includes(archivedReturned.imei));
  button(archivedRow, 'Ver detalle').props.onClick();
  assert.deepEqual(control(warehouse.render(), node => node.props?.['data-dialog']).props.action, { type: 'history', item: archivedReturned });
  assert.deepEqual(warehouse.calls, []);

  const onlySoldDue = probe('workspace', undefined, [available, returnedWithHistory, pending, soldWithBalance, archivedReturned, archivedInBranch]);
  tree = onlySoldDue.render();
  assert.equal(metric(tree, 'Equipos enviados'), '1');
  assert.equal(metric(tree, 'Por recuperar de las sedes'), '$ 350.000');
  assert.equal(metric(probe('workspace', undefined, [soldAtBranch, archivedReturned]).render(), 'Equipos enviados'), '0');
});

test('el filtro de sede muestra los envíos actuales de cada sede y excluye los traslados devueltos', () => {
  const [available, returned, pending, inBranch, soldAtBranch, archivedReturned] = destinationFixtures;
  const returnedFromBranch = { ...returned, sedeId: 2, sedeNombre: 'SEDE 1' };
  const formerBranch = item(12, { estadoFisico: 'EN_SEDE', sedeId: 80, sedeNombre: 'SEDE ANTIGUA', prestamoId: 95, enviado: true });
  const warehouse = probe('workspace', undefined, [
    available, returnedFromBranch, pending, inBranch, soldAtBranch, archivedReturned, formerBranch,
  ]);
  const siteFilter = tree => control(control(tree, node => node.type === 'label' &&
    elements(node).some(child => child.type === 'span' && normalizedText(child) === 'Sede destino')),
  node => node.type === 'select');
  const filterAt = (tree, optionLabel) => {
    const select = siteFilter(tree);
    const option = control(select, node => node.type === 'option' && normalizedText(node) === optionLabel);
    select.props.onChange({ target: { value: String(option.props.value) } });
    return warehouse.render();
  };
  const visibleImeis = tree => elements(tree).filter(node => node.type === 'code').map(normalizedText);

  let tree = warehouse.select([available]);
  assert.equal(siteFilter(tree).props.value, '');
  assert.match(normalizedText(siteFilter(tree)), /Todos los equipos/);
  tree = filterAt(tree, 'SEDE 1');
  assert.deepEqual(visibleImeis(tree), [inBranch.imei, soldAtBranch.imei]);
  button(tree, 'Exportar a Excel').props.onClick();
  assert.deepEqual(warehouse.exports, [[inBranch.imei, soldAtBranch.imei]]);
  control(tree, node => node.type === 'input' && node.props['aria-label'] === 'Seleccionar equipos de esta página').props.onChange();
  assert.match(normalizedText(warehouse.render()), /2 seleccionados/);

  tree = filterAt(warehouse.render(), 'SEDE 2');
  assert.deepEqual(visibleImeis(tree), [pending.imei]);
  assert.doesNotMatch(normalizedText(tree), /seleccionados/);

  tree = filterAt(tree, 'SEDE ANTIGUA');
  assert.deepEqual(visibleImeis(tree), [formerBranch.imei]);

  tree = filterAt(tree, 'Sin envío activo');
  assert.deepEqual(visibleImeis(tree), [available.imei, returned.imei]);

  const search = control(tree, node => node.type === 'input' && node.props.type === 'search');
  search.props.onChange({ target: { value: inBranch.imei } });
  assert.match(normalizedText(warehouse.render()), /No hay equipos que coincidan con los filtros/);
  button(warehouse.render(), 'Limpiar filtros').props.onClick();
  assert.deepEqual(visibleImeis(warehouse.render()), [
    available, returned, pending, inBranch, soldAtBranch, formerBranch,
  ].map(record => record.imei));
  assert.deepEqual(warehouse.calls, []);
});

test('la exportación distingue la sede destino actual del historial del envío', async () => {
  let exportedRows, exportedFilename;
  const view = load(folder + 'warehouse-view.ts', {
    '@/lib/bodega-iphone-domain': domain, '@/lib/credit-date-utils': dates,
    xlsx: {
      utils: {
        json_to_sheet(rows) { exportedRows = rows; return { '!ref': 'A1:B7' }; },
        book_new() { return {}; },
        book_append_sheet() {},
      },
      writeFile(_book, filename) { exportedFilename = filename; },
    },
  });
  const historicDestination = { sedeId: 2, sedeNombre: 'SEDE 1' };
  assert.equal(view.sedeDestinoActual({ ...destinationFixtures[1], ...historicDestination }), null);
  assert.equal(view.sedeDestinoActual({ ...sent[0], archivado: true }), null);
  await view.exportInventory(destinationFixtures, '2026-12-26');
  const [available, returned, pending, inBranch, soldAtBranch, archivedReturned] = exportedRows;
  assert.equal(available['Sede destino actual'], 'Sin envío activo');
  assert.equal(returned['Sede destino actual'], 'Sin envío activo');
  assert.match(pending['Sede destino actual'], /SEDE 2/);
  assert.match(inBranch['Sede destino actual'], /SEDE 1/);
  assert.match(soldAtBranch['Sede destino actual'], /SEDE 1/);
  assert.equal(archivedReturned['Sede destino actual'], 'Sin envío activo');
  assert.equal(returned['Envío a sede'], 91);
  assert.equal(archivedReturned['Envío a sede'], 94);
  assert.equal(exportedFilename, 'bodega-iphone-2026-12-26.xlsx');
});
