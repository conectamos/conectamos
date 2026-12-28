import type { Prisma } from "@/app/generated/prisma/client";
import { obtenerTrasladosIphone } from "@/lib/bodega-iphone-data";
import type { IphoneTraslado } from "@/lib/bodega-iphone-domain";
import { esAcreedorPagoIphoneAngie, esEstadoDeuda } from "@/lib/prestamos";

export class CobroSedeIphoneModificadoError extends Error {
  constructor() {
    super("El cobro iPhone cambió de estado. Actualiza la página e inténtalo de nuevo.");
  }
}

type DatosCobro = { id: number; deboA: string | null; estadoFinanciero: string | null };
export type TrasladoIphoneParaCobro = IphoneTraslado & { inventarioSedeId: number };
type SolicitudCobro = { prestamoId: number; inventario: DatosCobro | undefined | null };

export async function obtenerTrasladosIphoneParaCobro(
  db: Prisma.TransactionClient,
  solicitudes: SolicitudCobro[],
) {
  const inventarios = new Map<number, DatosCobro>();
  for (const { prestamoId, inventario } of solicitudes) {
    if (inventario && esAcreedorPagoIphoneAngie(inventario.deboA) && esEstadoDeuda(inventario.estadoFinanciero)) {
      inventarios.set(prestamoId, inventario);
    }
  }
  if (!inventarios.size) return new Map<number, TrasladoIphoneParaCobro>();

  const traslados = await obtenerTrasladosIphone(db, [...inventarios.keys()]);
  return new Map(traslados.map((traslado) => {
    const inventarioId = inventarios.get(traslado.prestamoId)?.id;
    if (!inventarioId || traslado.estado !== "RECIBIDO" || traslado.inventarioSedeId !== inventarioId) {
      throw new CobroSedeIphoneModificadoError();
    }
    return [traslado.prestamoId, { ...traslado, inventarioSedeId: inventarioId }] as const;
  }));
}

export async function obtenerTrasladoIphoneParaCobro(
  db: Prisma.TransactionClient,
  prestamoId: number,
  inventario: DatosCobro | undefined | null,
): Promise<TrasladoIphoneParaCobro | null> {
  const traslados = await obtenerTrasladosIphoneParaCobro(db, [{ prestamoId, inventario }]);
  return traslados.get(prestamoId) ?? null;
}

export async function bloquearInventariosParaCobroIphone(
  tx: Prisma.TransactionClient,
  inventarioIds: number[],
) {
  if (inventarioIds.length === 0) return;

  const ids = [...new Set(inventarioIds)];
  const equipos = await tx.$queryRaw<DatosCobro[]>`
    SELECT "id", "deboA", "estadoFinanciero"
    FROM "InventarioSede"
    WHERE "id" = ANY(${ids}::integer[])
    ORDER BY "id"
    FOR UPDATE
  `;
  if (
    equipos.length !== ids.length ||
    equipos.some((equipo) => !esAcreedorPagoIphoneAngie(equipo.deboA) || !esEstadoDeuda(equipo.estadoFinanciero))
  ) {
    throw new CobroSedeIphoneModificadoError();
  }
}
