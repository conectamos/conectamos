import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import { configuracion, emisores, movil, online, perfiles } from "./iva-sedes-local.mjs";

const origen = "https://homologacion.invalid";
const consecutivo = 80421;
const total = 1700000;
const regla = { id: 1, categoria: "TELEFONIA", desde: "2027-01-01", tratamiento: "GRAVADO",
  porcentaje: 19, codigoSiigo: "001", impuestoSiigoId: 2131 };

class FechaPrueba extends Date {
  constructor(...args) { super(...(args.length ? args : [FechaPrueba.now()])); }
  static now() { return Date.parse("2027-02-01T03:00:00Z"); } // Aún enero en Bogotá.
}

// El módulo no dispone de red, credenciales del proceso, Prisma ni imports sin simular.
function compilar(ruta) {
  const texto = readFileSync(new URL("../" + ruta, import.meta.url), "utf8");
  const js = ts.transpileModule(texto, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  return (imports = {}, fetch = () => assert.fail("No se permite red")) => {
    const exports = {};
    runInNewContext(js, {
      exports, fetch, Headers, URL, URLSearchParams, Date: FechaPrueba,
      process: { env: { SIIGO_API_BASE_URL: origen, SIIGO_USERNAME: "local",
        SIIGO_MEDIOS_VENTA_JSON: JSON.stringify(Object.fromEntries(emisores.map(p => [p.id, {TRANSFERENCIA:915,VOUCHER:913}]))),
        SIIGO_ACCESS_KEY: "local", SIIGO_PARTNER_ID: "local" } },
      require: id => {
        assert.ok(Object.hasOwn(imports, id), "Dependencia no simulada " + id);
        return imports[id];
      },
    }, { filename: ruta });
    return exports;
  };
}
const iva = compilar("lib/iva.ts")();
const cargarSiigo = compilar("lib/siigo.ts");
const cargarRuta = compilar("app/api/facturador/siigo/route.ts");
const clasificarIphone = compilar("lib/iva-utilidad-equipo.ts")();
const pausaEmision = compilar("lib/iva-pausa-emision.ts")({ "@/lib/iva-utilidad-equipo": clasificarIphone });

function solicitud(p, id) {
  const pagos = [{tipo: "TRANSFERENCIA", valor: 100000}, {tipo: "VOUCHER", valor: 200000}];
  const financieras = [{valorBruto: 700000, valorNeto: 680000}, {valorBruto: 700000, valorNeto: 670000}];
  const fiscal = p.lote ? { total, lineas: [iva.liquidarLinea(regla, "Móvil QA", total)] }
    : iva.liquidarVenta({ precioFinal: total, descripcion: "Móvil QA", descuento: 0, servicio: 0,
      detalleServicio: "", costoBruto: 1190000, costoContable: 1000000, pagos, financieras,
      comision: 0, salida: 0 }, regla, null, { fecha: "2027-01-31", esIphone: false });
  return { id, ventaIdRelacionada: id, puntoVenta: p.nombre, sede: configuracion(p),
    fiscal: p.lote ? fiscal : {...fiscal,pagos,financieras},
    clienteNombre: "Cliente de simulación", tipoDocumento: "CC", documentoNumero: "222222",
    ...(p.lote ? { siigoIdempotencyKey: "CSTAND" + id + "N1", siigoPaymentDueDays: p.dias,
      plataformaCredito: "FACTURA INVENTARIO STAND" }
      : { siigoIdempotencyKey: "CONECTAMOSFVV" + id, plataformaCredito: "FINANCIERA",
        medioPago1Tipo: "TRANSFERENCIA", medioPago1Valor: 100000, medioPago2Tipo: "VOUCHER", medioPago2Valor: 200000,
        cuotaInicial: 300000, financierasDetalle: financieras.map((f,i) =>
          ({ creditoAutorizado: f.valorBruto, cuotaInicial: i ? 0 : 300000 })) }) };
}

function simulador() {
  const peticiones = [], facturas = [], usados = new Set();
  // Una sola secuencia por comprobante, incluso cuando seis perfiles usan ONLINE.
  const siguientes = new Map(emisores.map(p => [p.fv, consecutivo]));
  const api = cargarSiigo({ "@/lib/iva": iva }, async (url, opciones) => {
    const u = new URL(url);
    assert.equal(u.origin, origen);
    const operacion = opciones.method + " " + u.pathname;
    peticiones.push(operacion);
    switch (operacion) {
      case "POST /auth":
        assert.equal(JSON.parse(opciones.body).username, "local");
        return Response.json({ access_token: "local" });
      case "GET /v1/taxes":
        return Response.json([{ id: 2131, type: "IVA", percentage: 19, active: true }]);
      case "GET /v1/products":
        assert.equal(u.searchParams.get("code"), "001");
        return Response.json({results:[{code:"001",active:true,tax_included:false,tax_classification:"Taxed",
          taxes:[{id:2131,type:"IVA",percentage:19}]}]});
      case "GET /v1/payment-types":
        return Response.json([910,911,913,915].map(id => ({id,active:true,due_date:id===911,
          name:id===910 ? "Efectivo" : "Medio QA"})));
      case "GET /v1/document-types":
        assert.equal(u.searchParams.get("type"), "FV");
        return Response.json(emisores.map(p => ({ id: p.fv, active: true, decimals: true,
          electronic_type: "ElectronicInvoice", cost_center: true, cost_center_default: p.predeterminado,
          discount_type: "Percentage", automatic_number: p.automatico, consecutive: siguientes.get(p.fv) })));
      case "GET /v1/customers":
        return Response.json({ results: [{ identification: "222222" }] });
      case "POST /v1/invoices": {
        const fv = JSON.parse(opciones.body);
        const clave = opciones.headers.get("Idempotency-Key");
        facturas.push({ fv, clave });
        const llave = fv.document.id + "/" + fv.number;
        if (fv.number && usados.has(llave))
          return Response.json({message: "Consecutivo repetido en simulación"}, {status: 409});
        if (fv.number) {
          assert.equal(fv.number, siguientes.get(fv.document.id));
          usados.add(llave);
          siguientes.set(fv.document.id, fv.number + 1);
        }
        const items = fv.items.map(item => {
          // Reconstrucción independiente a partir del importe remitido.
          const bruto = item.taxed_price ?? Math.round(item.price * 119) / 100;
          const base = Math.round(bruto * 10000 / 119) / 100;
          const impuesto = Math.round((bruto - base) * 100) / 100;
          return { ...item, price: base, total: bruto, discount: { value: 0 },
            taxes: item.taxes.map(tax => ({ ...tax, percentage: 19, base_value: base, value: impuesto })) };
        });
        return Response.json({ ...fv, id: "simulado-" + clave, name: "QA-" + clave, items,
          total: items.reduce((s, i) => s + i.total, 0), stamp: {status: "Accepted"} });
      }
      default: assert.fail("Operación no autorizada en el simulador local " + operacion);
    }
  });
  return { api, peticiones, facturas };
}

// Para la venta ordinaria de stand se ejerce la selección de ONLINE de la ruta manual.
// Se sustituye la reserva de base de datos y se conserva el constructor de Siigo real.
async function ventaStand(api, registro) {
  let emisor;
  const ruta = cargarRuta({
    "next/server": { NextResponse: Response },
    "@/lib/iva": iva, "@/lib/siigo": api,
    "@/lib/iva-pausa-emision": pausaEmision,
    "@/lib/auth": {getSessionUser: async () => ({usuario:"QA"})},
    "@/lib/access-control": {puedeAccederPanelFacturador: () => true},
    "@/lib/vendor-profile-schema": {ensureVendorProfilesSchema: async () => {}},
    "@/lib/siigo-sales-billing": {leerFacturacionVentasSiigo: async () => true},
    "@/lib/iva-server": {obtenerVentaFiscal: async () => registro.fiscal},
    "@/lib/prisma": {sede: {findFirst: async () => configuracion(online)},
      registroVendedorVenta: {findFirst: async () => registro, findUniqueOrThrow: async () => registro}},
    "@/lib/siigo-fiscal": {emitirFacturaFiscal: async r => {
      emisor = r.sede.nombre;
      return api.createSiigoInvoiceForRegistro(r);
    }},
  });
  const res = await ruta.POST({json: async () => ({id: registro.id})});
  assert.equal(res.status, 200, await res.text());
  assert.equal(emisor, "ONLINE");
}

test("15 perfiles simulados, precio final, numeración, centro, vendedor y condiciones de pago", async t => {
  assert.equal(new Set(perfiles.map(p => p.nombre)).size, 15);
  assert.equal(new Set(perfiles.map(p => p.id)).size, 15);
  const {api, peticiones, facturas} = simulador();
  const efectivo = [], lotes = [];
  const emitidos = new Map();
  for (const [i,p] of perfiles.entries()) {
    const registro = solicitud(p, i + 1);
    assert.equal(registro.sede.siigoItemCode, "001", p.nombre);
    if (p.nombre === "Stand Solutions") await ventaStand(api, registro);
    else await api.createSiigoInvoiceForRegistro(registro);
    assert.equal(facturas.length, i + 1, p.nombre);
    const {fv, clave} = facturas[i];
    assert.equal(clave, registro.siigoIdempotencyKey);
    assert.equal(fv.date, "2027-01-31");
    assert.equal(fv.document.id, p.fv);
    const anteriores = emitidos.get(p.fv) ?? 0;
    assert.equal(fv.number, p.automatico ? undefined : consecutivo + anteriores);
    emitidos.set(p.fv, anteriores + 1);
    assert.equal(fv.cost_center, p.centro);
    assert.equal(fv.seller, 103);
    assert.equal(fv.stamp?.send, true);
    assert.equal(fv.mail?.send ?? false, false);
    assert.equal(fv.items.length, 1);
    const [item] = fv.items;
    assert.equal(item.code, "001");
    assert.deepEqual(item.taxes, [{id: 2131}]);
    assert.equal(item.quantity, 1);
    assert.equal(item.discount ?? 0, 0);
    assert.equal(item.taxed_price ?? Math.round(item.price * 119) / 100, total);
    if (item.price != null) assert.equal(Math.round(item.price * 100) / 100, 1428571.43);
    const {base,iva:impuesto} = registro.fiscal.lineas[0];
    assert.deepEqual([base,impuesto],[1428571.43,271428.57]);
    assert.equal(fv.payments.reduce((s, pago) => s + pago.value, 0), total);
    if (p.lote) {
      assert.deepEqual(fv.payments, [{ id: p.pago, value: total, ...(p.dias ? { due_date: "2027-02-15" } : {}) }]);
      lotes.push(p.nombre);
    } else {
      assert.deepEqual(fv.payments, [{id:910,value:1400000},{id:915,value:100000},{id:913,value:200000}]);
      efectivo.push(p.nombre);
    }
    t.diagnostic(JSON.stringify({sede:p.nombre,flujo:p.lote ? "Lote" : "Venta",producto:item.code,
      impuesto:item.taxes[0].id,base,iva:impuesto,total,comprobante:fv.document.id,centro:fv.cost_center,
      numeroSimulado:fv.number ?? "Automático",medio:p.pago,dias:p.dias}));
  }
  assert.equal(peticiones.filter(op=>op==="POST /v1/invoices").length,15);
  assert.equal(new Set(facturas.map(f=>f.clave)).size,15);
  assert.equal(emitidos.size,10);
  assert.deepEqual(facturas.filter(f=>f.fv.document.id===52431).map(f=>f.fv.number),
    Array.from({length:6},(_,i)=>consecutivo+i));
  assert.deepEqual(lotes,["Stand PuntoCelular","Stand Yuli","Stand Jesus","MOVIL SOLUTIONS"]);
  assert.equal(efectivo.length,11);
  t.diagnostic("15 perfiles en 001. 11 ventas mixtas y 4 lotes. Seis números únicos para el comprobante 52431.");
});

test("control negativo aislado · un lote que vuelva a 002 se detiene antes de la autenticación", async () => {
  for (const p of perfiles.filter(p=>p.lote)) {
    const {api,peticiones} = simulador();
    await assert.rejects(api.createSiigoInvoiceForRegistro(solicitud({...p,codigo:"002"},p.id)),/producto 001/);
    assert.deepEqual(peticiones,[]);
    assert.equal(p.codigo,"001");
  }
});

test("diagnóstico del cruce local de centros, sin reasignar la configuración", t => {
  const centros = new Map(emisores.filter(p => p.nombre !== "Sede 8").map(p => [p.centro, p.nombre]));
  centros.set(3053, "Sede 8");
  const conflictos = perfiles.filter(p =>
    (p.predeterminado != null && p.predeterminado !== p.centro) ||
    (p.nombre.startsWith("Sede ") && centros.get(p.centro) !== p.nombre));
  for (const p of conflictos) t.diagnostic("REVISAR · " + p.nombre + " · centro explícito " + p.centro +
    " (" + centros.get(p.centro) + ") · predeterminado " + p.predeterminado + " (" + centros.get(p.predeterminado) + ")");
  assert.deepEqual(conflictos.map(p => p.nombre), ["Sede 8"]);
  assert.equal(movil.centro, online.centro);
  assert.notEqual(movil.pago, online.pago);
  assert.equal(emisores.filter(p => !p.automatico).length, 7);
});

test("MOVIL SOLUTIONS con 001 en memoria, dos IMEI en una FV, centro 114 y transferencia sin plazo", async () => {
  const { api, facturas } = simulador();
  const registro = solicitud(movil, 73);
  registro.fiscal = { total: 2000000, lineas: [
    iva.liquidarLinea(regla, "Equipo IMEI QA1", 1190000),
    iva.liquidarLinea(regla, "Equipo IMEI QA2", 810000),
  ] };
  await api.createSiigoInvoiceForRegistro(registro);
  assert.equal(facturas.length, 1);
  const [{ fv }] = facturas;
  assert.equal(fv.cost_center, 114);
  assert.deepEqual(fv.items.map(item => item.code), ["001", "001"]);
  assert.deepEqual(fv.payments, [{id: 915, value: 2000000}]);
});

test("se detiene el lote completo por encima del límite, con o sin plazo, y el código fiscal incompatible", async () => {
  for (const p of [movil, perfiles.find(p => p.nombre === "Stand Jesus")]) {
    const { api, peticiones } = simulador();
    const registro = solicitud(p, 74);
    registro.fiscal = { total: 2000000.01, lineas: [
      iva.liquidarLinea(regla, "Equipo IMEI QA1", 1190000),
      iva.liquidarLinea(regla, "Equipo IMEI QA2", 810000.01),
    ] };
    await assert.rejects(api.createSiigoInvoiceForRegistro(registro), /superior/);
    registro.fiscal = { total, lineas: [iva.liquidarLinea({ ...regla, codigoSiigo: "002" }, "Equipo", total)] };
    await assert.rejects(api.createSiigoInvoiceForRegistro(registro), /producto 001/);
    assert.deepEqual(peticiones, []);
  }
});

test("un vendedor ausente detiene el envío antes de autenticarse", async () => {
  const {api, peticiones} = simulador();
  const registro = solicitud(online, 76);
  registro.sede.siigoSellerId = null;
  await assert.rejects(api.createSiigoInvoiceForRegistro(registro), /vendedor/);
  assert.deepEqual(peticiones, []);
});

test("ONLINE y los lotes no pueden reservar simultáneamente el mismo consecutivo manual", async () => {
  for (const segunda of [online,movil]) {
    const {api, facturas} = simulador();
    const resultados = await Promise.allSettled([online,segunda].map((p,i) =>
      api.createSiigoInvoiceForRegistro(solicitud(p,80+i))));
    assert.equal(facturas.length, 1);
    assert.equal(resultados.filter(r => r.status === "fulfilled").length, 1);
    assert.match(resultados.find(r=>r.status==="rejected").reason.message, /consecutivo manual/);
  }
});
