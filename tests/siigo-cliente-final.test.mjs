import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { caso, laboratorio } from "./iva-homologacion-local.mjs";
import { modules } from "./invoice-payments-test-helpers.mjs";

function financiado(nombre = "SUMASPAY") {
  const r = caso({ total: 1000000, soloFinanciera: true });
  r.clienteNombre = "Ana Pérez";
  r.plataformaCredito = nombre;
  r.fiscal.financieras[0].nombre = nombre;
  return r;
}

test("la factura del crédito identifica al comprador y asocia el pago bruto a cada financiera", async () => {
  for (const nombre of ["SUMASPAY", "PAYJOY", "ADDI", "OTRA ENTIDAD"]) {
    const local = laboratorio();
    const respuesta = await local.emitir(financiado(nombre));
    const [{ solicitud }] = local.envios;
    assert.deepEqual(solicitud.customer, { identification: "000001", branch_office: 0 });
    assert.deepEqual(solicitud.payments, [{ id: 910, value: 1000000 }]);
    assert.ok(solicitud.observations.includes(nombre + " COP 1000000.00"));
    assert.equal(solicitud.items[0].code, "001");
    assert.equal(solicitud.items[0].quantity, 1);
    assert.equal(respuesta.items[0].taxes[0].base_value, 840336.13);
    assert.equal(respuesta.items[0].taxes[0].value, 159663.87);
  }
});

test("datos incompletos o nombre de una de las financieras se rechazan antes de consultar Siigo", async () => {
  const venta = caso();
  venta.fiscal.financieras[0].nombre = "SUMASPAY";
  venta.fiscal.financieras[1].nombre = "ALO-CREDIT";
  const local = laboratorio();
  for (const cambio of [{ clienteNombre: "" }, { documentoNumero: " " }, { tipoDocumento: "?" },
    { clienteNombre: "SUMASPAY S.A.S." }, { clienteNombre: "Alo Credit" }]) {
    await assert.rejects(local.emitir({ ...venta, ...cambio }), /comprador final/i);
  }
  assert.deepEqual(local.historial, []);
  await local.emitir(venta);
  const [{ solicitud }] = local.envios;
  assert.match(solicitud.observations, /SUMASPAY COP 700000.00, ALO-CREDIT COP 700000.00/);
  assert.equal(solicitud.customer.identification, venta.documentoNumero);
});

// Proveedor aislado para controlar las respuestas de consulta, alta y recuperación del tercero.
const iva = modules({}).load("lib/iva.ts");
const codigo = ts.transpileModule(readFileSync(new URL("../lib/siigo.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function simularTercero(...pasos) {
  const api = {}, altas = [], consultas = [];
  const env = { SIIGO_API_BASE_URL: "https://local.invalid/v1", SIIGO_AUTH_URL: "https://local.invalid/auth",
    SIIGO_ACCESS_KEY: "prueba", SIIGO_USERNAME: "prueba", SIIGO_PARTNER_ID: "prueba" };
  runInNewContext(codigo, { exports: api, process: { env }, URL, URLSearchParams, Headers,
    require(id) { assert.equal(id, "@/lib/iva"); return iva; },
    async fetch(url, init) {
      const { origin, pathname, searchParams } = new URL(url);
      assert.equal(origin, "https://local.invalid");
      switch (pathname) {
        case "/auth": return Response.json({ access_token: "prueba" });
        case "/v1/taxes": return Response.json([{ id: 2131, type: "IVA", active: true, percentage: 19 }]);
        case "/v1/products": return Response.json({ results: [{ code: "001", active: true, taxes: [{ id: 2131 }] }] });
        case "/v1/document-types": return Response.json([{ id: 3971, active: true, automatic_number: true,
          decimals: true, discount_type: "Percentage" }]);
        case "/v1/payment-types": return Response.json([{ id: 910, name: "Efectivo", active: true, due_date: false }]);
        case "/v1/customers": {
          const paso = pasos.shift();
          if (init.method === "POST") altas.push(JSON.parse(init.body));
          else consultas.push(searchParams.get("identification"));
          return typeof paso === "number"
            ? Response.json({ message: "customers_service" }, { status: paso }) : Response.json(paso);
        }
        default: assert.fail("Ruta inesperada en prueba de terceros " + pathname);
      }
    },
  });
  return { emitir: api.createSiigoInvoiceForRegistro, consultas, altas, pasos };
}

test("un tercero inesperado, ausente o ambiguo detiene la emisión en consulta, alta y reintentos", async () => {
  const vacio = { results: [] }, tercero = { identification: "000001" }, otro = { identification: "123456" };
  for (const secuencia of [
    [{ results: [otro] }], [{ results: [tercero, tercero] }], [{ results: [{}] }],
    [{ results: [{ ...tercero, branch_office: 1 }] }], [{ results: [{ ...tercero, active: false }] }],
    [{ results: [{ ...tercero, id_type: { code: "31" } }] }],
    [{ results: [{ ...tercero, name: ["SUMASPAY", "S.A.S."] }] }],
    [vacio, otro], [vacio, {}], [vacio, 409, { results: [otro] }], [vacio, 400, vacio, otro],
    [vacio, 400, vacio, 409, { results: [otro] }],
  ]) {
    const local = simularTercero(...secuencia);
    await assert.rejects(local.emitir(financiado()), /conciliación|financiera/);
    assert.deepEqual(local.pasos, []);
    assert.ok(local.consultas.every(n => n === "000001"));
    for (const alta of local.altas) {
      assert.equal(alta.identification, "000001");
      assert.equal(alta.id_type, "13");
      assert.deepEqual(alta.name, ["Ana", "Pérez"]);
    }
  }
});

test("con varias sucursales se selecciona la única principal del comprador, sin crear terceros", async () => {
  const principal = { identification: "000001", id_type: { code: "13" }, branch_office: 0 };
  const local = simularTercero({ pagination: { total_results: 3 }, results: [
    { ...principal, branch_office: 2 }, principal, { ...principal, branch_office: 1 },
  ] });
  await assert.rejects(local.emitir({ ...financiado(), guardarControl: async control => {
    assert.equal(control.cliente, "000001");
    throw new Error("Principal confirmada antes del envío");
  } }), /Principal confirmada/);
  assert.deepEqual(local.altas, []);
  const conflicto = simularTercero({ results: [
    { ...principal, branch_office: 1 }, { ...principal, id_type: "31" },
  ] });
  await assert.rejects(conflicto.emitir(financiado()), /conciliación/);
});

test("un comprador NIT conserva su identificación y su dígito de verificación al crear el tercero", async () => {
  const local = simularTercero({ results: [] }, { identification: "900000001", id_type: { code: "31" } });
  const registro = { ...financiado(), tipoDocumento: "NIT", documentoNumero: "900000001-2",
    clienteNombre: "Comprador de prueba SAS", guardarControl: async control => {
      assert.equal(control.cliente, "900000001");
      throw new Error("Fin de prueba antes del envío");
    } };
  await assert.rejects(local.emitir(registro), /Fin de prueba/);
  assert.deepEqual(local.consultas, ["900000001"]);
  assert.equal(local.altas[0].check_digit, "2");
  assert.equal(local.altas[0].id_type, "31");
  assert.deepEqual(local.altas[0].name, [registro.clienteNombre]);
  const distinto = simularTercero({ results: [{ identification: "900000001", id_type: "31", check_digit: 1 }] });
  await assert.rejects(distinto.emitir(registro), /conciliación/);
});
