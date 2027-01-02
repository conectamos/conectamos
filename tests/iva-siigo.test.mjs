import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const env = {
  SIIGO_API_BASE_URL: "https://siigo.invalid", SIIGO_USERNAME: "qa",
  SIIGO_PARTNER_ID: "qa", SIIGO_ACCESS_KEY: "qa",
};
function load(name, imports = {}, fetch = () => assert.fail("Sin conexión externa")) {
  const source = readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const result = {};
  new Function("exports", "require", "fetch", "process", output)(result, (id) => {
    if (id === "@/lib/iva-facturacion") return load("iva-facturacion", { "@/lib/iva": iva });
    if (id === "@/lib/iva-pausa-emision") return load("iva-pausa-emision", {
      "@/lib/iva-utilidad-equipo": load("iva-utilidad-equipo"),
    });
    assert.ok(id in imports, `Dependencia inesperada ${id}`);
    return imports[id];
  }, fetch, { env });
  return result;
}
const iva = load("iva");
const regla = {
  categoria: "TELEFONIA", id: 1, tratamiento: "GRAVADO", porcentaje: 19,
  codigoSiigo: "001", impuestoSiigoId: 24, desde: "2027-01-01",
};
const celular = iva.liquidarLinea(regla, "Equipo IMEI 001234567890123", 1700000);
const financiado = valorBruto => ({ pagos:[], financieras:[{valorBruto, valorNeto:valorBruto}] });
const registro = {
  id: 6, ventaIdRelacionada: 51, siigoIdempotencyKey: "CONECTAMOSFVV51",
  tipoDocumento: "CC", documentoNumero: "200000", clienteNombre: "Prueba local",
  plataformaCredito: "CREDITO", cuotaInicial: 300000, medioPago1Valor: 100000, medioPago2Valor: 200000,
  financierasDetalle: [{ creditoAutorizado: 700000, cuotaInicial: 300000 }, { creditoAutorizado: 700000 }],
  fiscal: { total: 1700000, lineas: [celular],
    pagos: [{tipo:"EFECTIVO",valor:300000}], financieras:[{valorBruto:700000,valorNeto:700000},{valorBruto:700000,valorNeto:700000}] },
  sede: { siigoEnabled: true, siigoStampSend: true, siigoInvoiceDocumentId: 1, siigoSellerId: 2, siigoPaymentTypeId: 3,
    siigoDefaultStateCode: "11", siigoDefaultCityCode: "11001", siigoCostCenterId: 5, siigoPaymentDueDays: 0 },
};
function documento(cambios = {}, linea = celular) {
  return {
    id: "fv1", name: "FV1", date: "2027-01-31", stamp: { status: "Accepted" },
    total: linea.total, payments: [{ value: linea.total }],
    items: [{ code: linea.regla.codigoSiigo, quantity: 1, price: linea.neto, total: linea.total,
      taxes: [{ id: 24, percentage: 19, base_value: linea.base, value: linea.iva }] }],
    ...cambios,
  };
}

const facturaId = "00000000-0000-4000-8000-000000000051";
function proveedor({ porcentaje = 19, discount = "Value", respuesta = {}, fallo, notas = [],
  tipoNota = { id: 22, automatic_number: true }, original, tipoFactura = {}, detallesNotas = {}, listadoNotas } = {}) {
  const enviados = [];
  const consultas = [];
  const api = load("siigo", { "@/lib/iva": iva }, async (url, opciones) => {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, "https://siigo.invalid");
    consultas.push(pathname);
    if (opciones.method === "GET") assert.equal(opciones.headers.has("Idempotency-Key"), false);
    if (pathname.startsWith("/v1/credit-notes/")) {
      assert.equal(opciones.method, "GET");
      const id = decodeURIComponent(pathname.slice("/v1/credit-notes/".length));
      const detalle = detallesNotas[id] ?? notas.find(nota => nota.id === id);
      return Response.json(detalle ?? { error: "Nota de prueba no encontrada" }, { status: detalle ? 200 : 404 });
    }
    switch (pathname) {
      case "/auth": return Response.json({ access_token: "local" });
      case "/v1/taxes": return Response.json([{ id: 24, type: "IVA", percentage: porcentaje, active: true }]);
      case "/v1/document-types": return Response.json(searchParams.get("type") === "NC"
        ? tipoNota : [{ id: 1, automatic_number: true, active:true, discount_type: discount, decimals: true, ...tipoFactura }]);
      case "/v1/payment-types": return Response.json([
        { id:3, active:true, name:"Efectivo", due_date:false },
        { id:4, active:true, name:"Crédito de stand", due_date:true },
      ]);
      case "/v1/products": return Response.json({ results:[
        {code:"001", active:true, taxes:[{id:24}]}, {code:"SV",active:true,taxes:[],tax_classification:"Excluded"},
      ] });
      case "/v1/customers": return Response.json({ results: [{ identification: registro.documentoNumero }] });
      case "/v1/invoices/" + facturaId: {
        assert.equal(opciones.method, "GET");
        return Response.json(original);
      }
      case "/v1/credit-notes":
      case "/v1/invoices": {
        const esNota = pathname.endsWith("credit-notes");
        if (esNota && opciones.method === "GET") return Response.json(listadoNotas === undefined ? { results: notas } : listadoNotas);
        assert.equal(opciones.method, "POST");
        const cuerpo = JSON.parse(opciones.body);
        enviados.push({ cuerpo, clave: opciones.headers.get("Idempotency-Key") });
        if (fallo) return Response.json({ error: "Prueba" }, { status: fallo });
        const items = cuerpo.items.map((item) => {
          const tarifa = item.taxes.length ? porcentaje : 0;
          const precio = item.taxed_price == null ? item.price : item.taxed_price / (1 + tarifa / 100);
          const porcentual = (esNota ? tipoNota.discount_type ?? discount : discount) === "Percentage";
          const rebaja = (item.discount ?? 0) * (porcentual ? precio / 100 : 1);
          const neto = Math.round((precio - rebaja) * 100) / 100;
          const impuesto = Math.round((precio - rebaja) * tarifa) / 100;
          return {
            ...item, price: Math.round(precio * 100) / 100, total: Math.round((neto + impuesto) * 100) / 100,
            discount: { value: Math.round(rebaja * 100) / 100, ...(porcentual && {percentage: item.discount ?? 0}) },
            taxes: item.taxes.map((tax) => ({ ...tax, percentage: porcentaje, value: impuesto, base_value: neto })),
          };
        });
        const total = items.reduce((s, item) => s + Math.round(item.total * 100), 0) / 100;
        return Response.json({ ...cuerpo, id: "fv1", name: "FV-1", number: cuerpo.number ?? 1, total,
          ...(esNota && { id:"nc1", name:"NC-1", invoice:{id:cuerpo.invoice}, customer:original.customer }),
          payments: cuerpo.payments, items, ...respuesta });
      }
      default: assert.fail(`Operación inesperada ${url}`);
    }
  });
  return { api, enviados, consultas };
}

test("dos financieras e inicial en efectivo se consolidan como un pago inmediato en una sola factura", async () => {
  const { api, enviados } = proveedor();
  await api.createSiigoInvoiceForRegistro({
    ...registro,
    fiscal: {
      ...registro.fiscal,
      pagos: [{ tipo:"EFECTIVO", valor: 100000 }, { tipo:"EFECTIVO", valor:200000 }],
      financieras: [{ valorBruto:700000, valorNeto:650000 }, { valorBruto:700000, valorNeto:680000 }],
    },
  });
  assert.equal(enviados.length, 1);
  const [{ cuerpo, clave }] = enviados;
  assert.equal(clave, "CONECTAMOSFVV51");
  assert.equal(cuerpo.items.length, 1);
  assert.equal(cuerpo.items[0].description, celular.descripcion);
  assert.equal(cuerpo.items[0].price, 1428571.428571);
  assert.equal(cuerpo.items[0].taxed_price, 1700000);
  assert.deepEqual(cuerpo.items[0].taxes, [{ id: 24 }]);
  assert.deepEqual(cuerpo.payments, [{ id:3, value:1700000 }]);
  const conPlazo = proveedor();
  await assert.rejects(conPlazo.api.createSiigoInvoiceForRegistro({
    ...registro, sede: { ...registro.sede, siigoPaymentTypeId:4 },
  }), /medio de pago/);
  assert.equal(conPlazo.enviados.length, 0);
});

test("una factura de crédito con descuento incluido en precio final y servicio excluido en el mismo documento", async () => {
  const { api, enviados } = proveedor();
  const lineas = [
    iva.liquidarLinea(regla, "Equipo IMEI 000000000000001", 1190000, 119000),
    iva.liquidarLinea({ ...regla, categoria: "SERVICIO", tratamiento: "EXCLUIDO", porcentaje: 0,
      codigoSiigo: "SV", impuestoSiigoId: null }, "Servicio", 20000),
  ];
  const solicitud = { ...registro, fiscal: { lineas, total: 1210000, ...financiado(1210000) } };
  const respuesta = await api.createSiigoInvoiceForRegistro(solicitud);
  const aceptada = { ...respuesta, date: "2027-02-01", stamp: { status: "Accepted" } };
  assert.equal(api.certificarIvaSiigo(aceptada, solicitud.fiscal).iva, 190000);
  aceptada.items[0].discount.value--;
  assert.throws(() => api.certificarIvaSiigo(aceptada, solicitud.fiscal), /conciliación/);
  assert.equal(enviados.length, 1);
  const [{ cuerpo }] = enviados;
  assert.equal(cuerpo.items.length, 2);
  assert.equal(cuerpo.items[0].price, 1100000);
  assert.equal(cuerpo.items[0].discount, 100000);
  assert.deepEqual(cuerpo.items[1].taxes, []);
  assert.equal(cuerpo.items[1].vat_excluded, true);
  assert.equal(cuerpo.payments[0].value, 1210000);
  const otro = proveedor({ discount: "Percentage" });
  await assert.rejects(otro.api.createSiigoInvoiceForRegistro(solicitud), /porcentaje de dos decimales/);
  assert.equal(otro.enviados.length, 0);
  assert.equal(otro.consultas.includes("/v1/customers"), false);
});

test("la factura de $1.300.000 conserva el centavo residual sobre el precio con IVA", async () => {
  const {api} = proveedor({discount:"Percentage"});
  const equipo = iva.liquidarLinea(regla, "Equipo", 1300000);
  const recibido = await api.createSiigoInvoiceForRegistro({
    ...registro, fiscal:{total:equipo.total, lineas:[equipo], ...financiado(equipo.total)},
  });
  assert.equal(recibido.items[0].taxes[0].value, 207563.03);
  assert.equal(recibido.items[0].price, 1092436.97);
  assert.equal(recibido.total, 1300000);
});

test("el descuento IVA incluido se expresa al centavo en factura y en nota manual", async () => {
  for (const discount of ["Percentage", "Value"]) {
    const equipo = iva.liquidarLinea(regla, "Equipo", 1041250, 148750);
    let control;
    const solicitud = { ...registro, fiscal: { total:equipo.total, lineas:[equipo], ...financiado(equipo.total) }, guardarControl: async datos => { control=datos; } };
    const valorEsperado = discount === "Percentage" ? 12.5 : 125000;
    const fv = proveedor({discount});
    const respuesta = await fv.api.createSiigoInvoiceForRegistro(solicitud);
    assert.equal(fv.enviados[0].cuerpo.items[0].price, 1000000);
    assert.equal(fv.enviados[0].cuerpo.items[0].discount, valorEsperado);
    assert.equal(fv.enviados[0].cuerpo.items[0].taxed_price, undefined);
    const original = {...respuesta, id:facturaId, stamp:{status:"Accepted", cufe:"qa"}};
    assert.equal(fv.api.certificarIvaSiigo(original, solicitud.fiscal).iva, 166250);
    assert.deepEqual(control.descuentos, [discount === "Percentage" ? 12.5 : null]);
    const nota = {...solicitud, control, siigoIdempotencyKey:"CONECTAMOSNCV51" };
    const nc = proveedor({discount, original, tipoNota:{id:22, active:true, automatic_number:false, consecutive:128},
      tipoFactura:{discount_type:discount === "Percentage" ? "Value" : "Percentage"}});
    const respuestaNota = await nc.api.createSiigoCreditNoteForRegistro(nota, facturaId);
    assert.equal(nc.enviados.length, 1);
    const [{cuerpo}] = nc.enviados;
    assert.equal(cuerpo.invoice, facturaId);
    assert.equal(cuerpo.document.id, 22);
    assert.equal(cuerpo.number, 128);
    assert.equal(cuerpo.items[0].discount, valorEsperado);
    assert.equal(cuerpo.items[0].price, 1000000);
    assert.deepEqual(cuerpo.payments, [{ id:3, value:1041250 }]);
    assert.equal(nc.consultas.filter(ruta => ruta === "/v1/document-types").length, 1);
    assert.equal(respuestaNota.items[0].discount.value, 125000);
    assert.equal(respuestaNota.items[0].taxes[0].value, 166250);
    const sinNumero = proveedor({discount, original, tipoNota:{id:22,active:true,automatic_number:false}});
    await assert.rejects(sinNumero.api.createSiigoCreditNoteForRegistro(nota, facturaId), /consecutivo/);
    assert.equal(sinNumero.enviados.length, 0);
  }
});

test("el tipo con decimales deshabilitados o sin modalidad de descuento bloquea antes del cliente", async () => {
  const equipo = iva.liquidarLinea(regla, "Equipo", 1190000, 1);
  for (const tipoFactura of [{discount_type:"Desconocido"}, {decimals:false}]) {
    const {api,consultas,enviados} = proveedor({tipoFactura});
    await assert.rejects(api.createSiigoInvoiceForRegistro({
      ...registro, fiscal:{total:equipo.total, lineas:[equipo]},
    }), /modalidad|decimales/);
    assert.deepEqual(enviados, []);
    assert.equal(consultas.includes("/v1/customers"), false);
  }
});

test("rechaza históricos, tarifa inactiva o distinta, errores de liquidación y respuestas descuadradas", async () => {
  const { api, enviados } = proveedor({ porcentaje: 5 });
  await assert.rejects(api.createSiigoInvoiceForRegistro({ ...registro, fiscal: null }), /desglose/);
  await assert.rejects(api.createSiigoInvoiceForRegistro(registro), /IVA activo/);
  assert.throws(() => api.construirItemsSiigo({ ...registro, fiscal: { ...registro.fiscal, total: 1 } }), /total fiscal/);
  assert.throws(() => api.construirItemsSiigo({ ...registro, fiscal: { ...registro.fiscal, lineas: [{ ...celular, iva: 1 }] } }), /base/);
  assert.equal(enviados.length, 0);
  const incompleto = proveedor({ respuesta: { items: [] } });
  await assert.rejects(incompleto.api.createSiigoInvoiceForRegistro(registro), /conciliación/);
  const otro = proveedor({ respuesta: { payments: [{ value: 1700000 }, { value: 1 }] } });
  await assert.rejects(otro.api.createSiigoInvoiceForRegistro(registro), /conciliación/);
});

const controlFvPrueba = {
  documento: 1, numero: 15, centro: 5, vendedor: 2, cliente: "200000", factura: null,
  pagos: [{ id: 3, value: 1700000, due_date: "2027-03-02" }], descuentos: [null],
};

function flujo() {
  const actual = { ventaIdRelacionada: 51, estadoFacturacion: "PENDIENTE", siigoInvoiceAttempt: 0 };
  const eventos = [];
  const claves = [];
  const reversiones = [];
  const bolsa = [];
  const venta = { ventaId: 51, registroId: 6, serial: "000123456789012", descripcion: "Equipo",
    total: 1700000, lineas: [{ ...celular, descripcion: "Equipo" }] };
  let cola = Promise.resolve();
  const db = {
    $transaction(accion) {
      const resultado = cola.then(() => accion(db));
      cola = resultado.catch(() => {});
      return resultado;
    },
    $queryRaw: async (partes, ...valores) => {
      const sql = partes.join("");
      if (!sql.includes('FROM "SiigoEventoFiscal"')) return [];
      if (sql.includes("'NOTA_OBSERVADA'")) {
        const observada = eventos.find(e => e.accion === "NOTA_OBSERVADA" && e.clave === valores[0]);
        return observada ? [{ id: observada.detalle.id }] : [];
      }
      const controles = eventos.filter(e => e.accion === "CONTEXTO");
      if (sql.includes("->>'numero'")) {
        return controles.filter(({ detalle }) => String(detalle.documento) === valores[0] &&
          String(detalle.numero) === valores[1]);
      }
      const previo = controles.find(e => e.clave === valores.at(-1));
      if (!previo) return [];
      return sql.includes("AS coincide") ? [{ coincide: JSON.stringify(previo.detalle) === valores[0] }] : [previo];
    },
    $executeRaw: async (sql, ...valores) => {
      if (sql.join("").includes('INSERT INTO "IvaFacturado"')) {
        const [ventaId, , , loteId, , id, tipo, fecha, iva] = valores;
        bolsa.push({ ventaId, loteId, id, tipo, fecha, iva });
      } else {
        const [clave, autor, accion, detalle] = valores;
        eventos.push({ clave, autor, accion, detalle: JSON.parse(detalle) });
      }
      return 1;
    },
    registroVendedorVenta: {
      findFirst: async () => ({ ...actual }),
      update: async ({ data }) => {
        actual.estadoFacturacion = data.estadoFacturacion;
        actual.siigoInvoiceAttempt++;
        actual.updatedAt = new Date();
        return { ...actual };
      },
      updateMany: async ({ data }) => { Object.assign(actual, data); return { count: 1 }; },
    },
  };
  const siigo = load("siigo", { "@/lib/iva": iva });
  const mock = {
    ...siigo,
    createSiigoInvoiceForRegistro: async (doc) => {
      claves.push(doc.siigoIdempotencyKey);
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (claves.length === 1) throw Error("Respuesta perdida");
      return documento();
    },
    findSiigoCreditNoteForInvoice: async () => ({ id: "nc1", name: "NC1", total: 1700000, fecha: "2027-02-28",
      documento: documento({ id: "nc1", name: "NC1", date: "2027-02-28", invoice: { id: "fv1" } }) }),
  };
  const api = load("siigo-fiscal", {
    "@/lib/siigo": mock, "@/lib/iva": iva,
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/iva-server": {
      obtenerVentaFiscal: async () => venta,
      registrarReversionFiscal: async (_tx, id, _usuario, _motivo, fecha) => reversiones.push({ id, fecha }),
    },
  });
  return { actual, eventos, claves, reversiones, api, mock, venta, bolsa, db };
}

test("Siigo espera la persistencia del control antes de enviar FV y NC", async () => {
  const fv = proveedor();
  let control;
  const factura = await fv.api.createSiigoInvoiceForRegistro({
    ...registro,
    guardarControl: async datos => {
      await Promise.resolve();
      assert.equal(fv.enviados.length, 0);
      control = datos;
    },
  });
  assert.equal(fv.enviados.length, 1);
  assert.equal(control.documento, 1);
  assert.equal(control.numero, null);
  assert.equal(control.centro, 5);
  assert.equal(control.vendedor, 2);
  assert.equal(control.cliente, registro.documentoNumero);
  assert.deepEqual(control.pagos, fv.enviados[0].cuerpo.payments);
  const original = { ...factura, id: facturaId, stamp: { status: "Accepted", cufe: "qa" } };
  const nc = proveedor({ original, tipoNota: { id: 22, active: true, automatic_number: false, consecutive: 129 } });
  await assert.rejects(nc.api.createSiigoCreditNoteForRegistro({
    ...registro, control, siigoIdempotencyKey: "CONECTAMOSNCV51",
    guardarControl: async datos => {
      assert.equal(datos.documento, 22);
      assert.equal(datos.numero, 129);
      assert.equal(datos.factura, facturaId);
      throw Error("Reserva de prueba rechazada");
    },
  }, facturaId), /Reserva de prueba rechazada/);
  assert.equal(nc.enviados.length, 0);
});

test("la lectura de Siigo coteja la imputación completa y el plazo de la FV emitida", async () => {
  const original = documento({
    id: facturaId, seller: 2, cost_center: 5, customer: { identification: "200000" },
    document: { id: 1 }, number: 15, payments: controlFvPrueba.pagos,
  });
  const buscar = cambios => proveedor({ original: { ...original, ...cambios } }).api.consultarFacturaOriginal({
    fiscal: registro.fiscal, control: controlFvPrueba,
  }, facturaId);
  assert.equal((await buscar({})).id, facturaId);
  for (const cambios of [
    { seller: 4 }, { cost_center: 6 }, { customer: { identification: "999" } },
    { document: { id: 3 } }, { number: 50 },
    { payments: [{ ...original.payments[0], due_date: "2027-03-03" }] },
    { payments: [{ ...original.payments[0], id: 9 }] },
  ]) await assert.rejects(buscar(cambios), /conciliación/);
});

test("NC ajena a CONECTAMOS exige la imputación original y, si hay control de NC, su propio vencimiento", async () => {
  const ahora = new Date();
  const pagos = [{ id: 3, value: 1700000, due_date: "2027-03-04" }];
  const nc = documento({
    id: "nc1", invoice: { id: facturaId }, date: ahora.toISOString().slice(0, 10),
    seller: 2, cost_center: 5, customer: { identification: "200000" },
    document: { id: 9 }, number: 16, payments: pagos,
  });
  const controlNC = { ...controlFvPrueba, factura: facturaId, documento: 9, numero: 16, pagos };
  const buscar = (cambios, control = null) => proveedor({ notas: [{ ...nc, ...cambios }] }).api.findSiigoCreditNoteForInvoice({
    invoiceId: facturaId, invoiceCreatedAt: ahora, fiscal: registro.fiscal, controlFactura: controlFvPrueba, control,
  });
  assert.equal((await buscar({})).id, "nc1");
  assert.equal((await buscar({}, controlNC)).id, "nc1");
  await assert.rejects(buscar({ customer: { identification: "555" } }), /conciliación/);
  await assert.rejects(buscar({ payments: [{ ...pagos[0], id: 9 }] }), /conciliación/);
  await assert.rejects(buscar({ payments: controlFvPrueba.pagos }, controlNC), /conciliación/);
  await assert.rejects(buscar({ number: 17 }, controlNC), /conciliación/);
});

test("FV pendiente y NC conservan sus propios controles aunque se modifique la sede", async () => {
  const { api, venta, actual, eventos, bolsa, mock } = flujo();
  venta.pagos = [{ tipo: "EFECTIVO", valor: 300000 }];
  venta.financieras = [{ valorBruto: 1400000, valorNeto: 1300000 }];
  mock.createSiigoInvoiceForRegistro = async input => {
    assert.deepEqual(input.fiscal.pagos, venta.pagos);
    assert.deepEqual(input.fiscal.financieras, venta.financieras);
    await input.guardarControl({ ...controlFvPrueba, campoAjeno: "no conservar" });
    return documento({ stamp: { status: "Sending" } });
  };
  await assert.rejects(api.emitirFacturaFiscal(registro, "AUTO", "Prueba"), /DIAN/);
  assert.equal(bolsa.length, 0);
  const cambiado = { ...registro, ...actual, sede: { ...registro.sede, siigoSellerId: 99, siigoCostCenterId: 10 } };
  mock.consultarFacturaOriginal = async input => {
    assert.deepEqual(input.control, controlFvPrueba);
    return documento();
  };
  await api.consultarEstadoFiscal(cambiado, "Prueba");
  const controlNC = { ...controlFvPrueba, documento: 9, numero: null, factura: "fv1" };
  const nc = documento({ id: "nc1", name: "NC1", date: "2027-02-03", invoice: { id: "fv1" } });
  let creada = false;
  mock.findSiigoCreditNoteForInvoice = async input => {
    assert.deepEqual(input.controlFactura, controlFvPrueba);
    assert.deepEqual(input.control, creada ? controlNC : null);
    return creada ? { id: nc.id, total: nc.total, fecha: nc.date, documento: nc } : null;
  };
  mock.createSiigoCreditNoteForRegistro = async input => {
    assert.deepEqual(input.control, controlFvPrueba);
    await input.guardarControl(controlNC);
    await input.guardarNotaObservada?.(nc.id);
    creada = true;
    return nc;
  };
  await api.emitirNotaFiscal(cambiado, "Prueba");
  assert.deepEqual(bolsa.map(x => x.tipo), ["FV", "NC"]);
  assert.deepEqual(eventos.filter(e => e.accion === "CONTEXTO").map(e => [e.clave, e.detalle]), [
    ["CONECTAMOSFVV51", controlFvPrueba], ["CONECTAMOSNCV51", controlNC],
  ]);
});

test("el contexto de un envío incierto no permite cambiar el comprador en el reintento", async () => {
  const { api, mock, eventos, bolsa } = flujo();
  let envios = 0;
  mock.createSiigoInvoiceForRegistro = async input => {
    await input.guardarControl({ ...controlFvPrueba, cliente: input.documentoNumero });
    envios++;
    throw Error("Respuesta perdida");
  };
  await assert.rejects(api.emitirFacturaFiscal(registro, "AUTO", "Prueba"), /perdida/);
  await assert.rejects(api.emitirFacturaFiscal({ ...registro, documentoNumero: "99999" }, "MANUAL", "Prueba"), /conciliación/);
  assert.equal(envios, 1);
  assert.equal(eventos.filter(e => e.accion === "CONTEXTO").length, 1);
  assert.equal(bolsa.length, 0);
});

test("la pérdida de la respuesta de una NC solo permite consultar el documento original", async () => {
  const { actual, api, mock, bolsa } = flujo();
  actual.siigoInvoiceId = "fv1";
  actual.estadoFacturacion = "FACTURADO";
  mock.findSiigoCreditNoteForInvoice = async () => null;
  let envios = 0;
  mock.createSiigoCreditNoteForRegistro = async input => {
    await input.guardarControl({ ...controlFvPrueba, documento: 9, factura: "fv1" });
    envios++;
    throw Error("Respuesta perdida");
  };
  const emitir = () => api.emitirNotaFiscal({ ...registro, siigoInvoiceId: "fv1" }, "Prueba");
  await assert.rejects(emitir(), /perdida/);
  await assert.rejects(emitir(), /ya se intentó enviar/);
  assert.equal(envios, 1);
  assert.equal(bolsa.length, 0);
});

test("una NC observada pendiente se consulta por el mismo ID y se confirma sin otro POST", async () => {
  const { actual, api, mock, bolsa, eventos } = flujo();
  actual.siigoInvoiceId = "fv1";
  actual.estadoFacturacion = "FACTURADO";
  const nc = documento({ id: "nc1", name: "NC1", date: "2027-02-03", invoice: { id: "fv1" } });
  const consultas = [];
  let envios = 0;
  let pendiente = true;
  mock.findSiigoCreditNoteForInvoice = async input => {
    consultas.push(input.creditNoteId);
    if (!input.creditNoteId) return null;
    assert.equal(input.creditNoteId, nc.id);
    if (pendiente) throw new mock.SiigoValidationError("La nota crédito existente está pendiente de aceptación por la DIAN.");
    return { id: nc.id, total: nc.total, fecha: nc.date, documento: nc };
  };
  mock.createSiigoCreditNoteForRegistro = async input => {
    await input.guardarControl({ ...controlFvPrueba, documento: 9, factura: "fv1" });
    envios++;
    await input.guardarNotaObservada(nc.id);
    return nc;
  };
  const emitir = () => api.emitirNotaFiscal({ ...registro, siigoInvoiceId: "fv1" }, "Prueba");
  await assert.rejects(emitir(), /pendiente de aceptación/);
  assert.equal(actual.estadoFacturacion, "FACTURADO");
  assert.equal(actual.siigoCreditNoteId, undefined);
  assert.equal(bolsa.length, 0);
  assert.equal(eventos.filter(e => e.accion === "NOTA_OBSERVADA").length, 1);
  pendiente = false;
  await emitir();
  assert.deepEqual(consultas, [null, "nc1", "nc1"]);
  assert.equal(envios, 1);
  assert.equal(actual.siigoCreditNoteId, "nc1");
  assert.equal(bolsa.length, 1);
  assert.equal(bolsa[0].tipo, "NC");
});

test("reserva concurrente, recuperación con clave estable y reversión única sin borrar la factura", async () => {
  const { actual, eventos, claves, reversiones, api, mock, bolsa, venta } = flujo();
  const doble = await Promise.allSettled(["AUTO", "LOTE"].map((canal) => api.emitirFacturaFiscal(registro, canal, "Prueba")));
  assert.equal(doble[0].reason.message, "Respuesta perdida");
  assert.match(doble[1].reason.message, /en curso/);
  assert.equal(claves.length, 1);
  await api.emitirFacturaFiscal(registro, "MANUAL", "Prueba");
  assert.deepEqual(claves, ["CONECTAMOSFVV51", "CONECTAMOSFVV51"]);
  await assert.rejects(api.emitirFacturaFiscal(registro, "AUTO", "Prueba"), /ya tiene factura/);
  assert.equal(actual.siigoInvoiceId, "fv1");
  assert.equal(eventos.filter((evento) => evento.accion === "CONFIRMADO").length, 1);
  const referencia = { ...registro, siigoInvoiceId: actual.siigoInvoiceId };
  venta.pausaFacturacion = "Una pausa de emisión FV no bloquea notas.";
  const confirmada = mock.findSiigoCreditNoteForInvoice;
  mock.findSiigoCreditNoteForInvoice = async () => ({ id: "parcial", total: 1 });
  await assert.rejects(api.emitirNotaFiscal(referencia, "Prueba"), /aún no se ha confirmado/);
  assert.deepEqual(reversiones, []);
  mock.findSiigoCreditNoteForInvoice = confirmada;
  await api.emitirNotaFiscal(referencia, "Prueba");
  assert.equal(actual.siigoInvoiceId, "fv1");
  assert.equal(actual.siigoCreditNoteId, "nc1");
  await assert.rejects(api.emitirNotaFiscal(referencia, "Prueba"), /ya tiene nota/);
  assert.deepEqual(reversiones, [{ id: 6, fecha: "2027-02-28" }]);
  assert.deepEqual(bolsa, [
    { ventaId: 51, loteId: null, id: "fv1", tipo: "FV", fecha: "2027-01-31", iva: 271428.57 },
    { ventaId: 51, loteId: null, id: "nc1", tipo: "NC", fecha: "2027-02-28", iva: 271428.57 },
  ]);
});

test("las pausas impiden reservar o llamar al proveedor por cualquier canal, incluidos reintentos", async () => {
  for (const cambio of [{ total: 2500000.01 }, { contado: true }, { pausaFacturacion: "En pausa" },
    { total: 2100000, pausaFacturacion: "Total superior a $2.000.000" }]) {
    const { api, actual, venta, eventos, claves } = flujo();
    Object.assign(venta, cambio);
    for (const canal of ["AUTO", "LOTE", "MANUAL"]) {
      await assert.rejects(api.emitirFacturaFiscal(registro, canal, "Prueba"), /superior|contado|pausa/);
    }
    assert.equal(actual.siigoInvoiceAttempt, 0);
    assert.deepEqual(eventos, []);
    assert.deepEqual(claves, []);
  }
  const { api, enviados } = proveedor();
  for (const plataformaCredito of ["CONTADO", "CONTADO CLARO", "CONTADO LIBRES"]) {
    const inicio = flujo();
    await assert.rejects(inicio.api.emitirFacturaFiscal({ ...registro, plataformaCredito }, "MANUAL", "Prueba"), /contado/);
    assert.deepEqual(inicio.eventos, []);
    await assert.rejects(api.createSiigoInvoiceForRegistro({ ...registro, plataformaCredito }), /contado/);
  }
  const linea = iva.liquidarLinea(regla, "Equipo", 2500000.01);
  await assert.rejects(api.createSiigoInvoiceForRegistro({
    ...registro, fiscal: { total: linea.total, lineas: [linea] },
  }), /superior/);
  assert.equal(enviados.length, 0);
});

test("un iPhone legacy pendiente bloquea todos los canales antes de reservar sin modificar el snapshot", async () => {
  const { api, db, venta, actual, eventos, claves, bolsa } = flujo();
  const antes = structuredClone(venta);
  const consultar = db.$queryRaw;
  let verificaciones = 0;
  db.$queryRaw = async (sql, ...valores) => {
    if (sql.join("").includes('JOIN "InventarioSede"')) {
      verificaciones++;
      assert.deepEqual(JSON.parse(valores[0]), [51]);
      return [{ ventaId: 51, referencia: "IPHONE13 128GB", tipoProducto: "TELEFONIA", origen: "TRASLADO" }];
    }
    return consultar(sql, ...valores);
  };
  for (const canal of ["AUTO", "LOTE", "MANUAL"]) {
    await assert.rejects(api.emitirFacturaFiscal(registro, canal, "Prueba"), /iPhone/i);
  }
  assert.equal(verificaciones, 3);
  assert.equal(actual.siigoInvoiceAttempt, 0);
  assert.deepEqual(eventos, []);
  assert.deepEqual(claves, []);
  assert.deepEqual(bolsa, []);
  assert.deepEqual(venta, antes);
});

test("la pausa iPhone no bloquea conciliar una nota crédito de una factura ya emitida", async () => {
  const { api, db, venta, actual, claves, bolsa } = flujo();
  venta.esIphone = true;
  venta.pausaFacturacion = "Venta de iPhone";
  actual.siigoInvoiceId = "fv1";
  actual.estadoFacturacion = "FACTURADO";
  const consultar = db.$queryRaw;
  db.$queryRaw = async (sql, ...valores) => {
    assert.ok(!sql.join("").includes('JOIN "InventarioSede"'), "una NC conserva la factura, sin reclasificar el equipo");
    return consultar(sql, ...valores);
  };
  await api.emitirNotaFiscal({ ...registro, siigoInvoiceId: "fv1" }, "Prueba");
  assert.equal(actual.siigoInvoiceId, "fv1");
  assert.equal(actual.siigoCreditNoteId, "nc1");
  assert.deepEqual(claves, []);
  assert.deepEqual(bolsa.map(documento => documento.tipo), ["NC"]);
});

test("el crédito real confirmado y el plazo del stand prevalecen sobre etiquetas antiguas de contado", async () => {
  const { api, enviados } = proveedor();
  const antigua = { ...registro, plataformaCredito: "CONTADO CLARO" };
  const corregida = { ...antigua, fiscal: { ...registro.fiscal, contado: false } };
  const inicio = flujo();
  inicio.venta.contado = false;
  inicio.mock.createSiigoInvoiceForRegistro = async input => {
    assert.equal(input.fiscal.contado, false);
    return documento();
  };
  await inicio.api.emitirFacturaFiscal(antigua, "MANUAL", "Prueba");
  await api.createSiigoInvoiceForRegistro(corregida);
  const lote = { ...antigua, sede: {...antigua.sede, siigoPaymentTypeId:4, siigoItemCode:"001"},
    siigoIdempotencyKey: "CSTAND8N1", siigoPaymentDueDays: 45 };
  await api.createSiigoInvoiceForRegistro(lote);
  await assert.rejects(api.createSiigoInvoiceForRegistro({ ...lote, siigoPaymentDueDays: 0 }), /sin vencimiento/);
  await assert.rejects(api.createSiigoInvoiceForRegistro({
    ...lote, sede: { ...lote.sede, siigoPaymentTypeId: 3 },
  }), /con vencimiento/);
  await assert.rejects(api.createSiigoInvoiceForRegistro({
    ...lote, sede: { ...lote.sede, siigoItemCode: null },
  }), /producto 001/);
  await assert.rejects(api.createSiigoInvoiceForRegistro({
    ...lote, sede: { ...lote.sede, siigoStampSend: false },
  }), /DIAN/);
  assert.deepEqual(enviados.map(e => e.clave), ["CONECTAMOSFVV51", "CSTAND8N1"]);
  assert.deepEqual(enviados[0].cuerpo.payments, [{id:3,value:1700000}]);
  assert.equal(enviados[1].cuerpo.payments[0].id, 4);
  assert.match(enviados[1].cuerpo.payments[0].due_date, /^\d{4}-\d{2}-\d{2}$/);
});

test("solo registra IVA con aceptación explícita, fecha válida y renglones del documento original", async () => {
  const { api } = proveedor();
  for (const cambio of [
    { stamp: { cufe: "solo-cufe" } }, { status: "Approved", stamp: { cude: "solo-cude" } },
    { annulled: true }, { status: "Cancelled" }, { date: "2027-02-29" }, { date: undefined, metadata: { created: "2027-02-28" } },
  ]) {
    assert.throws(() => api.certificarIvaSiigo(documento(cambio), registro.fiscal), /DIAN/);
  }
  const mal = documento();
  mal.items[0].taxes[0].value = celular.iva - 0.01;
  assert.throws(() => api.certificarIvaSiigo(mal, registro.fiscal), /conciliación/);
  const { api: flujoApi, mock, actual, bolsa } = flujo();
  mock.createSiigoInvoiceForRegistro = async () => documento({ date: undefined });
  await assert.rejects(flujoApi.emitirFacturaFiscal(registro, "AUTO", "Prueba"), /fecha/);
  assert.equal(actual.estadoFacturacion, "POR_CONCILIAR");
  assert.equal(actual.siigoInvoiceId, "fv1");
  assert.deepEqual(bolsa, []);
});

test("una NC vinculada sin aceptación DIAN o con otro IVA impide otra emisión y no libera equipos", async () => {
  const ahora = new Date();
  const nota = documento({ id: "nc1", name: "NC1", date: ahora.toISOString().slice(0, 10), invoice: { id: "fv1", name: "FV1" } });
  const buscar = (notas) => proveedor({ notas }).api.findSiigoCreditNoteForInvoice({
    invoiceId: "fv1", invoiceName: "FV1", invoiceCreatedAt: ahora, fiscal: registro.fiscal,
  });
  assert.equal((await buscar([nota])).id, "nc1");
  assert.equal(await buscar([]), null);
  for (const cambios of [
    { stamp: { cude: "cude" } }, { stamp: { status: "Sending" } }, { stamp: { status: "Rejected" } },
    { annulled: true }, { invoice: { name: "FV1" } }, { date: undefined }, { total: 1 }, { payments: [] },
    { items: [{ ...nota.items[0], taxes: [{ ...nota.items[0].taxes[0], value: 0 }] }] },
  ]) {
    await assert.rejects(buscar([{ ...nota, ...cambios }]), /conciliación|pendiente|rechazó|fecha de emisión/);
  }
  await assert.rejects(buscar([nota, { ...nota, id: "nc2" }]), /conciliación/);
});

test("el detalle de NC confirma un listado resumido o pendiente sin emitir otro documento", async () => {
  const ahora = new Date();
  const nota = documento({ id: "nc1", name: "NC1", date: ahora.toISOString().slice(0, 10), invoice: { id: "fv1" } });
  for (const resumen of [
    { id: "nc1", invoice: { name: "FV1" } },
    { ...nota, stamp: { status: "Sending" }, total: undefined, items: undefined, date: undefined },
  ]) {
    const { api, consultas, enviados } = proveedor({ notas: [resumen], detallesNotas: { nc1: nota } });
    const encontrada = await api.findSiigoCreditNoteForInvoice({
      invoiceId: "fv1", invoiceName: "FV1", invoiceCreatedAt: ahora, fiscal: registro.fiscal,
    });
    assert.equal(encontrada.id, "nc1");
    assert.equal(encontrada.status, "Accepted");
    assert.equal(encontrada.fecha, nota.date);
    assert.equal(consultas.filter(path => path === "/v1/credit-notes/nc1").length, 1);
    assert.equal(enviados.length, 0);
  }
});

test("la NC observada se consulta aun sin aparecer en listado y conserva los controles originales", async () => {
  const ahora = new Date();
  const nota = documento({ id: "nc1", name: "NC1", date: ahora.toISOString().slice(0, 10),
    invoice: { id: "fv1" }, customer: { identification: controlFvPrueba.cliente },
    seller: controlFvPrueba.vendedor, cost_center: controlFvPrueba.centro, payments: controlFvPrueba.pagos });
  const argumentos = { creditNoteId: "nc1", invoiceId: "fv1", invoiceName: "FV1", invoiceCreatedAt: ahora,
    fiscal: registro.fiscal, controlFactura: controlFvPrueba };
  const { api, enviados } = proveedor({ detallesNotas: { nc1: nota } });
  assert.equal((await api.findSiigoCreditNoteForInvoice(argumentos)).id, "nc1");
  assert.equal(enviados.length, 0);
  for (const cambio of [{ customer: { identification: "999" } }, { seller: 99 },
    { cost_center: 99 }, { payments: [{ id: 9, value: 1700000 }] }]) {
    const { api: incompatible, enviados: sinEnvios } = proveedor({ detallesNotas: { nc1: { ...nota, ...cambio } } });
    await assert.rejects(incompatible.findSiigoCreditNoteForInvoice(argumentos), /conciliación/);
    assert.equal(sinEnvios.length, 0);
  }
});

test("una NC con detalle realmente pendiente o referencia ajena bloquea con causa específica", async () => {
  const ahora = new Date();
  const nota = documento({ id: "nc1", name: "NC1", date: ahora.toISOString().slice(0, 10), invoice: { id: "fv1" } });
  const resumen = { id: "nc1", invoice: { id: "fv1" } };
  for (const [cambio, mensaje] of [
    [{ stamp: { status: "Sending" } }, /pendiente de aceptación por la DIAN/],
    [{ stamp: { status: "Rejected" } }, /DIAN rechazó/],
    [{ invoice: { id: "otra-factura" } }, /corresponde a otra factura/],
    [{ invoice: { name: "FV1" } }, /no identifica la factura original/],
    [{ id: "otra-nota" }, /no coincide con su identificador/],
    [{ date: undefined }, /fecha de emisión/],
    [{ total: 1 }, /conciliación/],
  ]) {
    const { api, enviados } = proveedor({ notas: [resumen], detallesNotas: { nc1: { ...nota, ...cambio } } });
    await assert.rejects(api.findSiigoCreditNoteForInvoice({ invoiceId: "fv1", invoiceCreatedAt: ahora,
      fiscal: registro.fiscal }), mensaje);
    assert.equal(enviados.length, 0);
  }
});

test("el listado de NC deduplica el mismo ID y rechaza candidatos distintos o respuestas incompletas", async () => {
  const ahora = new Date();
  const nota = documento({ id: "nc1", name: "NC1", date: ahora.toISOString().slice(0, 10), invoice: { id: "fv1" } });
  const argumentos = { invoiceId: "fv1", invoiceCreatedAt: ahora, fiscal: registro.fiscal };
  const repetida = proveedor({ notas: [nota, nota] });
  assert.equal((await repetida.api.findSiigoCreditNoteForInvoice(argumentos)).id, "nc1");
  assert.equal(repetida.consultas.filter(path => path === "/v1/credit-notes/nc1").length, 1);
  for (const opciones of [
    { notas: [nota, { ...nota, id: "nc2" }] },
    { notas: [{ ...nota, id: "nc2" }] },
    { listadoNotas: {} },
    { listadoNotas: { results: null } },
  ]) {
    const { api, enviados } = proveedor(opciones);
    await assert.rejects(api.findSiigoCreditNoteForInvoice({ ...argumentos, creditNoteId: "nc1" }),
      /identificadores distintos|listado verificable/);
    assert.equal(enviados.length, 0);
  }
});

test("el ID devuelto por el POST de NC se conserva antes de validar una respuesta incompatible", async () => {
  const { api: factura } = proveedor();
  const original = { ...await factura.createSiigoInvoiceForRegistro(registro), id: facturaId,
    stamp: { status: "Accepted", cufe: "qa" } };
  const { api, enviados } = proveedor({ original, respuesta: { invoice: { id: "otra-factura" } } });
  const observadas = [];
  await assert.rejects(api.createSiigoCreditNoteForRegistro({ ...registro,
    guardarNotaObservada: async id => {
      assert.equal(enviados.length, 1);
      await Promise.resolve();
      observadas.push(id);
    },
  }, facturaId), /conciliación|no corresponde/);
  assert.deepEqual(observadas, ["nc1"]);
  assert.equal(enviados.length, 1);
});

function stand({ dias = 30, costos = [2000000], anterior = null, estado = "Accepted", envio = true } = {}) {
  const { db, api, mock, bolsa, eventos } = flujo();
  const sede = { id: 4, nombre: "Prueba", soloInventarioPorCobrar: true, facturacionNombre: "Local",
    facturacionTipoDocumento: "NIT", facturacionDocumento: "123456", facturacionCorreo: "prueba@prueba.invalid",
    facturacionTelefono: "123456", facturacionDireccion: "Dirección", siigoPaymentDueDays: dias, siigoStampSend: envio,
    siigoItemCode: "001", siigoPaymentTypeId: dias > 0 ? 4 : 3 };
  const equipos = costos.map((costo, i) => ({ id: i + 1, imei: String(i + 1), costo, referencia: "Equipo", sede, sedeId: sede.id }));
  const linea = iva.liquidarLinea(regla, "Equipo", anterior?.total ?? costos[0]);
  const fiscal = { lineas: [linea], total: linea.total };
  const control = { ...controlFvPrueba, pagos: [{ id: sede.siigoPaymentTypeId, value: linea.total,
    ...(dias > 0 ? {due_date: "2027-03-02"} : {}) }] };
  const lote = { id: 8, sedeId: sede.id, siigoInvoiceId: null, siigoInvoiceAttempt: 1, items: equipos, ...anterior };
  const llamadas = [];
  db.inventarioSede = { findMany: async () => equipos };
  db.sede = { findUnique: async () => sede };
  db.facturaInventarioStandItem = { findMany: async () =>
    anterior ? equipos.map(({ imei }) => ({ imei, factura: { ...lote } })) : [] };
  db.facturaInventarioStand = {
    create: async ({ data }) => {
      llamadas.push("reservar");
      Object.assign(lote, data, { items: equipos });
      return lote;
    },
    findUniqueOrThrow: async () => lote,
    findUnique: async () => lote,
    updateMany: async ({ data }) => {
      llamadas.push("actualizar");
      if (data.siigoInvoiceAttempt?.increment) data.siigoInvoiceAttempt = lote.siigoInvoiceAttempt + data.siigoInvoiceAttempt.increment;
      Object.assign(lote, data);
      return { count: 1 };
    },
  };
  const ruta = load("../app/api/inventario/factura-stand/route", {
    "next/server": { NextResponse: Response },
    "@/lib/auth": { getSessionUser: async () => ({ usuario: "Prueba", nombre: "Prueba", rolNombre: "ADMIN" }) },
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/iva": iva,
    "@/lib/siigo-fiscal": { ...api, verificarEquiposStand: async () => {},
      guardarLoteFiscal: async () => fiscal, obtenerLoteFiscal: async () => fiscal },
    "@/lib/siigo": { ...mock,
      createSiigoInvoiceForRegistro: async (doc) => {
        llamadas.push("emitir");
        assert.equal(doc.siigoIdempotencyKey, "CSTAND8N1");
        assert.equal(doc.siigoPaymentDueDays, dias);
        assert.match(doc.siigoObservaciones, dias > 0 ? /crédito con plazo/ : /pago inmediato/);
        assert.equal(doc.creditoAutorizado, undefined);
        await doc.guardarControl(control);
        return documento({ stamp: { status: estado } }, linea);
      },
      consultarFacturaOriginal: async (doc, id) => {
        llamadas.push("consultar");
        assert.equal(doc.fiscal, fiscal);
        assert.deepEqual(doc.control, control);
        assert.equal(id, "fv1");
        return documento({}, linea);
      },
    },
  });
  return { lote, llamadas, eventos, bolsa, db, api, mock, fiscal, control, sede,
    post: (body = { inventarioIds: equipos.map(e => e.id) }) => ruta.POST({ json: async () => body }) };
}

test("stand sin borradores ni reservas al superar el límite, deshabilitar DIAN o cambiar el plazo", async () => {
  for (const caso of [
    { dias: 0, costos: [1000000, 1000000.01] }, { costos: [1000000, 1000000.01] },
    { envio: false }, { dias: 0, envio: false },
    { anterior: { total: 2000000.01, diasVencimiento: 30 } }, { anterior: { total: 2000000, diasVencimiento: 0 } },
  ]) {
    const { post, llamadas, bolsa, eventos } = stand(caso);
    const respuesta = await post();
    assert.equal(respuesta.status, 409);
    assert.match((await respuesta.json()).error, /pago inmediato|superior|DIAN/);
    assert.deepEqual(llamadas, []);
    assert.deepEqual(eventos, []);
    assert.deepEqual(bolsa, []);
  }
  const sinCosto = stand({ dias: 0, costos: [1000000, 0] });
  const respuesta = await sinCosto.post();
  assert.equal(respuesta.status, 400);
  assert.match((await respuesta.json()).error, /costo valido/);
  assert.deepEqual(sinCosto.llamadas, []);
});

test("stand admite el límite exacto con pago inmediato y a plazo, incluso en un reintento con la misma clave", async () => {
  for (const dias of [0, 30]) {
    for (const anterior of [null, { total: 2000000, diasVencimiento: dias, estado: "ERROR" }]) {
      const { post, llamadas, bolsa, lote } = stand({ dias, anterior });
      const resultado = await post();
      assert.equal(resultado.status, 200, await resultado.text());
      assert.deepEqual(llamadas, [anterior ? "actualizar" : "reservar", "emitir", "actualizar"]);
      assert.equal(lote.siigoInvoiceAttempt, anterior ? 2 : 1);
      assert.deepEqual(bolsa, [{ ventaId: null, loteId: 8, id: "fv1", tipo: "FV", fecha: "2027-01-31", iva: 319327.73 }]);
    }
  }
});

test("stand pendiente conserva el ID. Solo la consulta aceptada alimenta la bolsa y no vuelve a emitir", async () => {
  const { post, lote, llamadas, bolsa } = stand({ estado: "Sending" });
  assert.equal((await post({ modo: "ESTADO" })).status, 400);
  assert.equal((await post()).status, 409);
  assert.equal(lote.estado, "PENDIENTE_DIAN");
  assert.equal(lote.siigoInvoiceId, "fv1");
  assert.equal(bolsa.length, 0);
  const consulta = { modo: "CONSULTAR_ESTADO", loteId: 8 };
  assert.equal((await (await post(consulta)).json()).estado, "EMITIDA");
  assert.equal((await post(consulta)).status, 409);
  assert.deepEqual(llamadas, ["reservar", "emitir", "actualizar", "consultar", "actualizar"]);
  assert.equal(bolsa.length, 1);
});

test("la NC existente del stand se coteja con el control original de la FV sin emitir otra", async () => {
  const { post, db, api, mock, fiscal, lote, control, sede, bolsa } = stand({ costos: [1700000] });
  assert.equal((await post()).status, 200);
  const facturaNombre = "FV-1-1";
  db.sede.findUnique = async () => assert.fail("La consulta no necesita la configuración actual");
  db.facturaInventarioStand.findMany = async () => [{
    ...lote, sede: { ...sede, facturacionCorreo: null }, siigoInvoiceName: facturaNombre,
    items: lote.items.map(item => ({ ...item, createdAt: new Date() })),
  }];
  db.facturaInventarioStandItem.deleteMany = async () => ({ count: 1 });
  let consultas = 0;
  const ruta = load("../app/api/inventario/factura-stand/nota-credito/route", {
    "next/server": { NextResponse: Response },
    "@/lib/auth": { getSessionUser: async () => ({ usuario: "Prueba", nombre: "Prueba", rolNombre: "ADMIN" }) },
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/siigo-fiscal": { ...api, obtenerLoteFiscal: async () => fiscal },
    "@/lib/siigo": { ...mock,
      createSiigoCreditNoteForRegistro: async () => assert.fail("No se debe emitir otra NC"),
      findSiigoCreditNoteForInvoice: async input => {
        consultas++;
        assert.deepEqual(input.controlFactura, control);
        assert.equal(input.control, null);
        const nc = documento({ id: "nc1", name: "NC1", date: "2027-02-28", invoice: { id: "fv1" } });
        return { id: nc.id, name: nc.name, total: nc.total, fecha: nc.date, documento: nc };
      },
    },
  });
  const res = await ruta.POST({ json: async () => ({ facturaNombre, siigoInvoiceIdEsperado: "fv1", cantidadEsperada: 1 }) });
  assert.equal(res.status, 200);
  assert.equal(consultas, 1);
  assert.deepEqual(bolsa.map(e => [e.loteId, e.tipo]), [[8, "FV"], [8, "NC"]]);
});

test("la factura manual bloquea todos los emisores", async () => {
  const { actual, claves, api } = flujo();
  actual.numeroFactura = "FV-MANUAL";
  await assert.rejects(api.emitirFacturaFiscal(registro, "LOTE", "Prueba"), /ya tiene factura/);
  assert.deepEqual(claves, []);
});

test("la renovación de autenticación conserva la misma clave y factura en el reintento", async () => {
  const { api, enviados } = proveedor({ fallo: 401 });
  await assert.rejects(api.createSiigoInvoiceForRegistro(registro), /401/);
  assert.equal(enviados.length, 2);
  assert.equal(enviados[0].clave, "CONECTAMOSFVV51");
  assert.deepEqual(enviados[1], enviados[0]);
});

test("una venta sin envío a DIAN no crea borradores ni comprobantes", async () => {
  const { api, enviados } = proveedor();
  await assert.rejects(api.createSiigoInvoiceForRegistro({
    ...registro, sede: { ...registro.sede, siigoStampSend: false },
  }), /DIAN/);
  assert.equal(enviados.length, 0);
});

test("Siigo conserva ID, rechazos y pendientes hasta aceptación sin volver a emitir", async () => {
  for (const estado of ["Draft", "Rejected", "Sending", undefined]) {
    const { actual, eventos, api, mock, bolsa } = flujo();
    let llamadas = 0;
    const doc = documento({ stamp: { status: estado } });
    mock.createSiigoInvoiceForRegistro = async () => { llamadas++; return doc; };
    await assert.rejects(api.emitirFacturaFiscal(registro, "AUTO", "Prueba"), /DIAN|borrador/);
    assert.equal(actual.estadoFacturacion, estado === "Rejected" ? "RECHAZADA_DIAN" : "PENDIENTE_DIAN");
    assert.equal(actual.siigoInvoiceId, doc.id);
    assert.equal(actual.numeroFactura, null);
    assert.deepEqual(bolsa, []);
    await assert.rejects(api.emitirFacturaFiscal(registro, "MANUAL", "Prueba"), /ya tiene factura/);
    await assert.rejects(api.emitirNotaFiscal({ ...registro, ...actual }, "Prueba"), /aceptación/);
    mock.consultarFacturaOriginal = async () => ({ ...doc, stamp: { status: "Accepted" } });
    await api.consultarEstadoFiscal({ ...registro, ...actual }, "Prueba");
    assert.equal(actual.estadoFacturacion, "FACTURADO");
    assert.equal(actual.siigoInvoiceError, null);
    assert.equal(actual.numeroFactura, "FV1");
    assert.equal(bolsa.length, 1);
    assert.equal(eventos.filter((e) => e.accion === "CONFIRMADO").length, 1);
    assert.equal(llamadas, 1);
  }
});

test("los importes incompatibles del proveedor no pierden el identificador", async () => {
  const { actual, api, mock } = flujo();
  mock.createSiigoInvoiceForRegistro = async () => {
    throw new mock.SiigoFacturaObservada({ id: "fv1", total: 1700000 }, "Requiere conciliación");
  };
  await assert.rejects(api.emitirFacturaFiscal(registro, "MANUAL", "Prueba"), /conciliación/);
  assert.equal(actual.siigoInvoiceId, "fv1");
  assert.equal(actual.estadoFacturacion, "POR_CONCILIAR");
});

test("un modo desconocido o una consulta sin ID jamás deriva en emisión", async () => {
  const { api, claves, mock } = flujo();
  const ruta = load("../app/api/facturador/siigo/route", {
    "next/server": { NextResponse: Response },
    "@/lib/auth": { getSessionUser: async () => ({ usuario: "Prueba" }) },
    "@/lib/access-control": { puedeAccederPanelFacturador: () => true },
    "@/lib/siigo-fiscal": api,
    "@/lib/iva": iva,
    "@/lib/iva-server": { obtenerVentaFiscal: async () => null },
    "@/lib/siigo": mock,
    "@/lib/siigo-sales-billing": { leerFacturacionVentasSiigo: async () => true },
    "@/lib/vendor-profile-schema": { ensureVendorProfilesSchema: async () => {} },
    "@/lib/prisma": { __esModule: true, default: { registroVendedorVenta: { findFirst: async () => registro } } },
  });
  for (const modo of ["EMITIR_NCC", false, "", null, "CONSULTAR_ESTADO"]) {
    const respuesta = await ruta.POST({ json: async () => ({ id: 6, modo }) });
    assert.equal(respuesta.status, 400);
  }
  assert.deepEqual(claves, []);
});

test("PostgreSQL aislado comprueba migración repetible, bloqueo de venta, unicidad y trazabilidad del stand", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE TABLE "Sede" (id integer PRIMARY KEY);
      CREATE TABLE "Venta" (id integer PRIMARY KEY, serial text);
      CREATE TABLE "RegistroVendedorVenta" (id integer PRIMARY KEY);
      CREATE TABLE "FacturaInventarioStand" (id integer PRIMARY KEY, "sedeId" int, total numeric);
      CREATE TABLE "InventarioSede" (
        id integer PRIMARY KEY, imei text, "sedeId" int, costo float8, "tipoProducto" text,
        referencia text, "estadoActual" text
      );
      INSERT INTO "InventarioSede" VALUES (1,'000000000000001',2,1700000,'TELEFONIA','Equipo','BODEGA');
      INSERT INTO "Sede" VALUES (2);
      INSERT INTO "FacturaInventarioStand" VALUES (8,2,1700000);
    `);
    for (const nombre of ["iva", "iva-siigo", "iva-siigo"]) {
      await pg.exec(readFileSync(new URL(`../scripts/apply-${nombre}.sql`, import.meta.url), "utf8"));
    }
    const tx = {
      $queryRaw: async (partes, ...params) => {
        const sql = partes.reduce((q, parte, indice) => q + (indice ? "$" + indice : "") + parte, "");
        return (await pg.query(sql, params)).rows;
      },
    };
    tx.$executeRaw = async (partes, ...params) => {
      const sql = partes.reduce((q, parte, indice) => q + (indice ? "$" + indice : "") + parte, "");
      return (await pg.query(sql, params)).affectedRows;
    };
    tx.$transaction = async ejecutar => {
      await pg.exec("BEGIN");
      try {
        const resultado = await ejecutar(tx);
        await pg.exec("COMMIT");
        return resultado;
      } catch (error) {
        await pg.exec("ROLLBACK");
        throw error;
      }
    };
    const siigo = load("siigo", { "@/lib/iva": iva });
    const api = load("siigo-fiscal", {
      "@/lib/siigo": siigo, "@/lib/iva": iva, "@/lib/prisma": { __esModule: true, default: tx },
      "@/lib/iva-server": { reglaVigente: async () => regla },
    });
    const contexto = (clave, cambios = {}) => api.guardarControlSiigo(clave, "Prueba", { ...controlFvPrueba, ...cambios });
    assert.equal(await api.leerControlSiigo("CSTAND8N1"), null);
    await contexto("CSTAND8N1");
    await contexto("CSTAND8N1");
    assert.deepEqual(await api.leerControlSiigo("CSTAND8N1"), controlFvPrueba);
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM "SiigoEventoFiscal" WHERE accion = 'CONTEXTO'`)).rows[0].n, 1);
    await assert.rejects(contexto("CONECTAMOSFVV2"), /consecutivo/);
    for (const cambio of [
      { numero: 16 }, { documento: 9 }, { centro: null }, { vendedor: 4 }, { cliente: "999" },
      { pagos: [{ ...controlFvPrueba.pagos[0], id: 8 }] },
      { pagos: [{ ...controlFvPrueba.pagos[0], due_date: "2027-03-03" }] }, { descuentos: [123] },
    ]) await assert.rejects(contexto("CSTAND8N1", cambio), /conciliación/);
    await contexto("CONECTAMOSFVV2", { numero: null });
    await contexto("CONECTAMOSFVV3", { numero: null });
    await contexto("CSTANDNC8N1", { documento: 9, factura: "fv1" });
    await assert.rejects(contexto("CSTANDNC8N1", { documento: 9, factura: "fv1" }), /envío de nota crédito/);
    const equipos = (await pg.query('SELECT * FROM "InventarioSede"')).rows;
    await api.verificarEquiposStand(tx, equipos);
    await assert.rejects(tx.$transaction(async client => {
      await pg.exec('INSERT INTO "FacturaInventarioStand" VALUES (9,2,1700000)');
      const detalle = await api.guardarLoteFiscal(client, 9, equipos, "Prueba");
      siigo.validarCodigoLoteSiigo(detalle, "002");
    }), /producto 001/);
    assert.deepEqual((await pg.query(`
      SELECT (SELECT count(*)::int FROM "FacturaInventarioStand" WHERE id = 9) AS lotes,
        (SELECT count(*)::int FROM "SiigoLoteFiscal" WHERE "loteId" = 9) AS detalles,
        (SELECT count(*)::int FROM "SiigoEventoFiscal" WHERE accion = 'RESERVADO') AS reservas
    `)).rows, [{ lotes: 0, detalles: 0, reservas: 0 }]);
    await api.guardarLoteFiscal(tx, 8, equipos, "Prueba");
    const fiscal = await api.obtenerLoteFiscal(8);
    assert.equal(fiscal.total, 1700000);
    assert.equal(fiscal.lineas[0].iva, 271428.57);
    assert.equal(fiscal.lineas[0].descripcion, "Equipo - IMEI 000000000000001");
    const guardar = (doc, tipo = "FV", origen = { loteId: 8 }) =>
      api.registrarIvaFacturado(tx, origen, doc, fiscal, "Prueba", tipo);
    const nota = documento({ id: "nc1", date: "2027-02-04", invoice: { id: "fv1" } });
    await assert.rejects(guardar(nota, "NC"), /conciliación/);
    await guardar(documento());
    await assert.rejects(guardar(documento({ id: "otra" })), /duplicate key/);
    await assert.rejects(guardar({ ...nota, date: "2027-01-01" }, "NC"), /conciliación/);
    await assert.rejects(guardar({ ...nota, invoice: { id: "otro" } }, "NC"), /conciliación/);
    await guardar(nota, "NC");
    await assert.rejects(guardar(nota, "NC"), /duplicate key/);
    await assert.rejects(pg.exec('DELETE FROM "IvaFacturado"'), /inmutable/);
    await assert.rejects(pg.exec('UPDATE "IvaFacturado" SET iva = 0'), /inmutable/);
    await pg.exec(`
      INSERT INTO "Venta" VALUES (2,'000000000000002');
      INSERT INTO "RegistroVendedorVenta" VALUES (6);
      INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
      VALUES (2,6,2,'2027-01-01',1700000,1428571.43,271428.57,0,'{"lineas":[{}]}','Prueba');
    `);
    await assert.rejects(guardar(documento(), "FV", { ventaId: 2 }), /duplicate key/);
    await guardar(documento({ id: "fv2" }), "FV", { ventaId: 2 });
    assert.deepEqual((await pg.query(`SELECT "sedeId", "ventaId", "loteId", tipo, fecha::text, iva::float8
      FROM "IvaFacturado" ORDER BY "documentoId"`)).rows, [
      { sedeId: 2, ventaId: null, loteId: 8, tipo: "FV", fecha: "2027-01-31", iva: 271428.57 },
      { sedeId: 2, ventaId: 2, loteId: null, tipo: "FV", fecha: "2027-01-31", iva: 271428.57 },
      { sedeId: 2, ventaId: null, loteId: 8, tipo: "NC", fecha: "2027-02-04", iva: 271428.57 },
    ]);
    await assert.rejects(api.obtenerLoteFiscal(7), /histórico/);
    await pg.exec(`INSERT INTO "Venta" VALUES (1,'000000000000001')`);
    await assert.rejects(api.verificarEquiposStand(tx, equipos), /vendidos/);
    await api.auditarSiigo(tx, "CSTAND8N1", "Prueba", "CONFIRMADO", { id: "FV1" });
    await assert.rejects(api.auditarSiigo(tx, "CSTAND8N1", "Prueba", "CONFIRMADO", { id: "FV2" }), /duplicate key/);
    await assert.rejects(api.auditarSiigo(tx, "CSTAND9N1", "Prueba", "CONFIRMADO", { id: "FV1" }), /duplicate key/);
    await assert.rejects(pg.exec('DELETE FROM "SiigoEventoFiscal"'), /inmutable/);
    await assert.rejects(pg.exec('UPDATE "SiigoLoteFiscal" SET "autor" = NULL'), /inmutable/);
  } finally {
    await pg.close();
  }
});

test("una venta omitida por pausa no inicia un intento automático ni por lote al reactivar", async () => {
  const { actual, eventos, claves, api } = flujo();
  actual.siigoOmitidaPorPausa = true;
  for (const canal of ["AUTO", "LOTE"])
    await assert.rejects(api.emitirFacturaFiscal(registro, canal, "Prueba"), /omitida por pausa/);
  assert.equal(actual.siigoInvoiceAttempt, 0);
  assert.deepEqual(eventos, []);
  assert.deepEqual(claves, []);
  await assert.rejects(api.emitirFacturaFiscal(registro, "MANUAL", "Prueba"), /Respuesta perdida/);
  await api.emitirFacturaFiscal(registro, "MANUAL", "Prueba");
  assert.equal(actual.estadoFacturacion, "FACTURADO");
  assert.deepEqual(claves, ["CONECTAMOSFVV51", "CONECTAMOSFVV51"]);
  await assert.rejects(api.emitirFacturaFiscal(registro, "MANUAL", "Prueba"), /ya tiene factura/);
});
