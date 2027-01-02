import type { Prisma } from "@/app/generated/prisma/client";

// Only used for the April–October backfill. An updated timestamp is a
// reason to investigate, not proof that a monetary field changed.
export async function commercialChanges(tx: Prisma.TransactionClient, start: Date, end: Date) {
  return tx.$queryRaw<{ sede: number; edited: number; late: number }[]>`
    WITH limits AS (
      SELECT ${start.toISOString()}::timestamptz AT TIME ZONE 'UTC' AS first_day,
             ${end.toISOString()}::timestamptz AT TIME ZONE 'UTC' AS cut
    )
    SELECT v."sedeId" AS sede,
      count(*) FILTER (WHERE v."createdAt"<cut AND v."updatedAt">=cut)::int AS edited,
      count(*) FILTER (WHERE v."createdAt">=cut)::int AS late
    FROM "Venta" v CROSS JOIN limits
    WHERE v.fecha>=first_day AND v.fecha<cut AND (v."createdAt">=cut OR v."updatedAt">=cut)
    GROUP BY v."sedeId" ORDER BY 1
  `;
}

// getFinancialDashboardSummary already accounts for payments after the
// cutoff. Recover only the missing receivables from later returns and
// undo documented cost edits. Never apply this to a saved balance.
export async function loanHistory(tx: Prisma.TransactionClient, end: Date) {
  return tx.$queryRaw<{
    origin: number; restored: number; repriced: number; delta: number; uncertain: number;
  }[]>`
    WITH boundary AS (SELECT ${end.toISOString()}::timestamptz AT TIME ZONE 'UTC' AS cut),
    candidates AS (
      SELECT p.*, cut FROM "PrestamoSede" p, boundary
      WHERE p."createdAt"<cut AND p."updatedAt">=cut
        AND (p."fechaAprobacionPago" IS NULL OR p."fechaAprobacionPago">=cut)
        AND p.estado IN ('APROBADO','PAGO_PENDIENTE_APROBACION','PAGADO','CANCELADO','DEVUELTO')
    ),
    movements AS (
      SELECT p.id, p."sedeOrigenId" AS origin, p.estado IN ('CANCELADO','DEVUELTO') AS removed,
        p.costo, p.cut, min(m."createdAt") FILTER (WHERE m."tipoMovimiento"='PRESTAMO_RECIBIDO'
          AND m."sedeId"=p."sedeDestinoId") AS received,
        bool_or(m."tipoMovimiento"='SALIDA_PRINCIPAL_A_SEDE' AND m."createdAt"<cut
          AND m."estadoFinanciero"='DEUDA') AS shipped,
        bool_or(m."createdAt">=cut AND
          ((p.estado='CANCELADO' AND m."tipoMovimiento"='CORRECCION_RETORNO_PRINCIPAL')
            OR (p.estado='DEVUELTO' AND m."tipoMovimiento"='PRESTAMO_DEVUELTO_SALIDA'))) AS returned,
        bool_or(m."createdAt">=cut AND m."tipoMovimiento"='EDICION_PRINCIPAL') AS edited,
        (array_agg(m.costo ORDER BY m."createdAt" DESC,m.id DESC) FILTER (
          WHERE m."createdAt"<cut AND m.costo IS NOT NULL
            AND m."tipoMovimiento" IN ('SALIDA_PRINCIPAL_A_SEDE','EDICION_PRINCIPAL')))[1] AS prior_cost
      FROM candidates p LEFT JOIN "MovimientoInventario" m ON p.imei=m.imei
        AND m."createdAt">=p."createdAt" AND m."createdAt"<=p."updatedAt"+interval '1 second'
        AND m."tipoMovimiento" IN ('PRESTAMO_RECIBIDO','SALIDA_PRINCIPAL_A_SEDE','EDICION_PRINCIPAL',
           'CORRECCION_RETORNO_PRINCIPAL','PRESTAMO_DEVUELTO_SALIDA')
      GROUP BY p.id,p."sedeOrigenId",p.estado,p.costo,p.cut
    ),
    corrections AS (
      SELECT origin,removed,
        CASE
          WHEN removed AND returned AND (shipped OR received<cut)
            THEN CASE WHEN shipped AND edited THEN prior_cost ELSE costo END
          WHEN removed AND received>=cut AND NOT coalesce(shipped,false) THEN 0
          WHEN removed THEN NULL
          WHEN shipped AND edited THEN prior_cost-costo
          WHEN received>=cut AND NOT coalesce(shipped,false) THEN -costo
          ELSE 0
        END AS adjustment
      FROM movements
    )
    SELECT origin,
      count(*) FILTER (WHERE removed AND adjustment<>0)::int AS restored,
      count(*) FILTER (WHERE NOT removed AND adjustment<>0)::int AS repriced,
      coalesce(sum(adjustment),0)::float8 AS delta,
      count(*) FILTER (WHERE adjustment IS NULL)::int AS uncertain
    FROM corrections WHERE adjustment<>0 OR adjustment IS NULL GROUP BY origin ORDER BY origin
  `;
}
