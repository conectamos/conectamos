// Diagnóstico de aceptación independiente de los tests de regresión.
// Salida 0 sin hallazgos, 2 si hay pendientes funcionales, 1 por fallo del ensayo.
import { caso, facturaId, laboratorio } from "./iva-homologacion-local.mjs";

const controles = [];
function control(nombre, conforme, evidencia) {
  controles.push({ nombre, resultado: conforme ? "CONFORME" : "REVISAR", evidencia });
}
const r = caso();
const mixto = laboratorio();
const ejemplo = await mixto.emitir(r);
const certificado = mixto.api.certificarIvaSiigo(ejemplo,r.fiscal);
control("Venta de $1.700.000 con dos financieras y cuota inicial en dos medios",
  certificado.iva === 271428.57 && ejemplo.items[0].price === 1428571.43 &&
  ejemplo.total === 1700000 && mixto.envios.length === 1,
  { documentos: mixto.envios.length, base: ejemplo.items[0].price, iva: certificado.iva, total: ejemplo.total });
const efectivo = ejemplo.payments.filter(p=>p.id === 910).reduce((s,p)=>s+p.value,0);
control("Efectivo por el crédito bruto más el cobro en efectivo, transferencia separada y sin deuda del cliente",
  efectivo === 1500000 && ejemplo.payments.length === 2 && ejemplo.payments.every(p=>!p.due_date) &&
  ejemplo.payments.some(p=>p.id === 915 && p.value === 200000),
  { cobros: r.fiscal.pagos, creditoBruto:r.fiscal.financieras.map(f=>f.valorBruto), pagosEnSolicitud:ejemplo.payments });

const conDescuento = caso({total:1071000,descuento:119000});
const porcentaje = laboratorio();
let resultadoPorcentaje;
try {
  const d = await porcentaje.emitir(conDescuento);
  resultadoPorcentaje = { descuento:porcentaje.envios[0].solicitud.items[0].discount, iva:porcentaje.api.certificarIvaSiigo(d, conDescuento.fiscal).iva, total:d.total };
} catch (e) {
  if (!/descuento/i.test(e.message)) throw e;
  resultadoPorcentaje = { fallo:e.message, intentos:porcentaje.envios.length,
    consultasTerceros:porcentaje.historial.filter(x=>x.endsWith("/customers")).length };
}
control("Descuento del 10 % sobre $1.190.000 con comprobante Percentage",
  resultadoPorcentaje.descuento === 10 && resultadoPorcentaje.iva === 171000 && resultadoPorcentaje.total === 1071000,resultadoPorcentaje);

// Prueba de mutación: el simulador cambia un solo campo en la respuesta. Se
// ejercen tanto la validación inicial como la de la consulta posterior por ID.
for (const [campo, mutar] of [
  ["importe IVA", d=>d.items[0].taxes[0].value++],
  ["base gravable", d=>d.items[0].taxes[0].base_value++],
  ["suma de pagos", d=>d.payments[0].value--],
  ["medio de pago", d=>d.payments[0].id=911],
  ["centro de costo", d=>d.cost_center=104],
  ["vendedor", d=>d.seller=999],
  ["tipo de comprobante", d=>d.document.id=52425],
  ["consecutivo manual", d=>d.number++],
  ["identificación del comprador", d=>d.customer.identification="000099"],
  ["fecha de vencimiento indebida a cargo del cliente", d=>d.payments[0].due_date="2027-06-30"],
]) {
  const l = laboratorio({fv:{automatic_number:false,consecutive:80},alResponder:mutar});
  const venta = caso();
  let primera = "aceptada", consulta = "aceptada";
  try {
    const d = await l.emitir(venta);
    l.api.certificarIvaSiigo(d,venta.fiscal);
  } catch (e) {
    if (!/conciliación/.test(e.message)) throw e;
    primera = "detenida";
  }
  try {
    const leida = await l.api.consultarFacturaOriginal({...venta,control:l.controlFactura},facturaId);
    l.api.certificarIvaSiigo(leida,venta.fiscal);
  } catch (e) {
    if (!/conciliación/.test(e.message)) throw e;
    consulta = "detenida";
  }
  control("Respuesta con cambio en " + campo,primera === "detenida" && consulta === "detenida",
    { primera,consulta,significado:"aceptada o detenida por el adaptador local" });
}

const nc = laboratorio({nc:{automatic_number:false,consecutive:551}});
const fv = await nc.emitir(r);
const cambio = caso();
Object.assign(cambio.sede,{siigoPaymentTypeId:911, siigoPaymentDueDays:15, siigoCostCenterId:104, siigoSellerId:999});
nc.fecha("2027-02-01");
const nota = await nc.anular(cambio);
const entradaNC = nc.envios[1].solicitud;
control("Referencia, motivo de anulación e importes de la nota crédito",
  nota.invoice.id === fv.id && nota.reason === 2 && nota.total === fv.total && nc.api.certificarIvaSiigo(nota,r.fiscal).iva === certificado.iva,
  { referenciaCorrecta:nota.invoice.id === fv.id, motivo:nota.reason, total:nota.total });
control("Consecutivo obligatorio para una nota de numeración manual simulada", entradaNC.number === 551,
  { exigido:551, recibido:entradaNC.number ?? null });
const imputaciones = d => [d.cost_center,d.seller,d.payments];
control("Imputación original al cambiar la configuración antes de la nota",
  JSON.stringify(imputaciones(fv)) === JSON.stringify(imputaciones(nota)),
  { orden:["centro","vendedor","pago"], original:imputaciones(fv), nota:imputaciones(nota) });

const casoCentavo = caso({total:1300000});
const redondeos = [];
for (const redondearAntes of [false, true]) {
  const l = laboratorio({redondearAntes});
  const doc = await l.emitir(casoCentavo);
  let detenido = false;
  try { await l.anular(casoCentavo); }
  catch(e) {
    if (!/conciliación/.test(e.message)) throw e;
    detenido = true;
  }
  redondeos.push({redondearAntes, ivaFactura:doc.items[0].taxes[0].value,
    ivaNota:l.notas[0].items[0].taxes[0].value, totalNota:l.notas[0].total, detenido});
}
control("Protección ante diferencia de un centavo en nota según el orden de redondeo",
  redondeos[0].ivaNota === 207563.03 && !redondeos[0].detenido && redondeos[1].detenido, redondeos);

const pendientes = controles.filter(c=>c.resultado === "REVISAR").length;
console.log(JSON.stringify({
  alcance:"Adaptador local con respuestas sintéticas, sin conexiones al proveedor",
  resultado:pendientes ? "PENDIENTE" : "SIN HALLAZGOS EN LOS CASOS ENSAYADOS",
  conformes:controles.length - pendientes, pendientes, controles,
},null,2));
if (pendientes) process.exitCode = 2;
