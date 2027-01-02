// Configuración observada el 01/01/2027 tras el cambio de las cuatro sedes a 001.
// No contiene credenciales, clientes ni consecutivos reales. En los ensayos el
// correo se desactiva y la respuesta del proveedor se construye en memoria.
export const emisores = [
  // Perfil, comprobante FV, centro explícito, predeterminado del comprobante, numeración automática.
  ["Sede 1", 3971, 100, 100, true],
  ["Sede 2", 52419, 102, 102, true],
  ["Sede 3", 52425, 104, 104, false],
  ["Sede 4", 52426, 106, 106, false],
  ["Sede 5", 52427, 108, 108, false],
  ["Sede 6", 52428, 110, 110, false],
  ["Sede 7", 52429, 112, 112, false],
  ["Sede 8", 83583, 3053, 116, true],
  ["ONLINE", 52431, 114, 114, false],
  ["TROPAS", 52430, 116, null, false],
].map(([nombre, fv, centro, predeterminado, automatico], i) =>
  ({ id: i + 1, nombre, fv, centro, predeterminado, automatico, pago: 910, dias: 0, codigo: "001", lote: false }));
export const online = emisores.find(p => p.nombre === "ONLINE");
// IDs ficticios independientes del comprobante compartido. Los medios de ONLINE
// no se asignan a los IDs de inventario en el mapa de ventas minoristas.
export const movil = { id: 15, nombre: "MOVIL SOLUTIONS", fv: 52431, centro: 114, predeterminado: 114, automatico: false,
  pago: 915, dias: 0, codigo: "001", lote: true };
export const perfiles = [...emisores,
  { ...online, id: 11, nombre: "Stand PuntoCelular", lote: true },
  { ...online, id: 12, nombre: "Stand Yuli", lote: true },
  { ...online, id: 13, nombre: "Stand Solutions" },
  { ...online, id: 14, nombre: "Stand Jesus", pago: 911, dias: 15, lote: true },
  movil,
];

export function configuracion(p) {
  return { id:p.id, nombre: p.nombre, siigoEnabled: true, siigoStampSend: true, siigoMailSend: false,
    siigoInvoiceDocumentId: p.fv, siigoSellerId: 103, siigoPaymentTypeId: p.pago, siigoItemCode: p.codigo,
    siigoCostCenterId: p.centro, siigoPaymentDueDays: p.dias, siigoDefaultStateCode: "73",
    siigoDefaultCityCode: "73001", siigoDefaultCountryCode: "CO" };
}

// Porcentajes ficticios. El registro del asesor y la aprobación deben usar
// el mismo catálogo, sin consultar comisiones de una cuenta real.
export function financierasPrueba(porcentajePayjoy = 0) {
  return [
    { id:1, nombre:"ALCANOS", aplicaIntermediacion:false, porcentajeIntermediacion:0 },
    { id:2, nombre:"ADDI", aplicaIntermediacion:true, porcentajeIntermediacion:5 },
    { id:4, nombre:"PAYJOY", aplicaIntermediacion:porcentajePayjoy>0, porcentajeIntermediacion:porcentajePayjoy },
    { id:5, nombre:"SUMASPAY", aplicaIntermediacion:false, porcentajeIntermediacion:0 },
  ];
}
