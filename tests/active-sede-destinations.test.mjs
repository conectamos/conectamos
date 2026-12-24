import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { modules } from './invoice-payments-test-helpers.mjs';

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const sedes = [
  { id: 1, nombre: 'BODEGA PRINCIPAL', activa: true },
  { id: 2, nombre: 'SEDE ACTIVA', activa: true },
  { id: 3, nombre: 'SEDE RETIRADA', activa: false },
  { id: 4, nombre: 'VENTAS', activa: true },
  { id: 5, nombre: 'SEDE RESPUESTA ANTERIOR' },
];
const operativa = nombre => nombre !== 'VENTAS';
const sedeMovil = { id: 6, nombre: '  MoViL   SoLuTiOnS  ', activa: true, soloInventarioPorCobrar: false };
const standInventario = { id: 7, nombre: 'STAND DE INVENTARIO', activa: true, soloInventarioPorCobrar: true };
const standOperativo = { id: 8, nombre: 'STAND OPERATIVO', activa: true, soloInventarioPorCobrar: false };
const aliadoInventario = { id: 9, nombre: 'ALIADO INVENTARIO', activa: true, soloInventarioPorCobrar: true };
const catalogoVenta = [sedeMovil, sedes[4], standInventario, sedes[2], standOperativo, sedes[0], aliadoInventario, sedes[3], sedes[1]];
const workspacePath = 'app/vendedor/registros/workspace.tsx';

function workspaceSaleHelpers() {
  const ast = ts.createSourceFile(workspacePath, source(workspacePath), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = [
    'esPuntoVentaPermitido', 'obtenerPuntosVentaPermitidos', 'obtenerSedeSesion',
    'obtenerPuntoVentaPredeterminado', 'createEmptyFinanciera', 'createInitialState',
    'obtenerOpcionesJaladores', 'esJaladorSeleccionable',
  ];
  const declarations = names.map(name => {
    const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(declaration, `Falta helper ${name}`);
    return declaration.getText(ast);
  });
  const excludedDeclaration = ast.statements.find(node => ts.isVariableStatement(node) &&
    node.declarationList.declarations.some(declaration => declaration.name.getText(ast) === 'PUNTOS_VENTA_EXCLUIDOS'));
  assert.ok(excludedDeclaration);
  const loader = modules({});
  const dependencies = {
    esPerfilVendedor: loader.load('lib/access-control.ts').esPerfilVendedor,
    esSedeSoloInventarioParaVenta: loader.load('lib/sedes.ts').esSedeSoloInventarioParaVenta,
    MAX_FINANCIERAS_REGISTRO: loader.load('lib/vendor-sale-records.ts').MAX_FINANCIERAS_REGISTRO,
  };
  const output = ts.transpileModule([excludedDeclaration.getText(ast), ...declarations].join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  return new Function(...Object.keys(dependencies), `${output}\nreturn {PUNTOS_VENTA_EXCLUIDOS,${names.join(',')}};`)(...Object.values(dependencies));
}
function readVariable(path, name, variables) {
  const ast = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const page = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword));
  const declaration = page.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []).find(node => node.name.getText(ast) === name);
  assert.ok(declaration?.initializer, `Falta variable ${name}`);
  return new Function('useMemo', ...Object.keys(variables), `return (${declaration.initializer.getText(ast)});`)(fn => fn(), ...Object.values(variables));
}

test('API sedes usa el orden de catálogo y conserva sedes retiradas e información de acceso', async () => {
  let query; let authenticated = true;
  const orden = [{ orden: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }];
  const output = ts.transpileModule(source('app/api/sedes/route.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const imports = {
    'next/server': { NextResponse: { json: (data, opts) => Response.json(data, opts) } },
    '@/lib/auth': { getSessionUser: async () => authenticated ? { id: 1 } : null },
    '@/lib/sedes': { ORDEN_CATALOGO_SEDES: orden },
    '@/lib/prisma': { __esModule: true, default: { sede: { findMany: async args => { query = args; return catalogoVenta.map(sede => Object.fromEntries(Object.keys(args.select).map(key => [key, sede[key]]))); } } } },
  };
  const loadedModule = { exports: {} };
  new Function('require', 'module', 'exports', output)(name => { assert.ok(name in imports); return imports[name]; }, loadedModule, loadedModule.exports);
  const response = await loadedModule.exports.GET(); const data = await response.json();
  assert.equal(response.status, 200); assert.equal(query.where, undefined);
  assert.deepEqual(query.select, { id: true, nombre: true, activa: true, soloInventarioPorCobrar: true });
  assert.deepEqual(query.orderBy, orden);
  assert.deepEqual(data.map(sede => sede.id), catalogoVenta.map(sede => sede.id)); assert.equal(data.find(sede => sede.id === 3).activa, false);
  assert.equal(data.find(sede => sede.id === standInventario.id).soloInventarioPorCobrar, true);
  assert.equal(data.find(sede => sede.id === standOperativo.id).soloInventarioPorCobrar, false);
  authenticated = false; query = undefined; assert.equal((await loadedModule.exports.GET()).status, 401); assert.equal(query, undefined);
});

const sedesEnOrden = [sedes[4], sedes[2], sedes[0], sedes[3], sedes[1]];

test('inventario conserva el orden configurado y excluye retiradas de préstamo masivo e individual', () => {
  const path = 'app/inventario/page.tsx';
  const destinations = readVariable(path, 'sedesDestinoMasivo', { sedes: sedesEnOrden, esSedeOperativaInventario: operativa, itemsSeleccionadosParaPrestamo: [{ sedeId: 1 }] });
  assert.deepEqual(destinations.map(sede => sede.id), [5, 2]); assert.equal(sedesEnOrden.length, 5);
  const ast = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let predicate;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast).replace(/\s+/g, '') === 'sedes.filter' && node.arguments[0]?.getText(ast).includes('itemPrestamo.sedeId')) predicate = node.arguments[0].getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(predicate);
  const single = new Function('itemPrestamo', 'esSedeOperativaInventario', `return (${predicate});`)({ sedeId: 1 }, operativa);
  assert.deepEqual(sedesEnOrden.filter(single).map(sede => sede.id), [5, 2]);
});

test('nuevo préstamo respeta el orden configurado en origen y destino activos', () => {
  const path = 'app/prestamos/nuevo/page.tsx';
  const operativas = readVariable(path, 'sedesOperativasInventario', { sedes: sedesEnOrden, esSedeOperativaInventario: operativa });
  assert.deepEqual(operativas.map(sede => sede.id), [5, 1, 2]);
  const destinations = readVariable(path, 'sedesDestinoDisponibles', { sedesOperativasInventario: operativas, sedeOrigenId: '1' });
  assert.deepEqual(destinations.map(sede => sede.id), [5, 2]);
});

test('principal conserva deudores retirados consultables y separa destinos activos de despacho', () => {
  const path = 'app/inventario-principal/page.tsx';
  const historical = readVariable(path, 'sedesDestinoOperativas', { sedes: sedesEnOrden, esSedeOperativaInventario: operativa, NOMBRE_SEDE_BODEGA: 'BODEGA PRINCIPAL' });
  const active = readVariable(path, 'sedesDestinoActivas', { sedesDestinoOperativas: historical });
  assert.deepEqual(historical.map(sede => sede.id), [5, 3, 2]);
  assert.deepEqual(active.map(sede => sede.id), [5, 2]);
});

test('registrar venta respeta el orden configurado y conserva el punto anterior al editar', () => {
  const vars = {
    sedes: sedesEnOrden,
    session: { sedeNombre: 'SEDE ACTIVA', perfilTipo: 'VENDEDOR' },
    ...workspaceSaleHelpers(),
    registroEditando: null,
  };
  const path = workspacePath;
  assert.deepEqual(readVariable(path, 'puntosVenta', vars), ['SEDE RESPUESTA ANTERIOR', 'SEDE ACTIVA']);
  assert.deepEqual(
    readVariable(path, 'puntosVenta', { ...vars, session: { ...vars.session, sedeNombre: 'SEDE RETIRADA' }, registroEditando: { puntoVenta: 'SEDE RETIRADA' } }),
    ['SEDE RESPUESTA ANTERIOR', 'SEDE ACTIVA', 'SEDE RETIRADA'],
  );
});

test('registro de vendedor oculta solo puntos de inventario, aun cuando su sede de sesión esté restringida', () => {
  const helpers = workspaceSaleHelpers();
  const session = { perfilTipo: 'VENDEDOR', sedeNombre: 'SEDE ACTIVA' };
  const visible = ['SEDE RESPUESTA ANTERIOR', 'STAND OPERATIVO', 'SEDE ACTIVA'];
  const puntos = (nextSession, registroEditando = null, catalogo = catalogoVenta) => readVariable(workspacePath, 'puntosVenta', {
    ...helpers, sedes: catalogo, session: nextSession, registroEditando,
  });
  for (const sedeNombre of ['SEDE ACTIVA', 'movil solutions', '  stand de inventario ', 'ALIADO INVENTARIO']) {
    assert.deepEqual(puntos({ ...session, sedeNombre }), visible);
  }
  assert.deepEqual(puntos({ ...session, sedeNombre: 'movil solutions' }, { puntoVenta: 'STAND DE INVENTARIO' }),
    [...visible, 'STAND DE INVENTARIO']);
  assert.deepEqual(puntos({ ...session, sedeNombre: sedeMovil.nombre }, { puntoVenta: sedeMovil.nombre }),
    [...visible, sedeMovil.nombre.trim()]);
  assert.deepEqual(puntos({ ...session, sedeNombre: 'Otro aliado', sedeSoloInventarioPorCobrar: true }, null, []), []);
  assert.deepEqual(helpers.obtenerPuntosVentaPermitidos(catalogoVenta, session).map(({ nombre }) => nombre), visible);

  for (const perfilTipo of ['ADMINISTRADOR', 'SUPERVISOR_TIENDA', 'APOYO_OPERATIVO']) {
    assert.deepEqual(puntos({ ...session, perfilTipo }), [
      sedeMovil.nombre.trim(), 'SEDE RESPUESTA ANTERIOR', 'STAND DE INVENTARIO',
      'STAND OPERATIVO', 'ALIADO INVENTARIO', 'SEDE ACTIVA',
    ]);
  }
});

test('formulario no usa como valor inicial una sede restringida y conserva el orden de catálogo', () => {
  const helpers = workspaceSaleHelpers();
  for (const [sedeNombre, sedeSoloInventarioPorCobrar] of [
    ['  movil   solutions  ', false],
    ['STAND DE INVENTARIO', true],
    ['ALIADO INVENTARIO', true],
  ]) {
    const session = { perfilTipo: 'VENDEDOR', sedeNombre, sedeSoloInventarioPorCobrar, perfilNombre: 'Asesor QA' };
    assert.equal(helpers.createInitialState(session).puntoVenta, '');
    assert.equal(helpers.createInitialState(session, catalogoVenta).puntoVenta, 'SEDE ACTIVA');
  }
  for (const nombre of ['SEDE ACTIVA', 'STAND OPERATIVO']) {
    assert.equal(helpers.createInitialState({ perfilTipo: 'VENDEDOR', sedeNombre: nombre }, catalogoVenta).puntoVenta, nombre);
  }
  for (const perfilTipo of ['ADMINISTRADOR', 'SUPERVISOR_TIENDA']) {
    assert.equal(helpers.createInitialState({ perfilTipo, sedeNombre: 'STAND DE INVENTARIO' }, catalogoVenta).puntoVenta, 'STAND DE INVENTARIO');
  }
});

test('lista de jaladores solo agrega el valor histórico de la venta y mantiene el catálogo recibido', () => {
  const helpers = workspaceSaleHelpers();
  const jaladores = [
    { id: 3, nombre: 'Persona QA' }, { id: 7, nombre: 'STAND OPERATIVO' },
  ];
  const options = (registroEditando) => readVariable(workspacePath, 'opcionesJaladores', {
    ...helpers, jaladores, registroEditando, form: { jaladorNombre: 'STAND DE INVENTARIO' },
  });
  const visible = ['Persona QA', 'STAND OPERATIVO'];
  const initial = options(null);
  assert.deepEqual(initial, visible);
  assert.equal(helpers.esJaladorSeleccionable('STAND DE INVENTARIO', initial, true), false);
  assert.equal(helpers.esJaladorSeleccionable('MOVIL SOLUTIONS', initial, true), false);
  assert.equal(helpers.esJaladorSeleccionable('STAND OPERATIVO', initial, true), true);

  const historical = options({ jaladorNombre: 'MOVIL SOLUTIONS' });
  assert.deepEqual(historical, [...visible, 'MOVIL SOLUTIONS']);
  assert.equal(helpers.esJaladorSeleccionable('MOVIL SOLUTIONS', historical, true), true);
  assert.equal(helpers.esJaladorSeleccionable('STAND DE INVENTARIO', historical, true), false);
  assert.deepEqual(options({ jaladorNombre: 'STAND OPERATIVO' }), visible);
  assert.deepEqual(options(null), visible);

  assert.deepEqual(helpers.obtenerOpcionesJaladores([], null), []);
  assert.equal(helpers.esJaladorSeleccionable('Persona QA', [], false), true);
  assert.equal(helpers.esJaladorSeleccionable(' ', [], false), false);
});
