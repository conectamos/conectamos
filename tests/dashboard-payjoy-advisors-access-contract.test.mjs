import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = path => readFileSync(join(ROOT, path), "utf8");
const operations = read("app/dashboard/_components/operations-dashboard.tsx");
const dashboard = read("app/dashboard/page.tsx");
const accessControl = read("lib/access-control.ts");
const interactions = read("app/dashboard/_components/home-interactions.tsx");
const ast = ts.createSourceFile("operations.tsx", operations, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const panelNode = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "PayJoyAdvisorsPanel");
assert.ok(panelNode);
const panel = panelNode.getText(ast);
const jsxRuntime = { Fragment: Symbol("Fragment"), jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }) };
function evaluate(code, values = {}) {
  const compiled = ts.transpileModule(code, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  new Function("require", "exports", ...Object.keys(values), compiled)(name => {
    assert.equal(name, "react/jsx-runtime");
    return jsxRuntime;
  }, exports, ...Object.values(values));
  return exports.default;
}
function elements(node, type) {
  if (Array.isArray(node)) return node.flatMap(item => elements(item, type));
  if (!node || typeof node !== "object") return [];
  return [...(node.type === type ? [node] : []), ...elements(node.props?.children, type)];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (!node || typeof node === "boolean") return "";
  return typeof node === "object" ? text(node.props?.children) : String(node);
}
const renderPanel = evaluate(panel + "\nexport default PayJoyAdvisorsPanel;", {
  styles: new Proxy({}, { get: (_, key) => String(key) }),
  formatoNumero: String, DashboardIcon: () => null, HomeDetailDialog: "HomeDetailDialog",
});

test("el ranking PAYJOY conserva el control administrativo y el permiso del perfil seleccionado", () => {
  assert.match(dashboard, /const esAdmin = esRolAdministrativo\(session\.rolNombre\)/);
  assert.match(dashboard, /esAdmin=\{esAdmin\}/);
  assert.match(dashboard, /const puedeVerModuloPayJoy = puedeVerPayJoy\(session\)/);
  assert.match(dashboard, /puedeVerPayJoy=\{puedeVerModuloPayJoy\}/);
  assert.match(accessControl, /return esRolAdmin\(rolNombre\) \|\| esRolAuditor\(rolNombre\)/);
});

test("el panel y su contenido no se entregan cuando falta rol administrativo o permiso PayJoy", () => {
  const guards = [];
  function visit(node) {
    if (ts.isJsxExpression(node) && node.expression?.getText(ast).startsWith("esAdmin && puedeVerPayJoy &&"))
      guards.push(node.expression.getText(ast));
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(guards.length, 1);
  for (const esAdmin of [false, true]) for (const puedeVerPayJoy of [false, true]) {
    const result = evaluate("export default (" + guards[0] + ");", {
      esAdmin, puedeVerPayJoy, PayJoyAdvisorsPanel: "PayJoyAdvisorsPanel",
      commercial: { topAsesoresPayJoy: [{ nombre: "Asesor QA", total: 4 }] }, context: "Enero",
    });
    assert.equal(Boolean(result), esAdmin && puedeVerPayJoy);
    if (result) assert.equal(result.type, "PayJoyAdvisorsPanel");
  }
  assert.equal((operations.match(/<PayJoyAdvisorsPanel/g) || []).length, 1);
  assert.doesNotMatch(panel, /Datos no disponibles temporalmente|role="alert"/);
});

test("el ranking conserva diez asesores, una tabla semántica y cantidades sin montos", () => {
  const asesores = Array.from({ length: 15 }, (_, i) => ({
    nombre: "Asesor QA " + (i + 1), total: 30 - i, monto: 987654321,
  }));
  const tree = renderPanel({ asesores, context: "Enero" });
  const [table] = elements(tree, "table");
  assert.ok(table);
  assert.deepEqual(elements(table, "th").map(text), ["Posición", "Asesor", "Ventas"]);
  const [tbody] = elements(table, "tbody");
  const rows = elements(tbody, "tr");
  assert.equal(rows.length, 10);
  assert.deepEqual(elements(rows[0], "td").map(text), ["1", "Asesor QA 1", "30"]);
  assert.deepEqual(elements(rows[9], "td").map(text), ["10", "Asesor QA 10", "21"]);
  assert.doesNotMatch(text(table), /Asesor QA 11|987654321|\$/);
  assert.match(panel, /asesores\.slice\(0, 10\)/);
  assert.doesNotMatch(panel, /asesor\.monto|formatoPesos/);
});

test("Ver ranking conserva HomeDetailDialog accesible, cerrado hasta la apertura del usuario", () => {
  const tree = renderPanel({ asesores: [], context: "Enero · Todas las sedes" });
  const [dialog] = elements(tree, "HomeDetailDialog");
  assert.ok(dialog);
  assert.equal(dialog.props.buttonLabel, "Ver ranking");
  assert.equal(dialog.props.title, "Top asesores PAYJOY");
  assert.equal(dialog.props.context, "Enero · Todas las sedes");
  assert.match(text(dialog), /Sin asesores con ventas PAYJOY/);
  assert.equal(elements(dialog, "table").length, 0);
  const start = interactions.indexOf("export function HomeDetailDialog(");
  const end = interactions.indexOf("\nexport function HomeProfile(", start);
  const implementation = interactions.slice(start, end);
  assert.match(implementation, /<button[^>]*type="button"[^>]*onClick=/);
  assert.match(implementation, /dialog\.current\?\.showModal\(\)/);
  assert.match(implementation, /<dialog[^>]*aria-labelledby=[^>]*aria-describedby=/);
  assert.doesNotMatch(implementation.match(/<dialog[^>]*>/)?.[0] ?? "", /\sopen(?:=|\s|>)/);
  assert.match(implementation, /onClose=.*trigger\.current\?\.focus\(\)/);
});
