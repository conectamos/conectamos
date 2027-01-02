import type { Prisma } from "@/app/generated/prisma/client";

type BalanceItem = { state: string; financial: string; cost: number };
type Event = {
  kind: string;
  financial: string | null;
  cost: number | null;
  note: string | null;
  before: boolean;
};
type History = {
  id: number | null;
  sedeId: number;
  state: string | null;
  financial: string | null;
  cost: number | null;
  sold: boolean;
  events: Event[];
};

const payments = new Set(["PAGO_DEUDA_INVENTARIO", "PAGO_PRESTAMO_APROBADO", "PAGO_PRESTAMO_APROBADO_LOTE"]);
const normalize = (s?: string | null) => (s || "").trim().toUpperCase().replaceAll("Í", "I");

// A payment advances fechaMovimiento, but it is not a physical return. Prefer
// the state immediately before the first actual transition after the boundary.
function physical(event: Event, previous: boolean): string | undefined {
  switch (event.kind) {
    case "CAMBIO_ESTADO_INVENTARIO": {
      const match = normalize(event.note).match(/(BODEGA|PENDIENTE|GARANTIA)\s*->\s*(BODEGA|PENDIENTE|GARANTIA)\.?$/);
      return match?.[previous ? 1 : 2];
    }
    case "PRESTAMO_ENTRE_SEDES":
      return previous ? "BODEGA" : "PRESTAMO_POR_ACEPTAR";
    case "CAMBIO_EQUIPO_NUEVO":
    case "VENTA":
      return previous ? "BODEGA" : "VENDIDO";
    case "CAMBIO_EQUIPO_ANTERIOR":
      return previous ? "VENDIDO" : normalize(event.note).match(/RETORNA A (BODEGA|PENDIENTE|GARANTIA)\.?$/)?.[1];
    case "VENTA_ELIMINADA":
      return previous ? "VENDIDO" : "BODEGA";
    case "PRESTAMO_RECIBIDO":
    case "INGRESO_SEDE":
    case "SALIDA_PRINCIPAL_A_SEDE":
      return previous ? "TRASLADO" : "BODEGA";
    case "PRESTAMO_DEVUELTO_INGRESO":
    case "PRESTAMO_RECHAZADO":
    case "PRESTAMO_CANCELADO":
      return previous ? "PRESTAMO" : "BODEGA";
    case "PRESTAMO_DEVOLUCION_SOLICITADA":
      return previous ? "BODEGA" : "DEVOLUCION_PENDIENTE";
    case "PRESTAMO_DEVOLUCION_RECHAZADA":
      return previous ? "DEVOLUCION_PENDIENTE" : "BODEGA";
    case "PRESTAMO_DEVUELTO_SALIDA":
    case "PRESTAMO_DEVUELTO":
    case "ELIMINADO":
    case "CORRECCION_RETORNO_PRINCIPAL":
      return previous ? undefined : "RETIRADO";
  }
}

function reconstruct(row: History): BalanceItem | undefined {
  const prior = row.events.filter(e => e.before).reverse();
  const after = row.events.filter(e => !e.before);
  const first = after.find(e => physical(e, true) !== undefined);
  const last = prior.find(e => physical(e, false) !== undefined);
  const oldState = last && physical(last, false);
  if (row.id === null && (!prior.length || oldState === "RETIRADO")) return;
  const state = (first && physical(first, true)) || (row.sold ? "VENDIDO" : oldState) || normalize(row.state);
  const previousFinancial = prior.find(e => e.financial)?.financial;
  // A receipt at this branch starts a different cycle. Its payments cannot
  // establish debt for this branch before the receipt.
  const firstFinancial = after.find(e => payments.has(e.kind) || e.kind === "PRESTAMO_ENTRE_SEDES"
    || physical(e, true) === "TRASLADO");
  const financial = normalize(
    firstFinancial && physical(firstFinancial, true) === "TRASLADO" ? "PAGO" :
      firstFinancial && payments.has(firstFinancial.kind) ? "DEUDA" :
      firstFinancial?.financial || previousFinancial || row.financial
  );
  const cost = prior.find(e => e.cost != null && !e.kind.startsWith("PRESTAMO_SOLICITA_PAGO"))?.cost
    ?? row.cost ?? first?.cost;
  if (!state || state === "RETIRADO" || !financial || cost == null || !Number.isFinite(cost)) return;
  return { state, financial, cost };
}

// A recorded transition out of GARANTIA, for example, also documents the
// state at the boundary even when an older import has no transition text.
function unknownTransition(events: Event[]) {
  const manual = "CAMBIO_ESTADO_INVENTARIO";
  const next = events.find(e => !e.before && (e.kind === manual || physical(e, true)));
  if (next) return next.kind === manual && !physical(next, true);
  const prior = events.findLast(e => e.before && (e.kind === manual || physical(e, false)));
  return prior?.kind === manual && !physical(prior, false);
}

/** Read the affected equipment only, in the same transaction as the report.
 * Prisma timestamps here are timestamp without time zone, stored as UTC.
 * A correction in Bodega Principal refers to the last site before the
 * correction, not to the site that recorded the return.
 */
export async function inventoryAtClose(tx: Prisma.TransactionClient, end: Date) {
  const changes = new Map<number, BalanceItem>();
  const removed: (BalanceItem & { sedeId: number })[] = [];
  const uncertain = new Set<number>();
  // The normal midnight run should not have to sort historical movements.
  const [activity] = await tx.$queryRaw<{ affected: boolean }[]>`
    WITH boundary AS (SELECT ${end.toISOString()}::timestamptz AT TIME ZONE 'UTC' AS cut)
    SELECT EXISTS(SELECT 1 FROM "InventarioSede" i, boundary
      WHERE i."createdAt" < cut AND (i."fechaMovimiento" >= cut OR i."updatedAt" >= cut))
      OR EXISTS(SELECT 1 FROM "MovimientoInventario" m, boundary WHERE m."createdAt" >= cut) AS affected
  `;
  if (!activity.affected) return { changes, removed, uncertainSedes: [] as number[] };
  const rows = await tx.$queryRaw<History[]>`
    WITH boundary AS (SELECT ${end.toISOString()}::timestamptz AT TIME ZONE 'UTC' AS cut),
    changed AS (
      SELECT i.id, i.imei, i."sedeId", i."estadoActual", i."estadoFinanciero", i.costo, i."createdAt"
      FROM "InventarioSede" i, boundary
      WHERE i."createdAt" < cut AND (i."fechaMovimiento" >= cut OR i."updatedAt" >= cut)
    ),
    first_after AS (
      SELECT DISTINCT ON (m.imei) m.imei, m."sedeId", m."tipoMovimiento"
      FROM "MovimientoInventario" m, boundary WHERE m."createdAt" >= cut
        AND m."tipoMovimiento" <> 'EDICION_PRINCIPAL'
      ORDER BY m.imei, m."createdAt", m.id
    ),
    last_before AS (
      SELECT DISTINCT ON (m.imei) m.imei, m."sedeId", m."tipoMovimiento"
      FROM "MovimientoInventario" m JOIN first_after a ON a.imei=m.imei, boundary
      WHERE m."createdAt" < cut AND m."tipoMovimiento" <> 'EDICION_PRINCIPAL'
      ORDER BY m.imei, m."createdAt" DESC, m.id DESC
    ),
    missing AS (
      SELECT b.imei, b."sedeId",
        a."tipoMovimiento" IN ('CORRECCION_RETORNO_PRINCIPAL','ELIMINACION_PRINCIPAL_CORRECCION_ENVIO') AS returned
      FROM last_before b JOIN first_after a USING (imei)
      WHERE b."sedeId" IS NOT NULL AND b."tipoMovimiento" NOT IN
        ('ELIMINADO','PRESTAMO_DEVUELTO_SALIDA','PRESTAMO_DEVUELTO','CORRECCION_RETORNO_PRINCIPAL','CORRECCION_RETORNO_PAGADO_PRINCIPAL')
        AND (a."tipoMovimiento" IN ('CORRECCION_RETORNO_PRINCIPAL','ELIMINACION_PRINCIPAL_CORRECCION_ENVIO')
          OR (a."sedeId"=b."sedeId" AND a."tipoMovimiento" IN
            ('CAMBIO_ESTADO_INVENTARIO','ELIMINADO','PRESTAMO_DEVUELTO_SALIDA',
             'PAGO_PRESTAMO_APROBADO','PAGO_PRESTAMO_APROBADO_LOTE','PAGO_DEUDA_INVENTARIO',
             'PRESTAMO_SOLICITA_PAGO','PRESTAMO_SOLICITA_PAGO_LOTE')))
        AND NOT EXISTS (SELECT 1 FROM "InventarioSede" i, boundary
          WHERE i.imei=b.imei AND i."sedeId"=b."sedeId" AND i."createdAt" < cut)
    ),
    targets AS (
      SELECT *, false AS returned FROM changed
      UNION ALL
      SELECT NULL, imei, "sedeId", NULL, NULL, NULL, NULL, returned FROM missing
    ),
    evidence AS (
      SELECT t.id,t.imei,t."sedeId",
        jsonb_agg(jsonb_build_object(
          'kind',m."tipoMovimiento",
          'financial',CASE WHEN m."tipoMovimiento" <> 'EDICION_PRINCIPAL' THEN m."estadoFinanciero" END,
          'cost',m.costo,
          'before',m."createdAt"<cut,
          'note',CASE WHEN m."tipoMovimiento" IN ('CAMBIO_ESTADO_INVENTARIO','CAMBIO_EQUIPO_ANTERIOR')
                      THEN right(m.observacion,64) END
        ) ORDER BY m."createdAt",m.id) AS events
      FROM targets t CROSS JOIN boundary JOIN "MovimientoInventario" m ON m.imei=t.imei
        AND (m."sedeId"=t."sedeId" OR
          (m."sedeId" IS NULL AND m."tipoMovimiento"='EDICION_PRINCIPAL' AND m."createdAt"<cut))
        AND (t.id IS NULL OR m."createdAt">=t."createdAt")
        -- Any subsequent shipment after a return starts a separate cycle.
        AND (NOT t.returned OR m."createdAt"<cut)
      GROUP BY t.id,t.imei,t."sedeId"
    ),
    sold AS (
      SELECT DISTINCT v."inventarioSedeId" AS id
      FROM "Venta" v JOIN changed c ON v."inventarioSedeId"=c.id, boundary
      WHERE v.fecha<cut AND v."createdAt"<cut
    )
    SELECT t.id,t."sedeId",t."estadoActual" AS state,t."estadoFinanciero" AS financial,t.costo AS cost,
      s.id IS NOT NULL AS sold,coalesce(e.events,'[]'::jsonb) AS events
    FROM targets t LEFT JOIN sold s ON s.id=t.id
    LEFT JOIN evidence e ON e.id IS NOT DISTINCT FROM t.id AND e.imei=t.imei AND e."sedeId"=t."sedeId"
  `;
  for (const row of rows) {
    const value = reconstruct(row);
    if (unknownTransition(row.events)) uncertain.add(row.sedeId);
    if (!value) uncertain.add(row.sedeId);
    else if (row.id == null) removed.push({ sedeId: row.sedeId, ...value });
    else changes.set(row.id, value);
  }
  return { changes, removed, uncertainSedes: [...uncertain].sort((a, b) => a - b) };
}
