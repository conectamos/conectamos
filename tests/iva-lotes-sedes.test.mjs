import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";
import { prismaPGlite } from "./helpers/bodega-iphone-db.mjs";
import { laboratorio } from "./iva-homologacion-local.mjs";
import { configuracion, perfiles } from "./iva-sedes-local.mjs";

// Una sola base para todas las sedes del grupo. La reserva de consecutivo y
// la Bolsa IVA se comprueban contra las tablas y restricciones del laboratorio.
async function preparar(t) {
  t.mock.timers.enable({ apis:["Date"], now:Date.parse("2027-01-31T17:00:00Z") });
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Sede" (id integer PRIMARY KEY);
    CREATE TABLE "Venta" (id integer PRIMARY KEY, serial text);
    CREATE TABLE "RegistroVendedorVenta" (id integer PRIMARY KEY);
    CREATE TABLE "InventarioSede" (id serial PRIMARY KEY, imei text UNIQUE, "sedeId" int, costo float8,
      "tipoProducto" text DEFAULT 'TELEFONIA', referencia text DEFAULT 'Equipo QA', "estadoActual" text DEFAULT 'BODEGA');
    CREATE TABLE "FacturaInventarioStand" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede", total numeric,
      datos jsonb NOT NULL, "createdAt" timestamptz DEFAULT now());
    CREATE TABLE "FacturaInventarioStandItem" (imei text PRIMARY KEY, "facturaId" int REFERENCES "FacturaInventarioStand");
  `);
  for (const script of ["iva", "iva-siigo"]) {
    await pg.exec(readFileSync(new URL("../scripts/apply-" + script + ".sql",import.meta.url),"utf8"));
  }
  await pg.exec(`INSERT INTO "ReglaIva"
    (categoria,desde,tratamiento,porcentaje,"impuestoSiigoId","codigoSiigo",autor,motivo)
    VALUES ('TELEFONIA','2027-01-01','GRAVADO',19,2131,'001','QA','Simulación de lotes')`);
  return pg;
}

function adaptar(pg, sede) {
  const db = prismaPGlite(pg);
  db.$transaction = callback => pg.transaction(tx => callback(adaptar(tx,sede)));
  db.sede.findUnique = async ({where}) => where.id === sede.id ? sede : null;
  const listar = db.inventarioSede.findMany;
  db.inventarioSede.findMany = async ({where}) => (await listar({where,orderBy:{id:"asc"}}))
    .map(item => ({...item,sede}));
  db.facturaInventarioStand = {
    async create({data}) {
      const datos = {...data,items:data.items.create,siigoInvoiceId:null};
      const [{id}] = (await pg.query(`INSERT INTO "FacturaInventarioStand" ("sedeId",total,datos)
        VALUES ($1,$2,$3::jsonb) RETURNING id`,[data.sedeId,data.total,JSON.stringify(datos)])).rows;
      for (const item of datos.items) {
        await pg.query('INSERT INTO "FacturaInventarioStandItem" VALUES ($1,$2)',[item.imei,id]);
      }
      return {id};
    },
    async findUniqueOrThrow({where}) {
      const [fila] = (await pg.query('SELECT * FROM "FacturaInventarioStand" WHERE id=$1',[where.id])).rows;
      return {...fila.datos,id:fila.id,createdAt:fila.createdAt};
    },
    async updateMany({where:{id,...filtro},data}) {
      const resultado = await pg.query(`UPDATE "FacturaInventarioStand" SET datos=datos || $1::jsonb
        WHERE id=$2 AND datos @> $3::jsonb`,[JSON.stringify(data),id,JSON.stringify(filtro)]);
      return {count:resultado.affectedRows};
    },
  };
  db.facturaInventarioStandItem = {
    async findMany({where}) {
      const {rows} = await pg.query('SELECT * FROM "FacturaInventarioStandItem" WHERE imei=ANY($1::text[])',[where.imei.in]);
      return Promise.all(rows.map(async item => ({
        imei:item.imei, factura:await db.facturaInventarioStand.findUniqueOrThrow({where:{id:item.facturaId}}),
      })));
    },
  };
  return db;
}

async function probarLote(pg,p,numero) {
  const sede = {
    ...configuracion(p), soloInventarioPorCobrar:p.lote, facturacionNombre:"Empresa QA",
    facturacionTipoDocumento:"NIT", facturacionDocumento:"000001", facturacionCorreo:"lote@qa.invalid",
    facturacionTelefono:"3000000001", facturacionDireccion:"Calle QA",
  };
  const local = laboratorio({
    fv:{id:p.fv,automatic_number:p.automatico,consecutive:numero},
    alResponder(fv) { fv.id = "00000000-0000-4000-8000-" + String(numero).padStart(12,"0"); fv.name = "FV-QA-"+numero; },
  });
  const db = adaptar(pg,sede);
  const {load} = modules(db,{session:{...admin,nombre:"QA",usuario:"QA"},mocks:{
    "next/server":{NextResponse:Response}, "@/lib/siigo":local.api,
    "@/lib/vendor-profile-schema":{ensureVendorProfilesSchema:async()=>{}},
  }});
  await pg.query('INSERT INTO "Sede" VALUES ($1)',[p.id]);
  const imeis = [1,2].map(n=>String(p.id*10+n).padStart(15,"0"));
  const {rows} = await pg.query(`INSERT INTO "InventarioSede" (imei,"sedeId",costo)
    VALUES ($1,$3,1190000),($2,$3,810000) RETURNING id`,[...imeis,p.id]);
  const {POST} = load("app/api/inventario/factura-stand/route.ts");
  const enviar = () => POST(new Request("https://inventario.invalid/api/inventario/factura-stand",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({inventarioIds:rows.map(r=>r.id)}),
  }));
  if (!p.lote) {
    assert.equal((await enviar()).status,400);
    assert.equal(local.historial.length,0);
    sede.soloInventarioPorCobrar = true; // Solo para probar la variante condicional, sin alterar el perfil.
  }
  const res = await enviar();
  const salida = await res.json();
  assert.equal(res.status,200,JSON.stringify(salida));
  assert.deepEqual([salida.factura.estado,salida.factura.total,salida.factura.cantidad,salida.factura.sedeNombre],
    ["EMITIDA",2000000,2,p.nombre]);
  const reintento = await enviar();
  assert.equal(reintento.status,409);
  assert.match((await reintento.json()).error,/sigue bloqueada/);
  assert.equal(local.envios.length,1);
  const [{clave,solicitud:fv}] = local.envios;
  assert.equal(clave,"CSTAND"+salida.factura.id+"N1");
  assert.deepEqual([fv.document.id,fv.number,fv.cost_center,fv.seller],[52431,numero,114,103]);
  assert.deepEqual(fv.payments,[{id:p.pago,value:2000000,...(p.dias ? {due_date:"2027-02-15"} : {})}]);
  assert.deepEqual(fv.items.map(i=>[i.code,i.taxes,i.taxed_price]),
    [["001",[{id:2131}],1190000],["001",[{id:2131}],810000]]);
  for (const [i,imei] of imeis.entries()) assert.ok(fv.items[i].description.includes(imei));
  assert.deepEqual(local.original.items.map(i=>[i.taxes[0].base_value,i.taxes[0].value]),
    [[1000000,190000],[680672.27,129327.73]]);
  const {rows:eventos} = await pg.query('SELECT accion FROM "SiigoEventoFiscal" WHERE clave=$1 ORDER BY id',[clave]);
  assert.deepEqual(eventos.map(e=>e.accion),["RESERVADO","CONTEXTO","CONFIRMADO"]);
  const bolsa = id => load("lib/iva-dashboard.ts").consultarBolsaIva(admin,
    {key:"2027-01",end:new Date("2027-02-01T05:00:00Z")},id);
  const parcial = await bolsa(p.id);
  assert.deepEqual([parcial.facturas,Number(parcial.ventasMes),Number(parcial.standsMes)],[1,0,319327.73]);
  return bolsa(null);
}

test("Lotes en 001 · comprobante 52431 compartido, cuatro sedes, sin duplicar IVA ni IMEI",async t=>{
  const pg = await preparar(t);
  const lotes = perfiles.filter(p=>p.lote);
  assert.equal(lotes.length,4);
  for (const [i,p] of lotes.entries()) {
    await t.test(p.nombre,async()=>{
      const bolsa = await probarLote(pg,p,80501+i);
      assert.deepEqual([bolsa.facturas,Math.round(Number(bolsa.mes)*100)],[i+1,(i+1)*31932773]);
    });
  }
  assert.equal((await pg.query('SELECT imei FROM "FacturaInventarioStandItem"')).rows.length,8);
});

test("Stand Solutions · solo admite lote propio si se habilita solo inventario en la simulación",async t=>{
  const pg = await preparar(t);
  await probarLote(pg,perfiles.find(p=>p.nombre==="Stand Solutions"),80510);
});
