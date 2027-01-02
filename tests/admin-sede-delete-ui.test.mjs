import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { configuracion, perfiles } from './iva-sedes-local.mjs';

const jsx = createRequire(import.meta.url)('react/jsx-runtime');
function load(path, imports) {
  const compiled = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(name => { assert.ok(name in imports, name); return imports[name]; }, mod, mod.exports);
  return mod.exports;
}
const access = load('lib/access-control.ts', {});
const removalAccess = load('lib/admin-entity-removal-access.ts', { '@/lib/access-control': access });
const source = readFileSync(new URL('../app/dashboard/sedes/page.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('sedes.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.modifiers?.some(item => item.kind === ts.SyntaxKind.DefaultKeyword));
const declarations = component.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const states = declarations.flatMap(node => ts.isArrayBindingPattern(node.name) && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(ast) === 'useState' ? [node.name.elements[0].name.getText(ast)] : []);
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
function resolve(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(resolve);
  if (typeof node.type === 'function') return resolve(node.type(node.props));
  return { ...node, props: { ...node.props, children: resolve(node.props?.children) } };
}
function elements(node) { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
function textOf(node) { if (node == null || typeof node === 'boolean') return ''; if (Array.isArray(node)) return node.map(textOf).join(' '); return typeof node === 'object' ? textOf(node.props?.children) : String(node); }
function button(tree, text) { const found = elements(tree).find(node => node.type === 'button' && (node.props['aria-label'] === text || textOf(node).trim() === text)); assert.ok(found, `Falta ${text}`); return found; }
function withoutKey(props) { const result = { ...props }; delete result.key; return result; }
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const settle = () => new Promise(done => setImmediate(done));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const administrator = { id: 1, nombre: 'Admin QA', usuario: 'adminqa', sedeId: 1, sedeNombre: 'SEDE CENTRAL QA', rolNombre: 'ADMIN', perfilTipo: 'ADMINISTRADOR' };
const sites = [
  { id: 1, nombre: 'SEDE CENTRAL QA', codigo: 'CENTRAL', activa: true, acceso: { id: 11, usuario: 'centralqa', activo: true } },
  { id: 2, nombre: 'SEDE PARA RETIRAR QA', codigo: 'RETIRAR-QA', activa: true, acceso: { id: 22, usuario: 'retirarqa', activo: true } },
  { id: 3, nombre: 'BODEGA PRINCIPAL', codigo: 'BODEGA-PRINCIPAL', activa: true, acceso: { id: 33, usuario: 'bodegaqa', activo: true } },
  { id: 4, nombre: 'OTRA SEDE QA', codigo: 'OTRA-QA', activa: true, acceso: null },
];
function probe({ user = administrator, target = 2, fetchImpl = async () => response({ ok: true, mensaje: 'Sede eliminada correctamente', sedes: sites.filter(site => site.id !== target) }) } = {}) {
  const state = { user, sedes: structuredClone(sites), cargando: false, editor: target, ediciones: {
    [target]: { nombre: 'BORRADOR SIN GUARDAR QA', codigo: 'QA-EDIT', usuario: 'accesoqa', clave: '', soloInventarioPorCobrar: false, facturacionTipoDocumento: 'NIT' },
  } };
  const refs = []; const calls = []; let cursor = 0; let refCursor = 0;
  const imports = {
    react: {
      useState(initial) { const key = states[cursor++]; assert.ok(key); if (!(key in state)) state[key] = typeof initial === 'function' ? initial() : initial; return [state[key], next => { state[key] = typeof next === 'function' ? next(state[key]) : next; }]; },
      useCallback: fn => fn, useEffect() {}, useRef(initial) { return refs[refCursor++] ??= { current: initial }; },
    },
    'react/jsx-runtime': jsx,
    'next/image': { __esModule: true, default: props => jsx.jsx('img', { src: props.src, alt: props.alt }) },
    'next/link': { __esModule: true, default: props => jsx.jsx('a', withoutKey(props)) },
    '@/app/dashboard/_components/dashboard-icon': { __esModule: true, default: () => null },
    '@/app/ventas/_components/sales-dashboard-parts': { SalesProfile: () => null },
    '@/lib/access-control': access,
    '@/lib/iva': load('lib/iva.ts', {}),
    '@/lib/admin-entity-removal-access': removalAccess,
    '@/app/_components/admin-delete-dialog': { __esModule: true, default: props => jsx.jsx('qa-delete-dialog', withoutKey(props)) },
    './inventory-intake-setting': { __esModule: true, default: () => null },
    './sede-invitation-editor': { __esModule: true, default: props => jsx.jsx('qa-sede-invitation', withoutKey(props)) },
    './sedes.module.css': { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) },
  };
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', 'fetch', output)(name => { assert.ok(name in imports, `Import inesperado ${name}`); return imports[name]; }, mod, mod.exports, async (url, options = {}) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null }); return fetchImpl(url, options);
  });
  const ui = {
    state, calls,
    render() { cursor = 0; refCursor = 0; return resolve(mod.exports.default()); },
    dialog() { return elements(this.render()).find(node => node.type === 'qa-delete-dialog'); },
    open() { button(this.render(), 'Eliminar sede').props.onClick(); return this.render(); },
  };
  ui.render(); return ui;
}

function sedesSiigo(fetchImpl) {
  const ui = probe({ fetchImpl });
  ui.state.sedes = perfiles.map((p, i) => ({
    ...configuracion(p), activa: true, soloInventarioPorCobrar: p.lote,
    siigoItemCode: i === 0 ? '001' : i === 7 ? null : '002',
  }));
  // Un cambio local de otra sección no debe guardarse ni perderse al confirmar el producto.
  Object.assign(ui.state.ediciones[2], { clave: 'ejemplo-local', siigoItemCode: '002', siigoMailSend: false });
  ui.state.catalogosSiigo = { products: { results: [
    { code: '002', name: 'EXENTO' }, { code: '001', active: true }, { code: '0001' },
  ] } };
  ui.state.search = 'MOVIL SOLUTIONS';
  return ui;
}

test('Siigo · autocompletar aplica 001 en las 15 sedes aunque haya filtros y solo guarda el producto', async () => {
  const pending = deferred();
  const ui = sedesSiigo(() => pending.promise);
  const antes = structuredClone(ui.state.sedes);
  const editada = structuredClone(ui.state.ediciones[2]);
  const completar = button(ui.render(), 'Autocompletar');
  assert.equal(completar.props['aria-describedby'], 'producto-siigo');
  completar.props.onClick();
  assert.equal(ui.calls.length, 0);
  assert.deepEqual(ui.state.sedes, antes);
  assert.equal(Object.keys(ui.state.ediciones).length, 15);
  for (const sede of antes) {
    const borrador = ui.state.ediciones[sede.id];
    assert.equal(borrador.siigoItemCode, '001');
    if (sede.id === 2) continue;
    for (const campo of ['siigoInvoiceDocumentId', 'siigoPaymentTypeId', 'siigoPaymentDueDays', 'siigoCostCenterId', 'siigoSellerId']) {
      assert.equal(borrador[campo], String(sede[campo]));
    }
    assert.equal(borrador.siigoMailSend, false);
  }
  const guardar = button(ui.render(), 'Guardar Siigo sugerido');
  guardar.props.onClick();
  guardar.props.onClick();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].url, '/api/sedes/admin');
  assert.equal(ui.calls[0].options.method, 'PATCH');
  assert.deepEqual(ui.calls[0].body, {
    accion: 'autocompletarProductoSiigo',
    sedes: antes.map(({ id, siigoItemCode }) => ({ id, siigoItemCode })),
  });
  assert.equal(button(ui.render(), 'Autocompletar').props.disabled, true);
  pending.resolve(response({ ok: true, siigoItemCode: '001', actualizadas: 14 }));
  await settle();
  assert.deepEqual(ui.state.sedes, antes.map(sede => ({ ...sede, siigoItemCode: '001' })));
  assert.deepEqual(ui.state.ediciones[2], { ...editada, siigoItemCode: '001' });
  assert.match(ui.state.mensaje, /001 confirmado en 15 sedes/);
});

test('Siigo · catálogo paginado sin 001 no selecciona un exento y un 001 inactivo bloquea la acción', () => {
  const ui = sedesSiigo();
  ui.state.catalogosSiigo.products = [{ code: '002', name: 'EXENTO' }];
  button(ui.render(), 'Autocompletar').props.onClick();
  assert.ok(perfiles.every(p => ui.state.ediciones[p.id].siigoItemCode === '001'));
  ui.state.catalogosSiigo.products.push({ code: '001', active: false });
  const tree = ui.render();
  for (const label of ['Autocompletar', 'Guardar Siigo sugerido']) {
    const action = button(tree, label);
    assert.equal(action.props.disabled, true);
    action.props.onClick();
  }
  const aviso = elements(tree).find(node => node.props?.id === 'producto-siigo');
  assert.equal(aviso.props.role, 'alert');
  assert.match(textOf(aviso), /001\s+está inactivo/);
  assert.equal(ui.calls.length, 0);
});

test('Siigo · cambio simultáneo conserva el listado y las ediciones sin confirmar el guardado', async () => {
  const ui = sedesSiigo(async () => response({ error: 'Cambió la lista de sedes' }, 409));
  const antes = structuredClone(ui.state.sedes);
  const previas = structuredClone(ui.state.ediciones);
  button(ui.render(), 'Guardar Siigo sugerido').props.onClick();
  await settle();
  assert.deepEqual(ui.state.sedes, antes);
  assert.deepEqual(ui.state.ediciones, previas);
  assert.match(ui.state.catalogosSiigoError, /Cambió la lista/);
  assert.equal(ui.state.guardandoSiigoMasivo, false);
  assert.equal(ui.state.mensaje, '');
});

test('sedes UI: administración y auditoría pueden editar la invitación de una sede activa', () => {
  for (const user of [
    { ...administrator, perfilId: null, perfilTipo: null },
    { ...administrator, perfilId: 1 },
    { ...administrator, rolNombre: 'AUDITOR', perfilId: 2, perfilTipo: 'AUDITOR' },
  ]) {
    const ui = probe({ user });
    let focusCount = 0;
    const trigger = button(ui.render(), `Invitación de ${sites[1].nombre}`);
    trigger.props.onClick({ currentTarget: { focus: () => { focusCount++; } } });
    const editor = elements(ui.render()).find(node => node.type === 'qa-sede-invitation');
    assert.equal(editor.props.sedeId, sites[1].id);
    assert.equal(editor.props.sedeName, sites[1].nombre);
    editor.props.onClose();
    assert.equal(focusCount, 1);
    assert.equal(ui.state.invitationTarget, null);
    assert.equal(ui.calls.length, 0);
    ui.state.sedes[1].activa = false;
    assert.ok(!elements(ui.render()).some(node => node.props['aria-label'] === `Invitación de ${sites[1].nombre}`));
  }
  for (const perfilTipo of ['VENDEDOR', 'SUPERVISOR_TIENDA', 'APOYO_OPERATIVO']) {
    const ui = probe({ user: { ...administrator, perfilId: 7, perfilTipo } });
    assert.ok(!elements(ui.render()).some(node => node.props['aria-label']?.startsWith('Invitación de ')));
  }
});

test('sedes UI: eliminar exige administrador central y protege bodega y sede de la sesión', () => {
  for (const user of [administrator, { ...administrator, perfilTipo: null }]) {
    const ui = probe({ user }); const tree = ui.render();
    assert.equal(button(tree, 'Eliminar sede').props.disabled, false);
  }
  for (const user of [
    { ...administrator, rolNombre: 'AUDITOR', perfilTipo: 'AUDITOR' },
    { ...administrator, perfilTipo: 'VENDEDOR' },
    { ...administrator, perfilTipo: 'APOYO_OPERATIVO' },
    { ...administrator, perfilTipo: 'SUPERVISOR_TIENDA' },
  ]) {
    const ui = probe({ user });
    assert.equal(elements(ui.render()).some(node => node.type === 'button' && textOf(node).trim() === 'Eliminar sede' && !node.props.disabled), false);
    assert.equal(ui.calls.length, 0);
  }
  for (const target of [1, 3]) {
    const ui = probe({ target });
    assert.equal(elements(ui.render()).some(node => node.type === 'button' && textOf(node).trim() === 'Eliminar sede' && !node.props.disabled), false);
  }
  for (const protectedSite of [
    { nombre: 'Almacén QA', codigo: 'BODEGA-PRINCIPAL' },
    { nombre: 'Almacén QA', codigo: 'PRINCIPAL' },
  ]) {
    const ui = probe({ target: 3 }); Object.assign(ui.state.sedes[2], protectedSite);
    assert.equal(elements(ui.render()).some(node => node.type === 'button' && textOf(node).trim() === 'Eliminar sede' && !node.props.disabled), false);
  }
});

test('sedes UI: abrir y cancelar la confirmación no envía solicitudes ni pierde el borrador', () => {
  const ui = probe(); const before = structuredClone(ui.state.ediciones);
  ui.open(); const dialog = ui.dialog();
  assert.ok(dialog); assert.equal(dialog.props.targetName, sites[1].nombre); assert.equal(dialog.props.entityLabel, 'sede');
  assert.equal(ui.calls.length, 0); dialog.props.onCancel();
  assert.equal(ui.dialog(), undefined); assert.deepEqual(ui.state.ediciones, before);
});

test('sedes UI: confirma una sola eliminación y actualiza listado, resumen y editor solo tras respuesta íntegra', async () => {
  const pending = deferred(); const ui = probe({ fetchImpl: () => pending.promise });
  ui.open(); const confirm = ui.dialog().props.onConfirm;
  confirm(); confirm(); let tree = ui.render();
  assert.equal(ui.calls.length, 1);
  assert.deepEqual(ui.calls[0].body, { sedeId: 2, confirmed: true }); assert.equal(ui.calls[0].options.method, 'DELETE'); assert.equal(ui.calls[0].url, '/api/sedes/admin');
  assert.equal(ui.dialog().props.busy, true); assert.equal(ui.state.sedes.length, 4); assert.equal(ui.state.editor, 2);
  assert.equal(elements(tree).find(node => node.type === 'button' && textOf(node).trim().endsWith('Nueva sede')).props.disabled, true);
  pending.resolve(response({ ok: true, mensaje: 'Sede eliminada correctamente', sedes: sites.filter(site => site.id !== 2) })); await settle(); tree = ui.render();
  assert.equal(ui.dialog(), undefined); assert.equal(ui.state.editor, null); assert.equal(ui.state.sedes.length, 3);
  assert.equal(ui.state.sedes.some(site => site.id === 2), false); assert.match(textOf(tree), /Sede eliminada correctamente/);
  const summary = elements(tree).find(node => node.type === 'section' && node.props['aria-label'] === 'Resumen de sedes');
  assert.match(textOf(summary), /3 Sedes registradas/);
});

test('sedes UI: rechazo por pendientes o fallo de red conserva confirmación, edición y listado para reintentar', async () => {
  for (const fetchImpl of [
    async () => response({ error: 'La sede tiene préstamos pendientes' }, 409),
    async () => { throw Error('Conexión interrumpida QA'); },
    async () => new Response('No disponible', { status: 502 }),
    async () => response({ ok: true }),
    async () => response({ ok: true, sedes: sites }),
  ]) {
    const ui = probe({ fetchImpl }); const before = structuredClone(ui.state.ediciones);
    ui.open(); ui.dialog().props.onConfirm(); await settle(); ui.render();
    assert.ok(ui.dialog()); assert.ok(ui.dialog().props.error); assert.equal(ui.dialog().props.busy, false);
    assert.deepEqual(ui.state.ediciones, before); assert.equal(ui.state.editor, 2); assert.equal(ui.state.sedes.length, 4);
    assert.doesNotMatch(ui.state.mensaje, /eliminada correctamente/i);
    ui.dialog().props.onConfirm(); await settle();
    assert.equal(ui.calls.length, 2); assert.deepEqual(ui.calls[1].body, ui.calls[0].body);
  }
});

test('sedes UI: reordenar se reserva al administrador central y respeta los límites y los filtros', () => {
  const ui = probe();
  let tree = ui.render();
  assert.equal(button(tree, 'Subir SEDE CENTRAL QA').props.disabled, true);
  assert.equal(button(tree, 'Bajar OTRA SEDE QA').props.disabled, true);
  assert.equal(button(tree, 'Bajar SEDE CENTRAL QA').props.disabled, false);
  ui.state.search = 'CENTRAL';
  tree = ui.render();
  assert.equal(button(tree, 'Bajar SEDE CENTRAL QA').props.disabled, true);
  assert.match(textOf(tree), /Quita los filtros para cambiar el orden/);
  ui.state.search = '';
  ui.state.filter = 'active';
  assert.equal(button(ui.render(), 'Bajar SEDE CENTRAL QA').props.disabled, true);
  const auditor = { ...administrator, rolNombre: 'AUDITOR', perfilTipo: 'AUDITOR' };
  const vendedor = { ...administrator, perfilTipo: 'VENDEDOR' };
  for (const user of [auditor, vendedor]) {
    assert.equal(elements(probe({ user }).render()).some(node => node.props?.id?.startsWith('orden-sede-')), false);
  }
});

test('sedes UI: mover usa la sede vecina de toda la lista y sigue a la fila entre páginas', async () => {
  const pending = deferred();
  const ui = probe({ fetchImpl: () => pending.promise });
  ui.state.sedes.push({ ...sites[3], id: 5, nombre: 'SEDE 5 QA' }, { ...sites[3], id: 6, nombre: 'SEDE 6 QA' });
  ui.state.page = 2;
  const mover = button(ui.render(), 'Subir SEDE 6 QA').props.onClick;
  mover();
  mover();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].url, '/api/sedes/admin');
  assert.equal(ui.calls[0].options.method, 'PATCH');
  assert.deepEqual(ui.calls[0].body, { accion: 'reordenar', sedeId: 6, direccion: 'subir', sedeVecinaId: 5 });
  assert.equal(button(ui.render(), 'Subir SEDE 6 QA').props.disabled, true);
  assert.deepEqual(ui.state.sedes.map(sede => sede.id), [1, 2, 3, 4, 5, 6]);

  pending.resolve(response({ ok: true, sedes: [1, 2, 3, 4, 6, 5].map(id => ({ id })) }));
  await settle();
  assert.deepEqual(ui.state.sedes.map(sede => sede.id), [1, 2, 3, 4, 6, 5]);
  assert.equal(ui.state.page, 1);
  assert.equal(ui.state.ediciones[2].nombre, 'BORRADOR SIN GUARDAR QA');
  assert.match(textOf(ui.render()), /SEDE 6 QA quedó en la posición 5/);
});

test('sedes UI: ante un conflicto recupera el orden y mantiene la edición abierta', async () => {
  const ui = probe({ fetchImpl: async () => response({
    error: 'El orden de las sedes cambió. Revisa la lista y vuelve a intentar.',
    sedes: [1, 3, 2, 4].map(id => ({ id })),
  }, 409) });
  button(ui.render(), 'Subir SEDE PARA RETIRAR QA').props.onClick();
  await settle();
  assert.deepEqual(ui.state.sedes.map(sede => sede.id), [1, 3, 2, 4]);
  assert.match(textOf(ui.render()), /El orden de las sedes cambió/);
  assert.equal(ui.state.ordenMensaje, '');
  assert.equal(ui.state.ediciones[2].nombre, 'BORRADOR SIN GUARDAR QA');
  assert.equal(button(ui.render(), 'Subir SEDE PARA RETIRAR QA').props.disabled, false);
});
