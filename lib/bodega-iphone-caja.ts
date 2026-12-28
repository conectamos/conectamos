import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { CONCEPTO_CAJA_IPHONE_ANGIE, CONCEPTO_EGRESO_CAJA_IPHONE } from "@/lib/cash-sede-policy";

type MovimientoCajaIphone = {
  id: number;
  fecha: Date;
  tipo: "INGRESO" | "EGRESO";
  valor: number;
  descripcion: string | null;
  ingresos: number | null;
  egresos: number | null;
  saldo: number;
  cantidad: bigint;
};

export async function obtenerCajaIphone(db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma) {
  const filas = await db.$queryRaw<MovimientoCajaIphone[]>`
    SELECT "id", "createdAt" AS "fecha", "tipo", "valor", "descripcion",
      (SUM("valor"::numeric) FILTER (WHERE "tipo" = 'INGRESO') OVER ())::float8 AS "ingresos",
      (SUM("valor"::numeric) FILTER (WHERE "tipo" = 'EGRESO') OVER ())::float8 AS "egresos",
      (SUM(CASE WHEN "tipo" = 'INGRESO' THEN "valor"::numeric ELSE -"valor"::numeric END) OVER ())::float8 AS "saldo",
      COUNT(*) OVER () AS "cantidad"
    FROM "CajaMovimiento"
    WHERE ("tipo" = 'INGRESO' AND "concepto" = ${CONCEPTO_CAJA_IPHONE_ANGIE})
       OR ("tipo" = 'EGRESO' AND "concepto" = ${CONCEPTO_EGRESO_CAJA_IPHONE})
    ORDER BY "createdAt" DESC, "id" DESC
    LIMIT 30
  `;
  return {
    ingresos: Number(filas[0]?.ingresos ?? 0),
    egresos: Number(filas[0]?.egresos ?? 0),
    saldo: Number(filas[0]?.saldo ?? 0),
    cantidad: Number(filas[0]?.cantidad ?? 0),
    movimientos: filas.map(({ id, fecha, tipo, valor, descripcion }) => ({
      id,
      fecha: fecha.toISOString(),
      tipo,
      valor,
      descripcion,
    })),
  };
}
