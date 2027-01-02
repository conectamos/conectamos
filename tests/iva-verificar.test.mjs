import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { modules, admin } from "./invoice-payments-test-helpers.mjs";

const regla = { categoria: "TELEFONIA", desde: "2090-01-01", porcentaje: 19, tratamiento: "GRAVADO",
  codigoSiigo: "001", impuestoSiigoId: 2131, motivo: "Observación interna" };
const sede = { id: 1, nombre: "ONLINE", siigoEnabled: true, siigoStampSend: true,
  siigoInvoiceDocumentId: 1, siigoPaymentTypeId: 910, siigoSellerId: 3,
  siigoPaymentDueDays: 0, siigoCostCenterId: 100 };

function laboratorio({ session = admin, falla = false } = {}) {
  const solicitudes = [];
  const catalogos = {
    "/taxes": [{ id: 2131, name: "IVA", type: "IVA", percentage: 19, active: true }],
    "/products": { results: [{ code: regla.codigoSiigo, active: true, taxes: [{ id: 2131 }] }] },
    "/payment-types": [{ id: 910, active: true, due_date: false, name: "Efectivo" }],
    "/document-types": [{ id: 1, active: true, decimals: true, discount_type: "Percentage",
      automatic_number: true, cost_center: 100 }],
    "/users": [{ id: 3, active: true }],
    "/cost-centers": [{ id: 100, active: true }],
  };
  const sedes = [sede, { id: 2, nombre: "STAND DE PRUEBA" }, { id: 3, nombre: "MOVIL SOLUTIONS" }];
  const consultas = [];
  const prisma = { sede: { findMany: async ({ where }) => {
    consultas.push(where);
    return sedes;
  } } };
  const siigo = {};
  const js = ts.transpileModule(readFileSync(new URL("../lib/siigo.ts", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  // Aislar la API y las credenciales, incluso si la máquina tiene un .env.
  const iva = modules({}).load("lib/iva.ts");
  const fetch = async (url, opciones) => {
    const u = new URL(url);
    assert.equal(u.origin, "https://pruebas.invalid");
    if (u.pathname === "/auth") return Response.json({ access_token: "simulado" });
    const recurso = u.pathname.slice(3);
    solicitudes.push({ metodo: opciones.method, recurso, query: u.searchParams });
    assert.ok(Object.hasOwn(catalogos, recurso));
    assert.equal(opciones.body, undefined);
    if (falla) return Response.json({ message: "detalle privado" }, { status: 403 });
    return Response.json(catalogos[recurso]);
  };
  new Function("exports", "require", "fetch", "process", js)(siigo, id => {
    assert.equal(id, "@/lib/iva"); return iva;
  }, fetch, { env: { SIIGO_API_BASE_URL: "https://pruebas.invalid", SIIGO_PARTNER_ID: "local",
    SIIGO_ACCESS_KEY: "local", SIIGO_USERNAME: "local" } });
  const api = modules(prisma, { session, mocks: { "@/lib/siigo": siigo } }).load("app/api/iva/verificar/route.ts");
  const post = (cuerpo = regla, headers = {}) => api.POST(new Request("http://localhost/api/iva/verificar", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(cuerpo),
  }));
  return { post, catalogos, solicitudes, consultas, sedes };
}

test("la revisión consulta solo catálogos, conserva el código y atribuye el stand al emisor ONLINE", async () => {
  const l = laboratorio();
  const res = await l.post();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /no-store/);
  const salida = await res.json();
  assert.deepEqual(salida.ejemplo, { base: 1428571.43, neto: 1428571.43, iva: 271428.57, total: 1700000 });
  assert.deepEqual(l.consultas, [{ activa: true, eliminadoEn: null, soloInventarioPorCobrar: false }]);
  assert.deepEqual(l.solicitudes.map(s => s.recurso).sort(), Object.keys(l.catalogos).sort());
  assert.ok(l.solicitudes.every(s => s.metodo === "GET"));
  assert.equal(l.solicitudes.find(s => s.recurso === "/products").query.get("code"), regla.codigoSiigo);
  assert.deepEqual(salida.alertas, []);
  assert.equal(salida.sedes.length, 2);
  assert.deepEqual(salida.sedes[1], { sede: "STAND DE PRUEBA", emisor: "ONLINE", avisos: [] });
  assert.doesNotMatch(JSON.stringify(salida), /Observación interna|simulado|siigoSellerId/);
});

test("el código de servicio conserva sus caracteres especiales y no se sustituye por el de los equipos", async () => {
  const l = laboratorio();
  const codigoSiigo = "SERVICIO / 01&2";
  l.catalogos["/products"].results[0].code = codigoSiigo;
  const res = await l.post({ ...regla, categoria: "SERVICIO", codigoSiigo });
  assert.equal(res.status, 200);
  assert.equal(l.solicitudes.find(s => s.recurso === "/products").query.get("code"), codigoSiigo);
  assert.deepEqual((await res.json()).alertas, []);
});

test("la verificación del producto 001 detecta impuestos ausentes, diferentes o adicionales aunque exista otro IVA al 19 %", async () => {
  const l = laboratorio();
  l.catalogos["/taxes"].push({ id: 22360, name: "IVA servicios", type: "IVA", percentage: 19, active: true });
  const producto = l.catalogos["/products"].results[0];
  for (const taxes of [undefined, [], [{id: 22360}], [{id: 2131}, {id: 2133}], [null, {id: 2131}]]) {
    producto.taxes = taxes;
    const r = await l.post({ ...regla, categoria: "ELECTRODOMESTICO" });
    assert.equal(r.status, 200);
    assert.match((await r.json()).alertas.join(" "), /impuesto|IVA/i);
  }
  producto.taxes = [{id: 2131}];
  assert.deepEqual((await (await l.post()).json()).alertas, []);
  assert.match((await (await l.post({...regla, impuestoSiigoId: 22360})).json()).alertas.join(" "), /impuesto|IVA/i);
});

test("se vuelven a comprobar tarifa, producto, facturación electrónica, medios y decimales", async () => {
  const l = laboratorio();
  assert.equal((await l.post()).status, 200);
  l.catalogos["/taxes"][0].percentage = 5;
  l.catalogos["/products"].results[0].active = false;
  l.catalogos["/payment-types"][0].active = false;
  Object.assign(l.catalogos["/document-types"][0], { decimals: false, discount_type: "Unknown" });
  l.sedes[0] = { ...sede, siigoStampSend: false };
  const salida = await (await l.post()).json();
  assert.equal(salida.alertas.length, 2);
  for (const s of salida.sedes) {
    for (const motivo of [/electrónico/, /decimales/, /descuentos/, /pago/])
      assert.match(s.avisos.join(" "), motivo);
  }
  assert.equal(l.solicitudes.filter(s => s.recurso === "/taxes").length, 2);
});

test("la revisión por sede distingue los catálogos de vendedor, centro, medio y numeración manual", async () => {
  const l = laboratorio();
  const avisos = async () => {
    const res = await l.post();
    assert.equal(res.status, 200);
    const { sedes } = await res.json();
    assert.equal(sedes.length, 2);
    assert.deepEqual(sedes[1].avisos, sedes[0].avisos);
    return sedes[0].avisos.join(" ");
  };
  const doc = l.catalogos["/document-types"][0];
  doc.discount_type = "Value";
  assert.equal(await avisos(), "");
  l.catalogos["/users"][0].active = false;
  l.catalogos["/cost-centers"][0].active = false;
  doc.automatic_number = false;
  const inactivos = await avisos();
  assert.match(inactivos, /vendedor/i);
  assert.match(inactivos, /centro/i);
  assert.match(inactivos, /consecutivo|numeraci[oó]n/i);
  l.catalogos["/users"][0].active = true;
  l.catalogos["/cost-centers"][0].active = true;
  doc.automatic_number = true;
  doc.cost_center = 116;
  l.catalogos["/payment-types"][0].due_date = true;
  const inconsistencias = await avisos();
  assert.match(inconsistencias, /centro/i);
  assert.match(inconsistencias, /pago|efectivo|vencimiento/i);
  doc.cost_center = 100;
  l.catalogos["/payment-types"][0].due_date = false;
  l.catalogos["/payment-types"][0].name = "Transferencia";
  assert.match(await avisos(), /pago|efectivo/i);
  l.catalogos["/payment-types"][0].name = "Efectivo";
  assert.equal(await avisos(), "");
  assert.ok(l.solicitudes.every(s => s.metodo === "GET"));
});

test("los centros compartidos se advierten por emisor habilitado, sin contar dos veces ONLINE por sus stands", async () => {
  const l = laboratorio();
  const documentos = l.catalogos["/document-types"];
  l.catalogos["/cost-centers"].push({ id: 110, active: true });
  for (const id of [6, 8]) {
    documentos.push({ ...documentos[0], id, cost_center: null });
    l.sedes.push({ ...sede, id, nombre: "Sede " + id, siigoInvoiceDocumentId: id, siigoCostCenterId: 110 });
  }
  l.sedes.push(
    { ...sede, id: 9, nombre: "Punto auxiliar", codigo: "STAND-QA", siigoCostCenterId: 110 },
    { ...sede, id: 10, nombre: "Punto no emisor", siigoCostCenterId: 110, siigoEnabled: false },
  );
  const antes = structuredClone(l.sedes);
  const res = await l.post();
  assert.equal(res.status, 200);
  const resultado = await res.json();
  const compartidos = resultado.sedes.filter(s => s.avisos.some(a => a.includes("compartido")));
  assert.deepEqual(compartidos.map(s => s.sede), ["Sede 6", "Sede 8"]);
  assert.match(compartidos[0].avisos.join(" "), /110 compartido con Sede 8\./);
  assert.match(compartidos[1].avisos.join(" "), /110 compartido con Sede 6\./);
  const online = resultado.sedes.filter(s => s.emisor === "ONLINE");
  assert.equal(online.length, 3);
  assert.ok(online.every(s => s.avisos.length === 0));
  assert.deepEqual(l.sedes, antes);
  assert.ok(l.solicitudes.every(s => s.metodo === "GET"));
});

test("la verificación rechaza usuarios y datos inválidos sin consultar Siigo ni la base", async () => {
  for (const session of [null, { ...admin, rolNombre: "AUDITOR", perfilTipo: "AUDITOR" }]) {
    const l = laboratorio({ session });
    assert.equal((await l.post()).status, session ? 403 : 401);
    assert.equal(l.solicitudes.length + l.consultas.length, 0);
  }
  const l = laboratorio();
  assert.equal((await l.post({ ...regla, porcentaje: 0 })).status, 400);
  assert.equal((await l.post({ ...regla, codigoSiigo: "002" })).status, 400);
  assert.equal((await l.post(regla, { "sec-fetch-site": "cross-site" })).status, 400);
  assert.equal(l.solicitudes.length + l.consultas.length, 0);
});

test("el fallo del catálogo no se presenta como éxito ni revela la respuesta original", async () => {
  const l = laboratorio({ falla: true });
  const res = await l.post();
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /detalle privado|access_token/);
});

async function formularioPrueba(consultar) {
  const { jsx, jsxs, Fragment } = await import("react/jsx-runtime");
  const source = readFileSync(new URL("../app/dashboard/iva/reglas.tsx", import.meta.url), "utf8");
  const codigo = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  const solicitudes = [];
  const entradas = [];
  let reseteos = 0;
  const formulario = { reportValidity: () => true, reset() { reseteos++; } };
  const estado = [];
  let i = 0;
  const dependencias = {
    "react/jsx-runtime": { jsx, jsxs, Fragment },
    react: {
      useState(inicial) {
        const n = i++;
        if (!(n in estado)) estado[n] = n === 0 ? [] : inicial;
        return [estado[n], valor => { estado[n] = valor; }];
      },
      useEffect() {},
    },
    "./iva.module.css": {},
    "@/lib/iva": modules({}).load("lib/iva.ts"),
  };
  const peticion = async (ruta, opciones) => {
    solicitudes.push([ruta, opciones.method]);
    const entrada = JSON.parse(opciones.body);
    entradas.push(entrada);
    if (consultar && ruta.endsWith("/verificar")) return consultar(entrada);
    return Response.json(ruta.endsWith("/verificar") ? {
      ejemplo: { total: 1700000, neto: 1428571.43, iva: 271428.57 }, alertas: [], sedes: [],
    } : { reglas: [] });
  };
  const salida = {};
  new Function("exports", "require", "fetch", "FormData", codigo)(
    salida, nombre => dependencias[nombre], peticion, class {
      get(clave) {
        const props = campo(clave).props;
        return props.value ?? props.defaultValue ?? regla[clave];
      }
    },
  );
  function elementos(nodo) {
    if (Array.isArray(nodo)) return nodo.flatMap(elementos);
    if (!nodo?.props) return [];
    return [nodo, ...elementos(nodo.props.children)];
  }
  function render() {
    i = 0;
    return elementos(salida.default());
  }
  const campo = nombre => render().find(e => e.props.name === nombre);
  const cambiar = (nombre, value) => {
    campo(nombre).props.onChange({ target: { value } });
    render().find(e => e.type === "form").props.onChange();
  };
  cambiar("categoria", "TELEFONIA");
  cambiar("tratamiento", "GRAVADO");
  cambiar("porcentaje", "19");
  return { render, formulario, solicitudes, entradas, campo, cambiar, reseteos: () => reseteos };
}

test("el formulario preselecciona 001 para bienes al 19 %, pide el ID y limpia los datos al cambiar de regla", async () => {
  const { campo, cambiar, render, solicitudes } = await formularioPrueba();
  for (const categoria of ["TELEFONIA", "ELECTRODOMESTICO"]) {
    cambiar("categoria", categoria);
    const producto = campo("codigoSiigo");
    const impuesto = campo("impuestoSiigoId");
    assert.equal(producto.props.defaultValue, "001");
    assert.equal(producto.props.readOnly, true);
    assert.equal(producto.props.disabled, undefined);
    assert.equal(impuesto.props.required, true);
    assert.equal(impuesto.props.defaultValue ?? impuesto.props.value, undefined);
    assert.ok(render().some(e => e.props.id === impuesto.props["aria-describedby"]));
    assert.ok(render().some(e => e.type === "strong" && e.props.children === "2131"));
    cambiar("categoria", "SERVICIO");
    assert.notEqual(campo("codigoSiigo").key, producto.key);
    assert.notEqual(campo("impuestoSiigoId").key, impuesto.key);
    assert.equal(campo("codigoSiigo").props.defaultValue, "");
    assert.equal(campo("codigoSiigo").props.readOnly, false);
    assert.equal(campo("impuestoSiigoId").props["aria-describedby"], undefined);
  }
  cambiar("categoria", "TELEFONIA");
  const clave19 = campo("impuestoSiigoId").key;
  cambiar("porcentaje", "5");
  assert.notEqual(campo("impuestoSiigoId").key, clave19);
  assert.equal(campo("codigoSiigo").props.readOnly, false);
  cambiar("porcentaje", "19.00");
  assert.equal(campo("codigoSiigo").props.defaultValue, "001");
  cambiar("tratamiento", "EXCLUIDO");
  assert.equal(campo("codigoSiigo").props.defaultValue, "");
  assert.equal(campo("impuestoSiigoId").props.disabled, true);
  cambiar("tratamiento", "EXENTO");
  assert.equal(campo("codigoSiigo").props.readOnly, false);
  assert.equal(campo("impuestoSiigoId").props.required, true);
  cambiar("tratamiento", "GRAVADO");
  assert.equal(campo("porcentaje").props.value, "");
  assert.equal(campo("codigoSiigo").props.defaultValue, "");
  assert.deepEqual(solicitudes, []);
});

test("una inconsistencia de producto e impuesto llega al panel y se limpia al corregir la regla", async () => {
  const l = laboratorio();
  l.catalogos["/products"].results[0].taxes = [{id: 22360}];
  const {render, cambiar, formulario, solicitudes} = await formularioPrueba(l.post);
  render().find(e => e.props.children === "Verificar en Siigo").props.onClick({currentTarget: {form: formulario}});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(render().some(e => e.props.role === "alert" && /IVA|impuesto/i.test(e.props.children)));
  assert.deepEqual(solicitudes, [["/api/iva/verificar", "POST"]]);
  cambiar("porcentaje", "5");
  assert.equal(render().some(e => e.props.role === "alert"), false);
});

test("el botón de consulta de administración no envía el formulario ni programa la regla", async () => {
  const { render, formulario, solicitudes, entradas, campo, reseteos } = await formularioPrueba();
  const boton = render().find(e => e.props.children === "Verificar en Siigo");
  assert.equal(boton.props.type, "button");
  boton.props.onClick({ currentTarget: { form: formulario } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(solicitudes, [["/api/iva/verificar", "POST"]]);
  assert.deepEqual(entradas, [regla]);
  assert.equal(reseteos(), 0);
  const resultado = () => render().find(e => e.props["aria-label"] === "Resultado de la consulta");
  assert.ok(resultado());
  render().find(e => e.type === "form").props.onChange();
  assert.equal(resultado(), undefined);
  render().find(e => e.type === "form").props.onSubmit({ preventDefault() {}, currentTarget: formulario });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(solicitudes[1], ["/api/iva/reglas", "POST"]);
  assert.equal(reseteos(), 1);
  assert.equal(campo("categoria").props.value, "");
  assert.equal(campo("codigoSiigo").props.defaultValue, "");
  assert.equal(campo("impuestoSiigoId").props.disabled, true);
});
