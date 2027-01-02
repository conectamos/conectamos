import assert from "node:assert/strict";
import test from "node:test";
import { iniciar,fecha as fechaBase } from "./iva-flujo-base.mjs";
import { emisores,financierasPrueba,perfiles,online } from "./iva-sedes-local.mjs";
import { comprarYDespachar } from "./iva-flujo-compra.mjs";
import { registrarCliente } from "./iva-flujo-registro.mjs";
import { comprobarCierreIva } from "./iva-flujo-cierre.mjs";
import { modules } from "./invoice-payments-test-helpers.mjs";

const imei = "000000000000001";
const efectivo = valor => ({ tipo:"EFECTIVO", valor });
const transferencia = valor => ({ tipo:"TRANSFERENCIA", valor });
const doble = [{nombre:"ALCANOS",valor:400000},{nombre:"ADDI",valor:1000000}];

async function recorrer(t, {
  conIva=true, descontable=190000, pagos=[efectivo(300000)], creditos=doble, encendido=true,
  total=1700000, base=1428571.43, iva=271428.57, costo=1190000, gasto=15000, comisionFinanciera=50000,
  utilidad=363571.43, caja=285000, emitir=true, perfil=emisores[0],
  historico=false, referencia="TECNO QA", porcentajePayjoy=0, compraEsperada, verificarLimite=false, fecha=fechaBase,
}={}) {
  const financieras = financierasPrueba(porcentajePayjoy);
  const {pg,db,aprobar,activar,consultar,consultarFacturador,interruptor,local,sede,emisor} =
    await iniciar(t,perfil,financieras,fecha);
  assert.equal(perfil.codigo,"001");
  if (!encendido) await interruptor(false);
  let inventario;
  if (historico) {
    // Un equipo de 2026 que ya estaba en sede antes de la migración. Sin
    // registrar una compra nueva ni inferir IVA descontable por la fecha.
    inventario = await db.inventarioSede.create({data:{
      imei,referencia,costo,sedeId:sede.id,tipoProducto:"TELEFONIA",estadoFinanciero:"PAGO",
      origen:"COMPRA",color:"Azul",createdAt:new Date("2026-12-20T17:00:00Z"),
    }});
    assert.equal(inventario.ivaCompraId,null);
  } else {
    const despacho = await comprarYDespachar(pg, {
      imei,referencia,costo,conIva,ivaDescontable:descontable,fecha:conIva ? "2027-01-01":"2026-12-20",sedeId:sede.id,
    });
    inventario = despacho.inventario;
    assert.equal(despacho.compra.costoContable,costo-descontable);
  }
  const stock = (await consultar(String(sede.id))).resumen;
  assert.deepEqual([stock.conIva,stock.sinIva,stock.sinInformacion,stock.ubicacionMultiple],
    historico ? [0,0,1,0] : conIva ? [1,0,0,0] : [0,1,0,0]);
  const previo = await registrarCliente({pg,db,sede,imei,referencia,creditos,pagos,financieras});
  const body = {
    registroVendedorId:previo.id,registroRevision:previo.updatedAt.toISOString(),serial:imei,
    servicio:creditos.length ? "FINANCIERA" : "CONTADO",descripcion:referencia,
    jalador:"Jalador QA",cerrador:"Cerrador QA",financierasDetalle:creditos,
    ingreso1Base:pagos[0]?.valor ?? 0,tipoIngreso1:pagos[0]?.tipo ?? "EFECTIVO",
    ingreso2Base:pagos[1]?.valor ?? 0,tipoIngreso2:pagos[1]?.tipo ?? "",
    comision:gasto ? 10000 : 0,salida:gasto ? 5000 : 0,confirmoEfectivoRecibido:true,confirmoTransferenciaValidada:true,
    costoEquipoEsperado:costo,costoContableEsperado:costo-descontable,precioFinal:total,reglaId:1,
  };
  const sinRegla = await aprobar(body);
  assert.equal(sinRegla.status,409,JSON.stringify(sinRegla));
  assert.match(sinRegla.error,/IVA vigente/);
  await activar();
  assert.equal((await aprobar(body)).status,409,"Una regla futura no se anticipa");
  t.mock.timers.tick(86400000);
  assert.equal((await aprobar({...body,costoContableEsperado:costo-descontable+1})).status,409);
  assert.equal((await aprobar({...body,precioFinal:total+1})).status,400);
  assert.equal(await db.venta.count(),0);
  assert.equal((await db.inventarioSede.findFirst()).estadoActual,"BODEGA");
  assert.equal(local.historial.length,0);
  const resultado = await aprobar(body);
  assert.equal(resultado.status,200,JSON.stringify(resultado));
  assert.equal(resultado.ok,true);
  if (emitir) assert.equal(resultado.siigo?.ok,true,JSON.stringify(resultado.siigo));
  else assert.equal(resultado.siigo,undefined);
  const reintento = await aprobar(body);
  assert.equal(reintento.status,409,JSON.stringify(reintento));
  assert.equal(await db.venta.count(),1);
  const venta = await db.venta.findFirst({where:{serial:imei}});
  const registro = await db.registroVendedorVenta.findUnique({where:{id:previo.id}});
  assert.deepEqual([registro.sedeId,venta.sedeId,inventario.sedeId],[perfil.id,perfil.id,perfil.id]);
  assert.deepEqual([venta.inventarioSedeId,registro.ventaIdRelacionada,registro.estadoVentaRegistro],
    [inventario.id,venta.id,"CONVERTIDO_EN_VENTA"]);
  assert.deepEqual([registro.siigoOmitidaPorPausa,registro.siigoInvoiceAttempt,!!registro.siigoInvoiceId],
    [!encendido,Number(emitir),emitir]);
  assert.deepEqual([Number(venta.utilidad),Number(venta.cajaOficina)],[utilidad,caja]);
  const final = await db.inventarioSede.findFirst();
  assert.deepEqual([final.estadoActual,final.costo,final.ivaCompraId],["VENDIDO",costo,inventario.ivaCompraId]);
  assert.equal(await db.movimientoInventario.count({where:{imei,tipoMovimiento:"VENTA"}}),1);
  const {rows:[{detalle:fiscal}]} = await pg.query('SELECT detalle FROM "VentaFiscal" WHERE "ventaId"=$1',[venta.id]);
  assert.equal(fiscal.fecha,fecha);
  if (verificarLimite) {
    const capital = fiscal.financieras.reduce((s,f)=>s+f.valorBruto,0);
    assert.equal(capital,total-300000);
    assert.ok(capital<2500000);
    assert.equal(fiscal.contado,false);
    if (emitir) assert.equal(fiscal.pausaFacturacion,null);
    else assert.match(fiscal.pausaFacturacion,/2\.500\.000/);
  }
  assert.deepEqual([fiscal.total,fiscal.neto,fiscal.iva,fiscal.costoContable,fiscal.comisionFinanciera,
    fiscal.comision+fiscal.salida,fiscal.utilidad],[total,base,iva,costo-descontable,comisionFinanciera,gasto,utilidad]);
  const desembolso = fiscal.financieras.reduce((s,f)=>s+f.valorNeto,0);
  if (historico) assert.equal((await pg.query('SELECT * FROM "IvaCompra"')).rows.length,0);
  if (compraEsperada) {
    // Verificar la adquisición persistida después del despacho, la venta y su reintento.
    const {rows} = await pg.query(`SELECT id,tratamiento,base,"ivaProveedor",total,"ivaDescontable","costoContable"
      FROM "IvaCompra" WHERE imei=$1`,[imei]);
    assert.equal(rows.length,1);
    const [c] = rows;
    assert.deepEqual([c.id,c.tratamiento,Number(c.base),Number(c.ivaProveedor),Number(c.total),
      Number(c.ivaDescontable),Number(c.costoContable),fiscal.costoContable],
    [inventario.ivaCompraId,"GRAVADA",compraEsperada.base,compraEsperada.iva,costo,descontable,
      compraEsperada.contable,compraEsperada.contable]);
  }
  if (historico || compraEsperada) {
    assert.equal(fiscal.financieras.length,1);
    const [fin] = fiscal.financieras;
    assert.deepEqual([fin.nombre,fin.valorBruto,fin.valorNeto],[creditos[0].nombre,1000000,1000000-comisionFinanciera]);
    assert.equal(fiscal.lineas[0].base,924369.75);
    assert.equal(fiscal.lineas[0].iva,175630.25);
    assert.equal(Number((fiscal.neto-fiscal.costoContable).toFixed(2)),compraEsperada?.bruto ?? 139369.75);
    assert.deepEqual([fiscal.comision,fiscal.salida,fiscal.comisionMedios],[10000,5000,0]);
  }
  const creditoBruto = creditos.reduce((s,f)=>s+f.valor,0);
  assert.equal(desembolso,creditoBruto-comisionFinanciera);
  // Un único equipo gravado. El importe a enviar se calcula desde el registro
  // original y se contrasta con la respuesta de Siigo y la bolsa persistida.
  const soloCredito = fecha.startsWith("2027-01") && creditos.length > 0;
  const facturado = soloCredito ? creditoBruto : total;
  const baseFactura = Math.round(facturado*10000/119)/100;
  const ivaFactura = Number((facturado-baseFactura).toFixed(2));
  const {facturacion} = fiscal;
  assert.deepEqual([facturacion.version,facturacion.total,facturacion.neto,facturacion.iva],
    [1,facturado,baseFactura,ivaFactura]);
  assert.deepEqual(facturacion.pagos.filter(p=>p.valor>0),soloCredito ? [] : pagos);
  assert.deepEqual(facturacion.pendienteInicial.pagos.filter(p=>p.valor>0),soloCredito ? pagos : []);
  assert.equal(local.envios.length,Number(emitir));
  const llamadas = local.api.createSiigoInvoiceForRegistro.mock.calls;
  assert.equal(llamadas.length,Number(emitir));
  if (emitir) {
    const entrada = llamadas[0].arguments[0];
    const usada = entrada.sede;
    assert.deepEqual([usada.id,usada.nombre,usada.siigoItemCode],[emisor.id,emisor.nombre,"001"]);
    assert.deepEqual([entrada.clienteNombre,entrada.tipoDocumento,entrada.documentoNumero],
      [previo.clienteNombre,previo.tipoDocumento,previo.documentoNumero]);
    const {customer,items,payments,document,number,cost_center,seller} = local.envios[0].solicitud;
    assert.deepEqual(customer,{identification:previo.documentoNumero,branch_office:0});
    for (const {nombre,valor} of creditos) {
      assert.ok(local.envios[0].solicitud.observations.includes(nombre+" COP "+valor.toFixed(2)));
    }
    assert.deepEqual([document.id,number,cost_center,seller],[emisor.fv,emisor.automatico ? undefined:80421,emisor.centro,103]);
    assert.deepEqual([items.length,items[0].code,items[0].quantity,items[0].taxes[0].id],[1,"001",1,2131]);
    assert.equal(items[0].taxed_price,facturado);
    assert.deepEqual([local.original.total,local.original.items[0].price,local.original.items[0].taxes[0].value],
      [facturado,baseFactura,ivaFactura]);
    const banco = soloCredito ? 0 : pagos.find(p=>p.tipo==="TRANSFERENCIA")?.valor ?? 0;
    assert.deepEqual(payments.map(p=>[p.id,p.value,p.due_date]).sort(),
      [[910,facturado-banco,undefined],...(banco ? [[915,banco,undefined]]:[])]);
  } else {
    assert.deepEqual(local.historial,[]);
    assert.equal((await pg.query('SELECT * FROM "SiigoEventoFiscal"')).rows.length,0);
    assert.equal(registro.numeroFactura,null);
  }
  const {resumen,bolsa} = await consultar();
  const ivaOperativo = fiscal.contado || fiscal.esIphone ? 0 : iva;
  const netoOperativo = Number((total-ivaOperativo).toFixed(2));
  if (compraEsperada) assert.equal(Number(resumen.saldo),compraEsperada.saldo);
  const porSede = await consultar(String(sede.id)), central = await consultar("central");
  if (perfil.nombre === "Stand Solutions") {
    assert.notEqual(sede.id,online.id);
    assert.equal(emisor.id,online.id);
    const porEmisor = await consultar(String(online.id));
    assert.deepEqual([porEmisor.resumen.ventas,porEmisor.bolsa.facturas],[0,0]);
  }
  for (const p of [resumen,porSede.resumen]) {
    assert.deepEqual([p.ventas,p.sinDesglose,p.conIva,p.sinIva,Number(p.total),Number(p.neto),Number(p.generado),
      Number(p.utilidad),Number(p.margen)],[1,0,0,0,total,netoOperativo,ivaOperativo,utilidad,Number((100*utilidad/netoOperativo).toFixed(2))]);
    assert.deepEqual([Number(p.netoFiscal), Number(p.generadoFiscal)], [base, iva]);
  }
  assert.deepEqual([Number(resumen.descontable),Number(central.resumen.descontable),Number(porSede.resumen.descontable),
    Number(resumen.saldo)],[descontable,descontable,0,Number((ivaOperativo-descontable).toFixed(2))]);
  assert.equal(Number(resumen.saldoFiscal),Number((iva-descontable).toFixed(2)));
  assert.equal(Number(resumen.saldoAcumulado),Number((ivaOperativo-descontable).toFixed(2)));
  assert.deepEqual([bolsa.facturas,Number(bolsa.mes),Number(porSede.bolsa.mes)],
    [Number(emitir),emitir ? ivaFactura:0,emitir ? ivaFactura:0]);
  const {arqueo,diario,mensual} = await comprobarCierreIva({
    pg,venta,registro,fecha,sede,cajaEsperada:caja,utilidadEsperada:utilidad,
  });
  const {rows:documentos} = await pg.query('SELECT tipo, "ventaId", "sedeId", iva FROM "IvaFacturado"');
  assert.deepEqual(documentos.map(d=>[d.tipo,d.ventaId,d.sedeId,Number(d.iva)]),
    emitir ? [["FV",venta.id,sede.id,ivaFactura]] : []);
  assert.deepEqual((await pg.query('SELECT detalle FROM "VentaFiscal"')).rows,[{detalle:fiscal}]);
  t.diagnostic(JSON.stringify({sede:sede.nombre,emisor:emitir ? emisor.nombre:null,
    fv:local.envios[0]?.solicitud.document.id,centro:local.envios[0]?.solicitud.cost_center,
    referencia,creditos,costo,historico,baseCompra:compraEsperada?.base,ivaProveedor:compraEsperada?.iva,
    costoContable:fiscal.costoContable,comisionFinanciera,comision:fiscal.comision,salida:fiscal.salida,
    total,base,iva,descontable,saldo:resumen.saldo,bolsa:bolsa.mes,desembolso,
    utilidad,margen:resumen.margen,arqueo,diario,mensual}));
  return {venta,diario,mensual,fiscal,solicitud:local.envios[0]?.solicitud,respuesta:local.original,bolsa,consultarFacturador};
}

test("IVA integral · compra gravada → despacho → asesor → dos financieras → caja → utilidad", t=>recorrer(t));
const comerciales = perfiles.filter(p=>!p.lote);
assert.equal(comerciales.length,11);
for (const perfil of comerciales.filter(p=>p.id!==emisores[0].id)) {
  test("IVA integral · "+perfil.nombre+" · compra, venta, bolsa, cierre y utilidad", t=>recorrer(t,{perfil}));
}
test("IVA integral · compra sin IVA de 2026 y cobro mixto en 2027", t=>recorrer(t,{
  conIva:false,descontable:0,pagos:[efectivo(100000),transferencia(200000)],caja:85000,utilidad:173571.43,
}));
test("IVA integral · recuperación parcial e interruptor apagado, sin reserva", t=>recorrer(t,{
  descontable:75000,encendido:false,emitir:false,utilidad:248571.43,
}));
test("IVA integral · contado en pausa conserva IVA generado pero lo omite de la utilidad", t=>recorrer(t,{
  descontable:0,creditos:[],pagos:[efectivo(1700000)],comisionFinanciera:0,utilidad:495000,caja:1685000,emitir:false,
}));
test("IVA integral · iPhone financiado queda en pausa y la utilidad interna omite IVA", t=>recorrer(t,{
  referencia:"IPHONE 13 EXHIBICION 128GB",utilidad:635000,emitir:false,
}));
test("IVA integral · crédito de un millón sin inicial, comisión del 5 % y caja en cero", t=>recorrer(t,{
  costo:833000,descontable:133000,creditos:[{nombre:"ADDI",valor:1000000}],pagos:[],gasto:0,
  total:1000000,base:840336.13,iva:159663.87,utilidad:90336.13,caja:0,
}));
for (const [fecha,facturado,base,iva] of [
  ["2027-01-31",1000000,840336.13,159663.87],
  ["2027-02-01",1100000,924369.75,175630.25],
]) {
  test("NOTE 17 · SUMASPAY · "+fecha+" · comprador final, caja y crédito sin duplicar ingresos", async t=>{
    const {venta,diario,mensual,fiscal,solicitud,respuesta,bolsa,consultarFacturador} = await recorrer(t,{
      fecha,referencia:"NOTE 17",historico:true,conIva:false,descontable:0,costo:785000,
      pagos:[efectivo(100000)],creditos:[{nombre:"SUMASPAY",valor:1000000}],comisionFinanciera:0,
      total:1100000,base:924369.75,iva:175630.25,utilidad:124369.75,caja:85000,
    });
    assert.match(solicitud.observations,/NOTE 17/);
    assert.ok(solicitud.observations.includes(imei));
    assert.match(solicitud.observations,/SUMASPAY/);
    assert.deepEqual([solicitud.date,solicitud.items[0].taxed_price,solicitud.payments[0].value],[fecha,facturado,facturado]);
    const [impuesto] = respuesta.items[0].taxes;
    assert.deepEqual([impuesto.percentage,impuesto.base_value,impuesto.value,Number(bolsa.mes)],[19,base,iva,iva]);
    const {facturacion, ...historica} = fiscal;
    const pendiente = facturacion.pendienteInicial;
    assert.deepEqual([pendiente.total,pendiente.neto,pendiente.iva],
      fecha==="2027-01-31" ? [100000,84033.62,15966.38] : [0,0,0]);
    // Una operación de la misma fecha guardada antes del cambio carece de
    // este desglose. Su lectura debe respetar los importes originales.
    const {documentoFacturableVenta} = modules({}).load("lib/iva-facturacion.ts");
    const original = structuredClone(historica);
    const anterior = documentoFacturableVenta(historica);
    assert.deepEqual([anterior.total,anterior.lineas[0].iva,anterior.pagos[0].valor],[1100000,175630.25,100000]);
    assert.deepEqual(historica,original);
    assert.deepEqual(venta.financierasDetalle.map(f=>[f.nombre,Number(f.valorBruto)]),[["SUMASPAY",1000000]]);
    assert.deepEqual([venta.ingreso1,Number(venta.primerValor),Number(venta.segundoValor)],["EFECTIVO",100000,0]);
    for (const cierre of [diario,mensual]) {
      assert.deepEqual([cierre.ventas,cierre.cobrosDirectos,cierre.financieras,cierre.caja],[1,100000,1000000,85000]);
    }
    const listado = await consultarFacturador();
    assert.equal(listado.status,200);
    const {registros} = await listado.json();
    assert.equal(registros.length,1);
    const [fila] = registros;
    assert.deepEqual([fila.ventaIdRelacionada,fila.documentoNumero,fila.cuotaInicial],
      [venta.id,solicitud.customer.identification,100000]);
    assert.deepEqual(fila.facturacion,{totalVenta:1100000,totalFactura:facturado,inicialPendiente:pendiente});
    assert.deepEqual(fila.fiscal.map(l=>[l.total,l.base,l.iva,l.porcentaje]),[[facturado,base,iva,19]]);
  });
}
// La inicial en efectivo de $300.000 forma parte del precio con IVA. Incluso
// en el caso pausado, los créditos juntos quedan por debajo de $2.500.000.
for (const [total,alcanos,base,iva,utilidad,emitir] of [
  [2000000, 700000,1680672.27,319327.73, 615672.27,true],
  [2000001, 700001,1680673.11,319327.89, 615673.11,true],
  [2500000,1200000,2100840.34,399159.66,1035840.34,true],
  [2500001,1200001,2100841.18,399159.82,1035841.18,false],
]) {
  test("IVA integral · límite de ventas · $"+total.toLocaleString("es-CO")+
    (emitir ? " con emisión simulada" : " en pausa por el total con inicial"), t=>recorrer(t,{
    creditos:[{nombre:"ALCANOS",valor:alcanos},doble[1]],total,base,iva,utilidad,emitir,verificarLimite:true,
  }));
}

// El precio final no cambia al variar las condiciones del crédito. La misma
// venta conserva su IVA y solo cambia la intermediación sobre el millón.
for (const [nombre,porcentaje,intermediacion,utilidad,utilidadConDescuento] of [
  ["PAYJOY",0,0,124369.75,249705.88], ["PAYJOY",3,30000,94369.75,219705.88],
  ["ADDI",5,50000,74369.75,199705.88],
]) {
  const venta = {
    referencia:"NOTE 17 256GB",costo:785000,
    pagos:[efectivo(100000)],creditos:[{nombre,valor:1000000}],porcentajePayjoy:nombre==="PAYJOY"?porcentaje:0,
    total:1100000,base:924369.75,iva:175630.25,comisionFinanciera:intermediacion,utilidad,caja:85000,
  };
  const escenario = concepto => venta.referencia+" · "+concepto+" · "+nombre+" al "+porcentaje+" % sobre el crédito bruto";
  test(escenario("inventario anterior"), t=>recorrer(t,{
    ...venta,historico:true,conIva:false,descontable:0,
  }));
  test(escenario("$785.000 IVA incluido y descontable"), t=>recorrer(t,{
    ...venta,descontable:125336.13,utilidad:utilidadConDescuento,
    compraEsperada:{base:659663.87,iva:125336.13,contable:659663.87,bruto:264705.88,saldo:50294.12},
  }));
  test(escenario("$785.000 IVA incluido sin derecho a descuento"), t=>recorrer(t,{
    ...venta,descontable:0,
    compraEsperada:{base:659663.87,iva:125336.13,contable:785000,bruto:139369.75,saldo:175630.25},
  }));
  // Bodega recibe el total de la factura de compra. Si $785.000 es la base,
  // el ingreso se registra por $934.150 y se recuperan $149.150.
  test(escenario("$785.000 antes de IVA, totalmente descontable"), t=>recorrer(t,{
    ...venta,costo:934150,descontable:149150,
    compraEsperada:{base:785000,iva:149150,contable:785000,bruto:139369.75,saldo:26480.25},
  }));
}
