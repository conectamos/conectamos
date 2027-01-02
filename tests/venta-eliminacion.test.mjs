import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { modules } from "./invoice-payments-test-helpers.mjs";

const actor = { id: 7, nombre: "Administrador QA", rolNombre: "ADMIN", perfilTipo: null, perfilId: null };
const solicitud = { motivo: "Devolución autorizada de ensayo", confirmar: true, requestId: "00000000-0000-4000-8000-000000000001" };
const sql = f => readFileSync(new URL("../scripts/" + f, import.meta.url), "utf8");
const valores = a => a.map(v => v instanceof Date ? v.toISOString() : v);
function adaptar(pg, fallos = {}) {
  const tags = (p, a) => pg.query(p.reduce((s,x,i)=>s+(i?"$"+i:"")+x,""), valores(a));
  const update = async (tabla, data, campo, id) => {
    const keys = Object.keys(data);
    return pg.query('UPDATE "'+tabla+'" SET '+keys.map((k,i)=>'"'+k+'"=$'+(i+1)).join(",")+' WHERE "'+campo+'"=$'+(keys.length+1)+' RETURNING *',
      valores([...Object.values(data),id]));
  };
  const insertar = async (tabla, data) => {
    const keys = Object.keys(data);
    return pg.query('INSERT INTO "'+tabla+'" ('+keys.map(k=>'"'+k+'"').join(",")+') VALUES ('+keys.map((_,i)=>"$"+(i+1)).join(",")+') RETURNING *',valores(Object.values(data)));
  };
  return {
    $queryRaw: async (p,...a)=>(await tags(p,a)).rows,
    $executeRaw: async (p,...a)=>(await tags(p,a)).affectedRows,
    $transaction: fn=>pg.transaction(tx=>fn(adaptar(tx,fallos))),
    registroVendedorVenta: { updateMany: async ({where,data})=>({count:(await update("RegistroVendedorVenta",data,"ventaIdRelacionada",where.ventaIdRelacionada)).affectedRows}) },
    inventarioSede: { findUnique: async ({where})=>(await pg.query('SELECT * FROM "InventarioSede" WHERE id=$1',[where.id])).rows[0],
      update: async ({where,data})=>(await update("InventarioSede",data,"id",where.id)).rows[0] },
    venta: { count: async ({where})=>Number((await pg.query('SELECT count(*) AS n FROM "Venta" WHERE "inventarioSedeId"=$1 AND id<>$2',[where.inventarioSedeId,where.id.not])).rows[0].n),
      delete: async ({where})=>(await pg.query('DELETE FROM "Venta" WHERE id=$1 RETURNING *',[where.id])).rows[0] },
    movimientoInventario: { create: async ({data})=>{ if(fallos.movimiento) throw Error("Fallo de almacenamiento simulado"); return (await insertar("MovimientoInventario",data)).rows[0]; } },
    sede: { findFirst: async ()=>(await pg.query('SELECT * FROM "Sede" WHERE nombre=\'ONLINE\'')).rows[0] },
  };
}
async function entorno(t,{factura=false,historica=false,inventario="VENDIDO",falloNota=false}={}) {
  const pg=new PGlite(); t.after(()=>pg.close());
  await pg.exec(`
    CREATE TABLE "Usuario"(id int PRIMARY KEY,nombre text);
    CREATE TABLE "Sede"(id int PRIMARY KEY,nombre text,"soloInventarioPorCobrar" boolean DEFAULT false);
    CREATE TABLE "InventarioSede"(id int PRIMARY KEY,imei text,referencia text,color text,costo numeric,
      "estadoActual" text,"estadoAnterior" text,"fechaMovimiento" timestamptz,observacion text,origen text,"estadoFinanciero" text);
    CREATE TABLE "Venta"(id int PRIMARY KEY,"idVenta" text UNIQUE,fecha timestamptz,"updatedAt" timestamptz,
      servicio text,serial text,descripcion text,"sedeId" int REFERENCES "Sede", "usuarioId" int REFERENCES "Usuario",
      "inventarioSedeId" int REFERENCES "InventarioSede",utilidad numeric,comision numeric,salida numeric,ingreso numeric,"cajaOficina" numeric);
    CREATE TABLE "RegistroVendedorVenta"(id int PRIMARY KEY,"sedeId" int,"ventaIdRelacionada" int,
      "estadoVentaRegistro" text,"estadoFacturacion" text,"numeroFactura" text,"siigoInvoiceId" text,"siigoInvoiceName" text,"siigoInvoiceAttempt" int DEFAULT 0,
      "siigoCreditNoteId" text,"siigoCreditNoteName" text,"siigoCreditNoteStatus" text,
      "clienteNombre" text,"tipoDocumento" text,"documentoNumero" text,"plataformaCredito" text,"updatedAt" timestamptz,"createdAt" timestamptz);
    CREATE TABLE "IvaFacturado"("documentoId" text PRIMARY KEY,tipo text,"ventaId" int,iva numeric);
    CREATE TABLE "MovimientoInventario"(id serial PRIMARY KEY,imei text,"tipoMovimiento" text,referencia text,color text,costo numeric,
      "sedeId" int,"estadoFinanciero" text,origen text,observacion text);
    INSERT INTO "Usuario" VALUES(7,'Administrador QA');
    INSERT INTO "Sede"(id,nombre) VALUES(1,'SEDE QA');
    INSERT INTO "InventarioSede" VALUES(3,'000000000000001','NOTE 17','VERDE',785000,'VENDIDO',NULL,NULL,NULL,'COMPRA','PAGO');
    INSERT INTO "Venta" VALUES(10,'VTA-QA','2027-01-18','2027-01-18','FINANCIERA','000000000000001','NOTE 17',1,7,3,124369.75,10000,5000,100000,85000);
    INSERT INTO "RegistroVendedorVenta"(id,"sedeId","ventaIdRelacionada","estadoVentaRegistro","estadoFacturacion","clienteNombre","tipoDocumento","documentoNumero","plataformaCredito","updatedAt","createdAt")
      VALUES(20,1,10,'CONVERTIDO_EN_VENTA','PENDIENTE','Comprador QA','CC','100001','SUMASPAY','2027-01-18','2027-01-18');
  `);
  await pg.exec(sql("apply-iva.sql"));
  if(!historica) await pg.query(`INSERT INTO "VentaFiscal"("ventaId","registroId","sedeId",fecha,total,neto,iva,utilidad,detalle,autor)
    VALUES(10,20,1,'2027-01-18',1100000,924369.75,175630.25,124369.75,$1::jsonb,'QA')`,[JSON.stringify({
      ventaId:10,registroId:20,fecha:"2027-01-18",total:1100000,neto:924369.75,iva:175630.25,utilidad:124369.75,
      lineas:[{regla:{id:1,categoria:"TELEFONIA",tratamiento:"GRAVADO",porcentaje:19},total:1100000,base:924369.75,neto:924369.75,iva:175630.25}],
      facturacion:{version:1,total:1000000,neto:840336.13,iva:159663.87,lineas:[],pagos:[],pendienteInicial:{total:100000,neto:84033.62,iva:15966.38,pagos:[]}},
    })]);
  await pg.exec(sql("apply-venta-eliminacion.sql"));
  if(factura) await pg.exec(`UPDATE "RegistroVendedorVenta" SET "estadoFacturacion"='FACTURADO',"siigoInvoiceId"='fv-qa',"numeroFactura"='FV-QA',"siigoInvoiceName"='FV-QA',"siigoInvoiceAttempt"=1;
    INSERT INTO "IvaFacturado" VALUES('fv-qa','FV',10,159663.87)`);
  await pg.query('UPDATE "InventarioSede" SET "estadoActual"=$1',[inventario]);
  const fallos={},db=adaptar(pg,fallos),notas=[];
  const mockFiscal={
    requiereConsultaDian:e=>["PENDIENTE_DIAN","RECHAZADA_DIAN","POR_CONCILIAR"].includes(e),
    leerControlSiigo:async()=>null,
    consultarEstadoFiscal:async()=>{ await pg.exec('UPDATE "RegistroVendedorVenta" SET "estadoFacturacion"=\'FACTURADO\''); },
    emitirNotaFiscal:async r=>{
      notas.push(r);
      if(falloNota) throw Error("Nota incierta de ensayo");
      await pg.exec(`UPDATE "RegistroVendedorVenta" SET "estadoFacturacion"='NOTA_CREDITO',"siigoCreditNoteId"='nc-qa',"siigoCreditNoteName"='NC-QA',"siigoCreditNoteStatus"='Accepted';
        INSERT INTO "IvaFacturado" VALUES('nc-qa','NC',10,159663.87)`);
      return {id:"nc-qa",name:"NC-QA"};
    },
  };
  const {load}=modules(db,{mocks:{"@/lib/siigo-fiscal":mockFiscal}});
  return {pg,fallos,notas,...load("lib/venta-eliminacion.ts")};
}
const filas=(e,tabla)=>e.pg.query('SELECT * FROM "'+tabla+'"').then(r=>r.rows);

test("la consulta es de solo lectura y ADMIN sin perfil retira una venta conservando fiscal y archivo exactos",async t=>{
  const e=await entorno(t),antes=(await e.pg.query('SELECT to_jsonb(v) AS original FROM "Venta" v')).rows[0].original;
  const plan=await e.consultarEliminacionVenta(actor,10);
  assert.equal(plan.requiereNotaCredito,false);assert.equal(plan.venta.total,1100000);assert.equal(plan.bloqueo,null);
  assert.equal((await filas(e,"RegistroVendedorVenta"))[0].estadoVentaRegistro,"CONVERTIDO_EN_VENTA");
  assert.equal((await filas(e,"VentaEliminada")).length,0);
  const result=await e.eliminarVenta(actor,10,{...solicitud,expectedUpdatedAt:plan.venta.updatedAt});
  assert.equal(result.ok,true);assert.equal((await filas(e,"Venta")).length,0);
  const [archivo]=(await filas(e,"VentaEliminada"));
  assert.deepEqual(archivo.copiaVenta,antes);
  assert.equal(archivo.usuarioId,7);assert.equal(archivo.perfilId,null);
  assert.equal((await filas(e,"VentaFiscal")).length,1);
  assert.equal((await filas(e,"ReversionFiscal")).length,1);
  assert.equal((await filas(e,"RegistroVendedorVenta"))[0].estadoVentaRegistro,"ANULADA");
  assert.equal((await filas(e,"RegistroVendedorVenta"))[0].estadoFacturacion,"ANULADA");
  const [equipo]=await filas(e,"InventarioSede");assert.equal(equipo.estadoActual,"BODEGA");assert.equal(Number(equipo.costo),785000);
  const [mov]=await filas(e,"MovimientoInventario");assert.equal(Number(mov.costo),785000);assert.equal(mov.color,"VERDE");assert.equal(mov.origen,"COMPRA");
  const consulta=await e.leerVentaArchivada(10);assert.equal(consulta.venta.sede.nombre,"SEDE QA");assert.equal(consulta.eliminacion.autor,actor.nombre);
  assert.equal((await e.eliminarVenta(actor,10,solicitud)).yaEliminada,true);
  assert.equal((await filas(e,"VentaEliminada")).length,1);assert.equal((await filas(e,"MovimientoInventario")).length,1);assert.equal(e.notas.length,0);
});

test("la NC de crédito de enero se confirma una vez y la eliminación comercial revierte la venta completa",async t=>{
  const e=await entorno(t,{factura:true});
  assert.equal((await e.consultarEliminacionVenta(actor,10)).requiereNotaCredito,true);
  await e.eliminarVenta(actor,10,solicitud);
  assert.equal(e.notas.length,1);
  const [reg]=await filas(e,"RegistroVendedorVenta");
  assert.equal(reg.siigoInvoiceId,"fv-qa");assert.equal(reg.siigoCreditNoteId,"nc-qa");assert.equal(reg.estadoFacturacion,"NOTA_CREDITO");
  assert.equal(Number((await filas(e,"VentaFiscal"))[0].total),1100000);
  assert.equal((await filas(e,"ReversionFiscal")).length,1);
  assert.equal(Number((await filas(e,"IvaFacturado")).find(r=>r.tipo==="NC").iva),159663.87);
  await e.eliminarVenta(actor,10,solicitud);assert.equal(e.notas.length,1);
});

test("un fallo final conserva la NC confirmada y reintentar no vuelve a emitirla",async t=>{
  const e=await entorno(t,{factura:true});e.fallos.movimiento=true;
  await assert.rejects(e.eliminarVenta(actor,10,solicitud),/almacenamiento/);
  assert.equal((await filas(e,"Venta")).length,1);assert.equal((await filas(e,"VentaEliminada")).length,0);
  assert.equal((await filas(e,"ReversionFiscal")).length,0);assert.equal((await filas(e,"InventarioSede"))[0].estadoActual,"VENDIDO");
  e.fallos.movimiento=false;await e.eliminarVenta(actor,10,solicitud);
  assert.equal(e.notas.length,1);assert.equal((await filas(e,"VentaEliminada")).length,1);
});

test("nota incierta o inventario incompatible conserva la venta y nunca emite una NC antes de validar inventario",async t=>{
  const e=await entorno(t,{factura:true,inventario:"PRESTAMO"});
  assert.match((await e.consultarEliminacionVenta(actor,10)).bloqueo,/movimiento operativo/);
  await assert.rejects(e.eliminarVenta(actor,10,solicitud),/movimiento operativo/);
  assert.equal(e.notas.length,0);assert.equal((await filas(e,"RegistroVendedorVenta"))[0].estadoVentaRegistro,"CONVERTIDO_EN_VENTA");
  const incierta=await entorno(t,{factura:true,falloNota:true});
  await assert.rejects(incierta.eliminarVenta(actor,10,solicitud),/incierta/);
  assert.equal((await filas(incierta,"Venta")).length,1);assert.equal((await filas(incierta,"VentaEliminada")).length,0);
});

test("legacy sin factura se retira sin inventar precio o nota y legacy con documento exige conciliación",async t=>{
  const e=await entorno(t,{historica:true});
  assert.equal((await e.consultarEliminacionVenta(actor,10)).venta.total,null);
  await e.eliminarVenta(actor,10,solicitud);assert.equal(e.notas.length,0);
  assert.equal((await filas(e,"VentaEliminada")).length,1);
  const conDoc=await entorno(t,{historica:true,factura:true});
  assert.match((await conDoc.consultarEliminacionVenta(actor,10)).bloqueo,/histórica sin desglose/);
  await assert.rejects(conDoc.eliminarVenta(actor,10,solicitud),/histórica sin desglose/);
  assert.equal(conDoc.notas.length,0);assert.equal((await filas(conDoc,"Venta")).length,1);
});

test("auditor o falta de confirmación, motivo y versión válida no producen mutaciones",async t=>{
  const e=await entorno(t);
  await assert.rejects(e.eliminarVenta({...actor,rolNombre:"AUDITOR",perfilTipo:"AUDITOR"},10,solicitud),/Solo ADMIN/);
  await assert.rejects(e.consultarEliminacionVenta({...actor,perfilTipo:"VENDEDOR"},10),/Solo ADMIN/);
  await assert.rejects(e.eliminarVenta(actor,10,{...solicitud,confirmar:false}),/Confirma/);
  await assert.rejects(e.eliminarVenta(actor,10,{...solicitud,motivo:""}),/motivo/);
  await assert.rejects(e.eliminarVenta(actor,10,{...solicitud,expectedUpdatedAt:"2020-01-01"}),/cambió/);
  assert.equal((await filas(e,"Venta")).length,1);assert.equal((await filas(e,"VentaEliminada")).length,0);
});
