// El arqueo persiste en PostgreSQL embebido. Los informes se generan y
// vuelven a leer en memoria con la misma fila de venta aprobada por la API.
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import ExcelJS from "exceljs";
import { admin, modules } from "./invoice-payments-test-helpers.mjs";

function coincide(fila, filtro = {}) {
  return Object.entries(filtro).every(([clave, condicion]) => {
    if (clave === "AND") return condicion.every(c => coincide(fila, c));
    if (clave === "OR") return condicion.some(c => coincide(fila, c));
    if (clave === "NOT") return !coincide(fila, condicion);
    const valor = fila[clave] ?? null;
    if (condicion === null || typeof condicion !== "object") return valor === condicion;
    if ("in" in condicion) return condicion.in.includes(valor);
    if ("gte" in condicion && "lt" in condicion) return valor >= condicion.gte && valor < condicion.lt;
    return coincide(valor, condicion);
  });
}

function proyectar(fila, select) {
  if (!select) return fila;
  return Object.fromEntries(Object.entries(select).filter(([,usar]) => usar).map(([k,usar]) =>
    [k, usar === true || !fila[k] ? fila[k] : proyectar(fila[k], usar.select)]));
}

function tabla(filas) {
  const buscar = where => filas.filter(fila => coincide(fila, where));
  return {
    findMany: async ({where, select}) => buscar(where).map(fila => proyectar(fila, select)),
    count: async ({where}) => buscar(where).length,
    aggregate: async ({where, _sum = {}}) => {
      const datos = buscar(where);
      return {
        _count: {id:datos.length},
        _sum: Object.fromEntries(Object.keys(_sum).map(k => [k, datos.reduce((s,r) => s + Number(r[k]), 0)])),
      };
    },
  };
}

async function arqueosLocales(pg) {
  assert.ok(pg instanceof PGlite, "El arqueo de prueba solo utiliza PGlite");
  await pg.exec(`CREATE TEMP TABLE IF NOT EXISTS arqueos_ensayo (
    id serial PRIMARY KEY, sede int NOT NULL, fecha timestamptz NOT NULL,
    datos jsonb NOT NULL, creado timestamptz DEFAULT now(), actualizado timestamptz DEFAULT now(),
    UNIQUE(sede, fecha)
  )`);
  const leer = async (sentencia, valores) => (await pg.query(sentencia, valores)).rows.map(fila => ({
    ...fila.datos, id:fila.id, sedeId:fila.sede, fechaCorte:new Date(fila.fecha),
    createdAt:new Date(fila.creado), updatedAt:new Date(fila.actualizado),
  }));
  return {
    async findUnique({where:{sedeId_fechaCorte:{sedeId,fechaCorte}}}) {
      const [fila] = await leer("SELECT * FROM arqueos_ensayo WHERE sede=$1 AND fecha=$2", [sedeId,fechaCorte]);
      return fila ?? null;
    },
    findMany: ({where, take}) => leer("SELECT * FROM arqueos_ensayo WHERE sede=$1 ORDER BY fecha DESC LIMIT $2", [where.sedeId,take]),
    async upsert({where,create,update}) {
      assert.deepEqual(where.sedeId_fechaCorte, {sedeId:create.sedeId,fechaCorte:create.fechaCorte});
      const [fila] = await leer(`INSERT INTO arqueos_ensayo(sede,fecha,datos) VALUES ($1,$2,$3::jsonb)
        ON CONFLICT(sede,fecha) DO UPDATE SET datos=arqueos_ensayo.datos || $4::jsonb, actualizado=now()
        RETURNING *`, [create.sedeId,create.fechaCorte,JSON.stringify(create),JSON.stringify(update)]);
      return fila;
    },
  };
}

// El conteo parte de la cifra esperada definida en el caso, no del saldo
// que muestra el sistema. Se cuenta el voucher neto separado del efectivo.
function contar(denominaciones, importe, voucher) {
  let faltan = importe - voucher;
  const cantidades = {voucher};
  for (const {key,valor} of denominaciones) {
    cantidades[key] = Math.floor(faltan / valor);
    faltan -= cantidades[key] * valor;
  }
  assert.equal(faltan,0,"El efectivo de la simulación debe poder contarse en pesos colombianos");
  assert.ok(importe >= voucher);
  return cantidades;
}

async function leerInforme(cierre, periodo, sede, venta, registro, esperado) {
  const parametros = new URLSearchParams({ ...periodo, sedeId:String(sede.id), vista:"tabla", formato:"xlsx" });
  const res = await cierre.GET(new Request("https://caja.invalid/api/caja/cierre-dia?" + parametros));
  assert.equal(res.status,200);
  assert.match(res.headers.get("content-type"), /spreadsheetml/);
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const hoja = libro.getWorksheet("Cierre del dia");
  assert.ok(hoja && libro.getWorksheet("Movimientos de caja"));
  assert.equal(hoja.getCell("C3").value, (periodo.fecha ?? periodo.mes) + " | " + sede.nombre);
  const filas = hoja.getSheetValues();
  const encabezados = filas.find(f => f?.[1] === "# VENTA");
  const detalle = filas.filter(f => f?.[1] === venta.idVenta);
  const total = filas.find(f => f?.[1] === "TOTALES");
  assert.equal(detalle.length,1);
  const celda = (fila, etiqueta) => fila[encabezados.indexOf(etiqueta)];
  const indicador = etiqueta => {
    const fila = filas.find(f => f?.includes(etiqueta) && typeof f[f.indexOf(etiqueta)+1] === "number");
    assert.ok(fila, "Falta el indicador " + etiqueta);
    return fila[fila.indexOf(etiqueta)+1];
  };
  assert.equal(celda(detalle[0],"IMEI"),venta.serial);
  assert.equal(celda(detalle[0],"CEDULA"),registro.documentoNumero);
  for (const fila of [detalle[0], total]) {
    assert.equal(celda(fila,"UTILIDAD"),esperado.utilidad);
    assert.equal(celda(fila,"COMISION"),Number(venta.comision));
    assert.equal(celda(fila,"SALIDA"),Number(venta.salida));
    assert.equal(celda(fila,"CAJA"),Number(venta.cajaOficina));
    const montos = fila.slice(encabezados.indexOf("DETALLES DE INGRESO")+1,encabezados.indexOf("UTILIDAD"));
    assert.equal(montos.reduce((a,b)=>a+b,0),esperado.financieras);
  }
  const comprobado = {
    ventas: indicador("VENTAS"), caja: indicador("CAJA ACUMULADA"), utilidad: celda(total,"UTILIDAD"),
    financieras: indicador("FINANCIERAS"), cobrosDirectos: indicador("COBROS DIRECTOS NETOS"),
    transferencia: indicador("TRANSFERENCIA"), voucher: indicador("VOUCHER"),
  };
  assert.deepEqual(comprobado,esperado);
  return comprobado;
}

export async function comprobarCierreIva({pg, venta, registro, fecha, sede, movimientos = [], cajaEsperada, utilidadEsperada}) {
  assert.equal(venta.sedeId,sede.id);
  assert.equal(registro.ventaIdRelacionada,venta.id);
  const local = {soloInventarioPorCobrar:false,...sede};
  const prisma = {
    sede: { findUnique: async ({where}) => where.id === sede.id ? local : null },
    venta: tabla([{...venta,fecha:new Date(venta.fecha),sede:local}]),
    registroVendedorVenta: tabla([{...registro,sedeId:registro.sedeId ?? sede.id}]),
    cajaMovimiento: tabla(movimientos.map(m=>({...m,createdAt:new Date(m.createdAt),sede:local}))),
    gastoCartera: tabla([]),
    arqueoDiario: await arqueosLocales(pg),
  };
  const {load} = modules(prisma,{ session:{...admin,sedeId:sede.id,sedeNombre:sede.nombre}, mocks:{
    "next/server":{NextResponse:Response}, exceljs:ExcelJS, pdfkit:null,
    "@/lib/ventas-personal":{obtenerCatalogoPersonalVenta:async ()=>({financieras:[]})},
  }});
  const API = load("app/api/arqueo/route.ts");
  const cierre = load("app/api/caja/cierre-dia/route.ts");
  const url = "https://caja.invalid/api/arqueo?" + new URLSearchParams({fecha,sedeId:String(sede.id)});
  const antes = await (await API.GET(new Request(url))).json();
  assert.equal(antes.registro,null);
  assert.equal(antes.cajaSistema,cajaEsperada);
  const monto = tipo => (venta.ingreso1 === tipo ? Number(venta.primerValor) : 0)
    + (venta.ingreso2 === tipo ? Number(venta.segundoValor) : 0);
  const voucher = monto("VOUCHER");
  const conteo = contar(antes.denominaciones, cajaEsperada, voucher);
  const respuesta = await API.POST(new Request(url,{
    method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({fecha,sedeId:sede.id,...conteo,observacion:"Cierre IVA local"}),
  }));
  assert.equal(respuesta.status,200);
  const guardado = (await respuesta.json()).registro;
  const despues = await (await API.GET(new Request(url))).json();
  assert.deepEqual(despues.registro,guardado);
  assert.deepEqual(despues.historial,[guardado]);
  assert.equal(guardado.fechaCorte,fecha + "T05:00:00.000Z");
  const {cajaSistema,totalContado,diferencia,estado} = guardado;
  const arqueo = {cajaSistema,totalContado,diferencia,estado};
  assert.deepEqual(arqueo,{cajaSistema:cajaEsperada,totalContado:cajaEsperada,diferencia:0,estado:"CUADRADO"});
  const esperado = {
    ventas:1, caja:cajaEsperada, utilidad:utilidadEsperada,
    financieras:Array.isArray(venta.financierasDetalle)
      ? venta.financierasDetalle.reduce((s,f)=>s+Number(f.valorBruto),0) : 0,
    cobrosDirectos:Number(venta.ingreso), transferencia:monto("TRANSFERENCIA"), voucher,
  };
  const diario = await leerInforme(cierre,{fecha},sede,venta,registro,esperado);
  const mensual = await leerInforme(cierre,{mes:fecha.slice(0,7)},sede,venta,registro,esperado);
  return {arqueo,diario,mensual};
}
