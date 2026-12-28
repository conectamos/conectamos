import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { CONCEPTO_CAJA_IPHONE_ANGIE } from "@/lib/cash-sede-policy";

type IngresoCajaIphone = {
  id: number;
  fecha: Date;
  valor: number;
  descripcion: string | null;
  ingresos: number;
  cantidad: bigint;
};

export async function obtenerCajaIphone(db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma) {
  const filas = await db.$queryRaw<IngresoCajaIphone[]>`
    SELECT "id", "createdAt" AS "fecha", "valor", "descripcion",
      SUM("valor") OVER () AS "ingresos", COUNT(*) OVER () AS "cantidad"
    FROM "CajaMovimiento"
    WHERE "tipo" = 'INGRESO' AND "concepto" = ${CONCEPTO_CAJA_IPHONE_ANGIE}
    ORDER BY "createdAt" DESC, "id" DESC
    LIMIT 30
  `;
  return {
    ingresos: Number(filas[0]?.ingresos ?? 0),
    cantidad: Number(filas[0]?.cantidad ?? 0),
    movimientos: filas.map(({ id, fecha, valor, descripcion }) => ({
      id,
      fecha: fecha.toISOString(),
      valor,
      descripcion,
    })),
  };
}
