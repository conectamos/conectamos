import type { Prisma } from "@/app/generated/prisma/client";
import { esquemaIphoneDisponible } from "@/lib/bodega-iphone-data";

export async function obtenerCobroIphoneParaBalance(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  sedeId: number | null,
  fechaCorte: Date | null = null,
) {
  const inventariosInternos = new Set<number>();
  const prestamosInternos = new Set<number>();
  let porCobrar = 0;
  let porPagar = 0;
  if (!(await esquemaIphoneDisponible(db))) return { inventariosInternos, prestamosInternos, porCobrar, porPagar };

  const traslados = await db.$queryRaw<{
    inventarioSedeId: number;
    prestamoId: number;
    sedeOrigenId: number;
    sedeDestinoId: number;
    pendiente: boolean;
    costo: number;
  }[]>`
    SELECT t."inventarioSedeId", t."prestamoId", p."sedeOrigenId", p."sedeDestinoId", p."costo"::float8 AS costo,
      CASE WHEN ${fechaCorte}::timestamptz IS NULL THEN (
        t.estado = 'RECIBIDO' AND p.estado IN ('APROBADO', 'PAGO_PENDIENTE_APROBACION', 'DEVOLUCION_PENDIENTE')
        AND i."estadoFinanciero" = 'DEUDA' AND upper(trim(regexp_replace(i."deboA", '[[:space:]]+', ' ', 'g'))) IN ('IPHONE ANGIE', 'PROVEEDOR IPHONE ANGIE', 'ANGIE', 'PROVEEDOR ANGIE')
      ) ELSE (
        SELECT COUNT(*) FILTER (WHERE e.tipo = 'PRESTAMO_RECIBIDO') > 0
          AND COUNT(*) FILTER (WHERE e.tipo IN ('PAGO_SEDE', 'PRESTAMO_DEVUELTO')) = 0
        FROM "BodegaIphoneEvento" e
        WHERE e."equipoId" = t."equipoId" AND e.detalle->>'prestamoId' = t."prestamoId"::text
          AND e."createdAt" < ${fechaCorte}::timestamptz
      ) END AS pendiente
    FROM "BodegaIphoneTraslado" t
    JOIN "PrestamoSede" p ON p.id = t."prestamoId"
    JOIN "InventarioSede" i ON i.id = t."inventarioSedeId"
    WHERE ${sedeId}::integer IS NULL OR ${sedeId}::integer IN (p."sedeOrigenId", p."sedeDestinoId")
  `;

  for (const traslado of traslados) {
    prestamosInternos.add(traslado.prestamoId);
    inventariosInternos.add(traslado.inventarioSedeId);
    // Los informes de sede usan el monto original del préstamo y la misma
    // secuencia de recepción, devolución y pago para ambas contrapartidas.
    if (!traslado.pendiente) continue;
    if (sedeId === traslado.sedeOrigenId) porCobrar += traslado.costo;
    if (sedeId === traslado.sedeDestinoId) porPagar += traslado.costo;
  }
  return { inventariosInternos, prestamosInternos, porCobrar, porPagar };
}
