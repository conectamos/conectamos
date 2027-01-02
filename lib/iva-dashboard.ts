import { esAdministradorCentral } from "@/lib/access-control";
import prisma from "@/lib/prisma";
import { ORDEN_CATALOGO_SEDES } from "@/lib/sedes";
import { getBogotaMonthRangeFromInput, getCurrentBogotaMonthRange } from "@/lib/ventas-utils";

type Filtros = { period?: string; sedeId?: string };
export type BolsaIva = {
  facturas: number; notas: number; ivaFacturas: string; ivaNotas: string;
  mes: string; acumulado: string; primerDocumento: string | null;
  ventasMes: string; ventasAcumulado: string; standsMes: string; standsAcumulado: string;
};

// Solo documentos aceptados. Una nota resta en su fecha, sin alterar el mes
// original de la factura. Ni los cobros ni la fecha de la venta intervienen.
export async function consultarBolsaIva(
  user: Parameters<typeof esAdministradorCentral>[0],
  periodo: ReturnType<typeof getCurrentBogotaMonthRange>,
  sedeId: number | null,
) {
  if (!esAdministradorCentral(user)) throw new Error("Acceso restringido");
  const [bolsa] = await prisma.$queryRaw<BolsaIva[]>`
    WITH documentos AS (
      SELECT fecha, tipo, iva, "loteId" IS NOT NULL AS stand,
        fecha >= ${periodo.key + "-01"}::date AS mes,
        CASE WHEN tipo = 'NC' THEN -iva ELSE iva END AS neto
      FROM "IvaFacturado"
      WHERE fecha < ${periodo.end.toISOString().slice(0, 10)}::date
        AND (${sedeId}::integer IS NULL OR "sedeId" = ${sedeId}::integer)
    )
    SELECT (count(*) FILTER (WHERE mes AND tipo = 'FV'))::int AS facturas,
           (count(*) FILTER (WHERE mes AND tipo = 'NC'))::int AS notas,
           coalesce(sum(iva) FILTER (WHERE mes AND tipo = 'FV'),0)::text AS "ivaFacturas",
           coalesce(sum(iva) FILTER (WHERE mes AND tipo = 'NC'),0)::text AS "ivaNotas",
           coalesce(sum(neto) FILTER (WHERE mes),0)::text AS mes,
           coalesce(sum(neto),0)::text AS acumulado,
           to_char(min(fecha), 'DD/MM/YYYY') AS "primerDocumento",
           coalesce(sum(neto) FILTER (WHERE mes AND NOT stand),0)::text AS "ventasMes",
           coalesce(sum(neto) FILTER (WHERE NOT stand),0)::text AS "ventasAcumulado",
           coalesce(sum(neto) FILTER (WHERE mes AND stand),0)::text AS "standsMes",
           coalesce(sum(neto) FILTER (WHERE stand),0)::text AS "standsAcumulado"
    FROM documentos
  `;
  if (!bolsa) throw new Error("No se pudo leer la bolsa de IVA");
  return bolsa;
}

export type ResumenFiscal = {
  ventas: number; reversiones: number; sinDesglose: number; lotesStand: number;
  total: string; neto: string; generado: string; utilidad: string; margen: string | null;
  compras: number; descontable: string; saldo: string;
  generadoFiscal: string; netoFiscal: string; saldoFiscal: string;
  saldoAcumulado: string; abonosAcumulados: string; abonosMes: string; fechaCorte: string;
  conIva: number; sinIva: number; sinInformacion: number; ubicacionMultiple: number;
};

// Única lectura para que ventas, devoluciones y compras compartan el mismo corte.
// La sede de compra permanece fija. La existencia se atribuye a su ubicación actual.
export async function consultarPanelIva(
  user: Parameters<typeof esAdministradorCentral>[0],
  filtros: Filtros = {},
) {
  if (!esAdministradorCentral(user)) throw new Error("Acceso restringido");
  const periodo = filtros.period === undefined
    ? getCurrentBogotaMonthRange()
    : getBogotaMonthRangeFromInput(filtros.period);
  if (!periodo || periodo.key < "1900-01" || periodo.key > "9998-12") {
    return { error: "Elige un mes válido." } as const;
  }
  const sedes = await prisma.sede.findMany({
    select: { id: true, nombre: true },
    orderBy: ORDEN_CATALOGO_SEDES,
  });
  const sede = sedes.find(item => String(item.id) === filtros.sedeId);
  const central = filtros.sedeId === "central";
  if (filtros.sedeId && !central && !sede) {
    return { error: "No se pudo identificar la sede seleccionada." } as const;
  }
  const cobertura = central ? "Compras y stock centrales" : sede?.nombre ?? "Todas las sedes y bodegas";
  // 0 identifica compras/stock sin sede, no una sede de ventas.
  const sedeId = central ? 0 : sede?.id ?? null;
  const [resumen] = await prisma.$queryRaw<ResumenFiscal[]>`
    WITH p AS (
      SELECT ${periodo.key + "-01"}::date AS desde, ${periodo.end.toISOString().slice(0, 10)}::date AS hasta,
             ${sedeId}::integer AS sede,
             least(${periodo.end.toISOString().slice(0, 10)}::date - 1,
               (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date) AS corte
    ), operaciones AS (
      SELECT f.total, f.neto, f.iva, f.utilidad, false AS reversion
      FROM "VentaFiscal" f CROSS JOIN p
      WHERE f.fecha >= p.desde AND f.fecha <= p.corte AND (p.sede IS NULL OR f."sedeId" = p.sede)
      UNION ALL
      SELECT -f.total, -f.neto, -f.iva, -f.utilidad, true
      FROM "ReversionFiscal" r JOIN "VentaFiscal" f ON f."ventaId" = r."ventaId" CROSS JOIN p
      WHERE r.fecha >= p.desde AND r.fecha <= p.corte AND (p.sede IS NULL OR f."sedeId" = p.sede)
    ), ventas AS (
      SELECT (count(*) FILTER (WHERE NOT reversion))::int AS ventas,
             (count(*) FILTER (WHERE reversion))::int AS reversiones,
             coalesce(sum(total),0) AS total, coalesce(sum(neto),0) AS neto,
             coalesce(sum(iva),0) AS generado, coalesce(sum(utilidad),0) AS utilidad
      FROM operaciones
    ), operativas AS (
      SELECT coalesce(sum(m.valor) FILTER (WHERE m.tipo IN ('VENTA','REVERSION')),0) AS generado,
             coalesce(-sum(m.valor) FILTER (WHERE m.tipo = 'ABONO'),0) AS abonos
      FROM "IvaMovimientosReservaOperativa" m CROSS JOIN p
      WHERE m.fecha >= p.desde AND m.fecha <= p.corte
        AND (p.sede IS NULL OR coalesce(m."sedeId",0) = p.sede)
    ), acumulado AS (
      SELECT coalesce(sum(m.valor),0) AS saldo,
             coalesce(-sum(m.valor) FILTER (WHERE m.tipo = 'ABONO'),0) AS abonos
      FROM "IvaMovimientosReservaOperativa" m CROSS JOIN p
      WHERE m.fecha <= p.corte AND (p.sede IS NULL OR coalesce(m."sedeId",0) = p.sede)
    ), anteriores AS (
      SELECT count(*)::int AS faltantes, coalesce(sum(v.utilidad),0) AS utilidad FROM "Venta" v CROSS JOIN p
      WHERE v.fecha >= ${periodo.start.toISOString()}::timestamptz AT TIME ZONE 'UTC'
        AND v.fecha < ${periodo.end.toISOString()}::timestamptz AT TIME ZONE 'UTC'
        AND v.fecha < ((p.corte + 1)::timestamp AT TIME ZONE 'America/Bogota') AT TIME ZONE 'UTC'
        AND (p.sede IS NULL OR v."sedeId" = p.sede)
        AND NOT EXISTS (SELECT 1 FROM "VentaFiscal" f WHERE f."ventaId" = v.id)
    ), compras AS (
      SELECT count(*)::int AS compras, coalesce(sum(c."ivaDescontable"),0) AS descontable
      FROM "IvaCompra" c CROSS JOIN p
      WHERE c."fechaAdquisicion" >= p.desde AND c."fechaAdquisicion" <= p.corte
        AND (p.sede IS NULL OR coalesce(c."sedeId",0) = p.sede)
    ), lotes AS (
      -- Las facturas de stands no se suman a la venta minorista. Se señala
      -- también el periodo de la nota si su confirmación ocurrió en otro mes.
      SELECT count(*)::int AS cantidad
      FROM "SiigoLoteFiscal" l JOIN "FacturaInventarioStand" f ON f.id = l."loteId"
      CROSS JOIN p
      WHERE (p.sede IS NULL OR f."sedeId" = p.sede) AND (
        coalesce((f."siigoInvoiceCreatedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date,
                 (l.detalle->>'fecha')::date, (l."creadoEn" AT TIME ZONE 'America/Bogota')::date)
          BETWEEN p.desde AND p.corte
        OR (f."siigoCreditNoteCreatedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date
          BETWEEN p.desde AND p.corte
      )
    ), ubicaciones AS (
      SELECT s."ivaCompraId", s."sedeId" AS sede, s.id,
             coalesce(nullif(btrim(s.imei),''), 'SEDE:' || s.id) AS imei,
             coalesce(s."fechaMovimiento", s."updatedAt") AS movimiento
      FROM "InventarioSede" s WHERE s."estadoActual" = 'BODEGA'
      UNION ALL
      SELECT b."ivaCompraId", 0, b.id, coalesce(nullif(btrim(b.imei),''), 'PRINCIPAL:' || b.id), b."updatedAt"
      FROM "InventarioPrincipal" b WHERE b.estado = 'BODEGA'
      UNION ALL
      SELECT i."ivaCompraId", 0, i.id, i.imei, i."createdAt" AT TIME ZONE 'UTC'
      FROM "BodegaIphoneEquipo" i WHERE NOT i.archivado
        AND NOT EXISTS (SELECT 1 FROM "BodegaIphoneTraslado" t
          WHERE t."equipoId" = i.id AND t.estado IN ('PENDIENTE', 'RECIBIDO'))
    ), existencias AS (
      -- Resolver el IMEI antes de filtrar la sede evita incluir la misma
      -- unidad en dos sedes si quedan ubicaciones históricas abiertas.
      SELECT DISTINCT ON (imei) "ivaCompraId", sede, count(*) OVER (PARTITION BY imei) AS ubicaciones
      FROM ubicaciones ORDER BY imei, movimiento DESC NULLS LAST, id DESC, sede DESC
    ), inventario AS (
      SELECT (count(*) FILTER (WHERE c."ivaProveedor" > 0))::int AS "conIva",
             (count(*) FILTER (WHERE c."ivaProveedor" = 0))::int AS "sinIva",
             (count(*) FILTER (WHERE c.id IS NULL))::int AS "sinInformacion",
             (count(*) FILTER (WHERE i.ubicaciones > 1))::int AS "ubicacionMultiple"
      FROM existencias i LEFT JOIN "IvaCompra" c ON c.id = i."ivaCompraId" CROSS JOIN p
      WHERE p.sede IS NULL OR i.sede = p.sede
    )
    SELECT v.ventas, v.reversiones, a.faltantes AS "sinDesglose", v.total::text,
           (v.total - o.generado)::text AS neto, o.generado::text, (v.utilidad + a.utilidad)::text AS utilidad,
           CASE WHEN a.faltantes = 0 AND v.total - o.generado > 0
             THEN round(100 * v.utilidad / (v.total - o.generado),2) END::text AS margen,
           v.generado::text AS "generadoFiscal", v.neto::text AS "netoFiscal",
           (v.generado - c.descontable)::text AS "saldoFiscal", c.compras, c.descontable::text,
           (o.generado - c.descontable)::text AS saldo, ac.saldo::text AS "saldoAcumulado",
           ac.abonos::text AS "abonosAcumulados", o.abonos::text AS "abonosMes",
           to_char(p.corte,'YYYY-MM-DD') AS "fechaCorte", l.cantidad AS "lotesStand", i.*
    FROM ventas v CROSS JOIN anteriores a CROSS JOIN compras c CROSS JOIN inventario i CROSS JOIN lotes l
      CROSS JOIN operativas o CROSS JOIN acumulado ac CROSS JOIN p
  `;
  if (!resumen) throw new Error("La consulta fiscal no devolvió datos");
  const bolsa = central ? null : await consultarBolsaIva(user, periodo, sedeId).catch((error: unknown) => {
    console.error("Error consultando la bolsa de IVA", error);
    return null;
  });
  return { resumen, bolsa, periodo, cobertura, sedes, seleccion: filtros.sedeId ?? "" };
}
