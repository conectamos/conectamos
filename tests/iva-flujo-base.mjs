import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";
import { laboratorio } from "./iva-homologacion-local.mjs";
import { configuracion, emisores, financierasPrueba, online, perfiles } from "./iva-sedes-local.mjs";
import { prepararCompras, prismaPGlite } from "./iva-flujo-compra.mjs";

export const fecha = "2027-01-18";
const configuraciones = new Map(perfiles.map(p => [p.id, configuracion(p)]));
const sql = nombre => readFileSync(new URL(nombre,import.meta.url),"utf8");

// Extensiones de Prisma que requiere la aprobación. Las mismas transacciones
// contienen las escrituras comerciales y fiscales, incluidas las reservas.
function adaptar(pg) {
  const db = prismaPGlite(pg);
  db.$transaction = fn => pg.transaction(tx => fn(adaptar(tx)));
  db.perfilVendedor = {findUnique: async ({where}) =>
    (await pg.query('SELECT * FROM "PerfilVendedor" WHERE id=$1',[where.id])).rows[0] ?? null};
  db.facturaInventarioStandItem = {findUnique: async ({where}) =>
    (await pg.query('SELECT * FROM "FacturaInventarioStandItem" WHERE imei=$1',[where.imei])).rows[0] ?? null};
  // El SELECT de ONLINE se resuelve con los filtros reales de la ruta.
  // Las columnas de configuración se completan según la sede encontrada.
  const sedes = db.sede.findMany;
  db.sede.findMany = async (args={}) => {
    if (!args.select?.siigoEnabled) return sedes(args);
    const filas = await sedes({...args,select:{id:true,nombre:true,codigo:true}});
    return filas.map(fila => ({...fila,...configuraciones.get(fila.id)}));
  };
  for (const modelo of [db.inventarioSede,db.registroVendedorVenta]) {
    const buscar = modelo.findMany;
    modelo.findMany = async (args={}) => {
      if (!args.select?.sede) return buscar(args);
      const filas = await buscar({...args,select:{...args.select,sedeId:true}});
      return filas.map(fila => ({...fila,sede:configuraciones.get(fila.sedeId) ?? null}));
    };
  }
  const registros = db.registroVendedorVenta;
  const actualizar = registros.update.bind(registros);
  registros.update = async args => {
    if (args.data.siigoInvoiceAttempt?.increment !== 1) return actualizar(args);
    const {rows} = await pg.query(`UPDATE "RegistroVendedorVenta"
      SET "siigoInvoiceAttempt"="siigoInvoiceAttempt"+1,"estadoFacturacion"=$1
      WHERE id=$2 RETURNING "siigoInvoiceAttempt"`, [args.data.estadoFacturacion,args.where.id]);
    return rows[0];
  };
  return db;
}

export async function iniciar(t, perfil = emisores[0], financieras = financierasPrueba(), fechaVenta = fecha) {
  assert.equal(perfil.lote,false,"El recorrido comercial requiere una sede de ventas");
  const sede = {id:perfil.id,nombre:perfil.nombre};
  const emisor = perfil.nombre === "Stand Solutions" ? online : perfil;
  // Fijar el reloj antes de inicializar PostgreSQL mantiene la vigencia,
  // los timestamps de la base y el día de Bogotá sincronizados.
  t.mock.timers.enable({apis:["Date"],now:Date.parse(fechaVenta+"T17:00:00Z")-86400000});
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(sql("./fixtures/iva-flujo.sql"));
  await pg.exec('ALTER TABLE "Sede" ADD COLUMN codigo text');
  for (const p of perfiles) {
    await pg.query(`INSERT INTO "Sede"(id,nombre,codigo,"soloInventarioPorCobrar") VALUES ($1,$2,$3,$4)
      ON CONFLICT (id) DO UPDATE SET nombre=excluded.nombre, codigo=excluded.codigo,
      "soloInventarioPorCobrar"=excluded."soloInventarioPorCobrar"`,
    [p.id,p.nombre,p.nombre.toUpperCase().replaceAll(" ","-"),p.lote]);
  }
  await pg.query('UPDATE "PerfilVendedor" SET "sedeId"=$1 WHERE id=20',[sede.id]);
  await pg.exec(sql("../scripts/apply-iva.sql"));
  await prepararCompras(pg);
  await pg.exec(sql("../scripts/apply-iva-siigo.sql"));
  await pg.exec('CREATE TABLE IF NOT EXISTS "GastoCartera" (id serial PRIMARY KEY, "sedeId" int REFERENCES "Sede"(id), valor double precision, observacion text)');
  await pg.exec(sql("../scripts/apply-iva-pagos.sql"));
  await pg.exec(sql("../scripts/apply-iva-reserva-operativa.sql"));
  await pg.exec(sql("../scripts/apply-iva-reserva-mensual.sql"));
  // La única implementación de Siigo accesible ejecuta el cliente en una VM
  // cuyo fetch responde con JSON local. Ninguna credencial o URL de la app.
  const local = laboratorio({
    fv:{id:emisor.fv,automatic_number:emisor.automatico,consecutive:80421,cost_center_default:emisor.predeterminado},
    mapa:JSON.stringify({[emisor.id]:{TRANSFERENCIA:915,VOUCHER:913}}),
  });
  // Los datos de Stand Solutions coinciden con ONLINE. Observar el emisor
  // que llegó al cliente permite detectar si la ruta dejó de sustituirlo.
  t.mock.method(local.api,"createSiigoInvoiceForRegistro");
  local.fecha(fechaVenta);
  const db = adaptar(pg);
  const { load } = modules(db,{session:{...admin,nombre:"QA",sedeNombre:"BODEGA PRINCIPAL",sedeId:99}, mocks:{
    "next/server":{NextResponse:Response},
    "@/app/generated/prisma/client":{Prisma:{JsonNull:null}},
    "@/lib/siigo":local.api,
    "@/lib/vendor-profile-schema":{ensureVendorProfilesSchema:async()=>{}},
    "@/lib/vendor-welcome-message":{ensureSystemConfigSchema:async()=>{}},
    "@/lib/ventas-personal":{obtenerCatalogoPersonalVenta:async()=>({financieras})},
  }});
  const {POST} = load("app/api/ventas/route.ts");
  const aprobar = async body => {
    const respuesta = await POST(new Request("https://ventas.invalid/api/ventas",{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
    }));
    return {status:respuesta.status,...await respuesta.json()};
  };
  const activar = async () => {
    const respuesta = await load("app/api/iva/reglas/route.ts").POST(new Request("https://ventas.invalid/api/iva/reglas",{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({categoria:"TELEFONIA",desde:fechaVenta,tratamiento:"GRAVADO",porcentaje:19,
        impuestoSiigoId:2131,codigoSiigo:"001",motivo:"Prueba local de la vigencia"}),
    }));
    const datos = await respuesta.json();
    assert.equal(respuesta.status,201,JSON.stringify(datos));
    assert.equal(datos.reglas[0].desde,fechaVenta);
    assert.equal(datos.reglas[0].autor,admin.id+" · "+admin.perfilNombre);
  };
  const consultar = sedeId => load("lib/iva-dashboard.ts").consultarPanelIva(admin,{period:fechaVenta.slice(0,7),sedeId});
  const consultarFacturador = () => load("app/api/facturador/registros/route.ts").GET();
  const interruptor = valor => load("lib/siigo-sales-billing.ts").guardarFacturacionVentasSiigo(valor,"QA");
  return {pg,db,local,aprobar,activar,consultar,consultarFacturador,interruptor,sede,emisor};
}
