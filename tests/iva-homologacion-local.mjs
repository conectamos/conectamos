// Entorno sin sockets. El adaptador se carga en un contexto nuevo en cada ensayo.
// La única función fetch del contexto contesta con objetos en memoria. No lee .env.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import ts from "typescript";
import { modules } from "./invoice-payments-test-helpers.mjs";

const origen = "https://pruebas-conectamos.invalid";
const entorno = Object.freeze({
  SIIGO_API_BASE_URL: origen + "/v1", SIIGO_AUTH_URL: origen + "/auth",
  SIIGO_USERNAME: "simulado", SIIGO_ACCESS_KEY: "sin-acceso",
  SIIGO_PARTNER_ID: "ConectamosQA", SIIGO_CREDIT_NOTE_DOCUMENT_ID: "3978",
});
const fuente = readFileSync(new URL("../lib/siigo.ts", import.meta.url), "utf8");
const codigo = ts.transpileModule(fuente, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const iva = modules({}).load("lib/iva.ts");
const regla = { id: 1, categoria: "TELEFONIA", desde: "2027-01-01", porcentaje: 19,
  tratamiento: "GRAVADO", codigoSiigo: "001", impuestoSiigoId: 2131 };
export const facturaId = "00000000-0000-4000-8000-000000000001";
export const notaId = "00000000-0000-4000-8000-000000000002";
const aCentavos = n => Math.round(n * 100);

export function caso({ total = 1700000, descuento = 0, servicio = 0, contado = false, soloFinanciera = false,
  comisionFinanciera = 50000 } = {}) {
  const inicial = contado ? total : soloFinanciera ? 0 : 300000;
  const credito = total - inicial;
  const importes = {
    precioFinal: total, descuento, servicio, detalleServicio: "Servicio ficticio", descripcion: "Equipo QA",
    comision: 10000, salida: 5000, costoBruto: 1190000, costoContable: 1000000,
    pagos: [{ tipo: "EFECTIVO", valor: contado || soloFinanciera ? inicial : 100000 },
      { tipo: "TRANSFERENCIA", valor: contado || soloFinanciera ? 0 : 200000 }],
    financieras: contado ? [] : soloFinanciera ? [{valorBruto:credito, valorNeto:credito-comisionFinanciera}] : [
      { valorBruto: 700000, valorNeto: 700000 },
      { valorBruto: credito - 700000, valorNeto: credito - 700000 - comisionFinanciera },
    ],
  };
  const fiscal = iva.liquidarVenta(importes, regla, { ...regla, id: 2, categoria: "SERVICIO",
    porcentaje: 0, tratamiento: "EXCLUIDO", codigoSiigo: "QAEXCL", impuestoSiigoId: null });
  return {
    id: 6, ventaIdRelacionada: 51, creado: "2027-01-31", siigoIdempotencyKey: "CONECTAMOSFVV51",
    createdAt: "2027-01-31T18:00:00Z", tipoProducto: "TELEFONIA",
    tipoDocumento: "CC", documentoNumero: "000001", clienteNombre: "Comprador simulado",
    plataformaCredito: contado ? "CONTADO" : "CREDITO", cuotaInicial: inicial,
    medioPago1Valor: importes.pagos[0].valor, medioPago2Valor: importes.pagos[1].valor,
    financierasDetalle: importes.financieras.map((f, i) => ({ creditoAutorizado: f.valorBruto, cuotaInicial: i ? 0 : inicial })),
    fiscal: { ...fiscal, ventaId: 51, registroId: 6, descripcion: importes.descripcion,
      serial: "000000000000001", fecha: "2027-01-31", pagos: importes.pagos, financieras: importes.financieras },
    sede: { id: 1, nombre: "SEDE QA", siigoEnabled: true, siigoStampSend: true, siigoMailSend: false,
      siigoInvoiceDocumentId: 3971, siigoPaymentTypeId: 910, siigoPaymentDueDays: 0,
      siigoCostCenterId: 100, siigoSellerId: 103, siigoDefaultStateCode: "73", siigoDefaultCityCode: "73001" },
  };
}

// Referencia aritmética independiente. Si existe taxed_price, el IVA es el
// residual del total. Para price se ensayan dos órdenes de redondeo.
function calcularItem(item, tipo, redondearAntes) {
  assert.equal(item.quantity, 1);
  const gravado = item.taxes.length === 1;
  if (gravado) assert.equal(item.taxes[0].id, 2131);
  const descuento = aCentavos(tipo === "Percentage" ? item.price * (item.discount || 0) / 100 : item.discount || 0);
  const incluido = item.taxed_price != null;
  if (incluido) assert.equal(descuento, 0);
  const base = incluido ? Math.round(aCentavos(item.taxed_price) * 100 / 119) : aCentavos(item.price) - descuento;
  const valor = !gravado ? 0 : incluido ? aCentavos(item.taxed_price) - base
    : Math.round((redondearAntes ? base / 100 : item.price - descuento / 100) * 19);
  return {
    code: item.code, quantity: item.quantity, price: (base + descuento) / 100, total: (base + valor) / 100,
    discount: { value: descuento / 100, percentage: tipo === "Percentage" ? item.discount || 0 : 0 },
    taxes: gravado ? [{ id: 2131, percentage: 19, value: valor / 100, base_value: base / 100 }] : [],
  };
}

export function laboratorio(opciones = {}) {
  const historial = [], envios = [], notas = [], respuestas = new Map();
  let dia = "2027-01-31", original, controlFactura;
  const env = { ...entorno, SIIGO_MEDIOS_VENTA_JSON: opciones.mapa ?? JSON.stringify({1:{TRANSFERENCIA:915,VOUCHER:913}}) };
  const tipoFV = { id: 3971, automatic_number: true, active: true, decimals: true, discount_type: "Percentage", ...opciones.fv };
  const tipoNC = { id: 3978, automatic_number: true, active: true, ...opciones.nc };
  class Reloj extends Date {
    static now() { return Date.parse(dia + "T18:30:00.000Z"); }
    constructor(...args) { super(...(args.length ? args : [Reloj.now()])); }
  }
  const interceptar = async (ruta, init) => {
    const url = new URL(ruta), headers = new Headers(init.headers);
    assert.equal(url.origin, origen);
    assert.equal(headers.get("Partner-Id"), entorno.SIIGO_PARTNER_ID);
    const operacion = init.method + " " + url.pathname;
    historial.push(operacion);
    if (operacion === "POST /auth") return Response.json({ access_token: "ficticio" });
    assert.equal(headers.get("Authorization"), "Bearer ficticio");
    if (init.method === "GET") {
      assert.equal(init.body, undefined);
      assert.equal(headers.has("Idempotency-Key"), false);
      const detalle = /^\/v1\/credit-notes\/([^/]+)$/.exec(url.pathname);
      if (detalle) {
        const id = decodeURIComponent(detalle[1]).toLowerCase();
        const nota = notas.find(n => n.id?.toLowerCase() === id);
        return nota ? Response.json(nota) : Response.json({ error: "Nota no encontrada" }, { status: 404 });
      }
      switch (url.pathname) {
        case "/v1/taxes": return Response.json([{ id: 2131, type: "IVA", percentage: 19, active: true, ...opciones.impuesto }]);
        case "/v1/document-types": return Response.json([url.searchParams.get("type") === "NC" ? tipoNC : tipoFV]);
        case "/v1/customers": return Response.json({ results: [{ identification: "000001", branch_office: 0, active: true }] });
        case "/v1/invoices/" + facturaId: return Response.json(original);
        case "/v1/credit-notes": return Response.json({ results: notas });
        case "/v1/products":
          assert.equal(url.searchParams.get("code"), "001");
          return Response.json({ results: [{ code: "001", active: true, taxes:[{id:2131}], ...opciones.producto }] });
        case "/v1/payment-types": {
          const tipo = url.searchParams.get("document_type");
          assert.ok(["FV","NC"].includes(tipo));
          return Response.json([
            {id:910,active:true,name:"Efectivo",due_date:false,...opciones.efectivo},
            {id:911,active:true,name:"Crédito",due_date:true},
            {id:915,active:true,name:"Transferencia",due_date:false,...opciones.transferencia?.[tipo]},
            {id:913,active:true,name:"Tarjeta",due_date:false},
          ]);
        }
        default: assert.fail("Consulta local no prevista " + operacion);
      }
    }
    assert.ok(["POST /v1/invoices","POST /v1/credit-notes"].includes(operacion), "Ruta de escritura no simulada " + operacion);
    const clave = headers.get("Idempotency-Key");
    assert.match(clave, /^[A-Za-z0-9]{1,30}$/);
    const solicitud = JSON.parse(init.body), esNota = url.pathname.endsWith("credit-notes");
    assert.equal(solicitud.mail?.send ?? false, false);
    assert.equal(solicitud.stamp?.send, true); // Solo se observa el JSON, nunca se transmite.
    envios.push({ clave, solicitud });
    if (respuestas.has(clave)) return Response.json(respuestas.get(clave));
    const modalidad = esNota ? tipoNC.discount_type ?? tipoFV.discount_type : tipoFV.discount_type;
    const items = solicitud.items.map(i => calcularItem(i, modalidad, opciones.redondearAntes));
    const respuesta = {
      ...solicitud, id: esNota ? notaId : facturaId, name: esNota ? "NC-QA-1" : "FV-QA-1",
      number: solicitud.number || 1, date: dia, items,
      total: items.reduce((s, item) => s + aCentavos(item.total), 0) / 100,
      stamp: esNota ? {status:"Accepted", cude:"SIMULADO"} : {status:opciones.estado || "Accepted", cufe:"SIMULADO"},
      ...(esNota && { invoice: { id: solicitud.invoice, name:"FV-QA-1" }, customer:structuredClone(original.customer) }),
    };
    opciones.alResponder?.(respuesta, esNota);
    respuestas.set(clave, respuesta);
    if (esNota) notas.push(respuesta);
    else original = respuesta;
    return Response.json(respuesta, { status: 201 });
  };
  const api = {};
  runInNewContext(codigo, { exports: api, process: {env}, URL, URLSearchParams, Headers, Date: Reloj,
    setTimeout: fn => fn(), fetch: interceptar, require(id) {
      assert.equal(id, "@/lib/iva");
      return iva;
    } }, { filename: "lib/siigo.ts", timeout: 4000 });
  return { api, historial, envios, notas, tipoFV, tipoNC,
    get original() { return original; },
    get controlFactura() { return structuredClone(controlFactura); },
    fecha(nueva) { dia = nueva; },
    emitir: r => api.createSiigoInvoiceForRegistro({ ...r, guardarControl: async control => {
      controlFactura = structuredClone(control);
    } }),
    anular: r => api.createSiigoCreditNoteForRegistro({ ...r, control:controlFactura, siigoIdempotencyKey:"CONECTAMOSNCV51" }, facturaId),
  };
}
