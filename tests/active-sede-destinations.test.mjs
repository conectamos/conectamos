import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const sedes = [
  { id: 1, nombre: 'BODEGA PRINCIPAL', activa: true },
  { id: 2, nombre: 'SEDE ACTIVA', activa: true },
  { id: 3, nombre: 'SEDE RETIRADA', activa: false },
  { id: 4, nombre: 'VENTAS', activa: true },
  { id: 5, nombre: 'SEDE RESPUESTA ANTERIOR' },
];
const operativa = nombre => nombre !== 'VENTAS';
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
    '@/lib/prisma': { __esModule: true, default: { sede: { findMany: async args => { query = args; return sedes.map(sede => Object.fromEntries(Object.keys(args.select).map(key => [key, sede[key]]))); } } } },
  };
  const loadedModule = { exports: {} };
  new Function('require', 'module', 'exports', output)(name => { assert.ok(name in imports); return imports[name]; }, loadedModule, loadedModule.exports);
  const response = await loadedModule.exports.GET(); const data = await response.json();
  assert.equal(response.status, 200); assert.equal(query.where, undefined);
  assert.deepEqual(query.select, { id: true, nombre: true, activa: true });
  assert.deepEqual(query.orderBy, orden);
  assert.deepEqual(data.map(sede => sede.id), sedes.map(sede => sede.id)); assert.equal(data.find(sede => sede.id === 3).activa, false);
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
    session: { sedeNombre: 'SEDE ACTIVA' },
    PUNTOS_VENTA_EXCLUIDOS: new Set(['VENTAS', 'BODEGA PRINCIPAL']),
    registroEditando: null,
  };
  const path = 'app/vendedor/registros/workspace.tsx';
  assert.deepEqual(readVariable(path, 'puntosVenta', vars), ['SEDE RESPUESTA ANTERIOR', 'SEDE ACTIVA']);
  assert.deepEqual(
    readVariable(path, 'puntosVenta', { ...vars, session: { sedeNombre: 'SEDE RETIRADA' }, registroEditando: { puntoVenta: 'SEDE RETIRADA' } }),
    ['SEDE RESPUESTA ANTERIOR', 'SEDE ACTIVA', 'SEDE RETIRADA'],
  );
});
