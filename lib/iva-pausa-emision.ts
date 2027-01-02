import type { Prisma } from "@/app/generated/prisma/client";
import { esIphoneParaUtilidad, type EquipoParaUtilidad } from "@/lib/iva-utilidad-equipo";

type IdentidadFiscal = { ventaId: number; esIphone?: boolean | null };

// Las instantáneas nuevas conservan su clasificación. Solo las antiguas sin
// flag consultan el equipo asociado a la venta, sin sobrescribir el histórico.
export async function completarIphoneVentasPendientes<T extends IdentidadFiscal>(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  ventas: readonly T[],
) {
  const ids = [...new Set(ventas.filter(venta => typeof venta.esIphone !== "boolean").map(venta => venta.ventaId))];
  const equipos = ids.length ? await db.$queryRaw<(EquipoParaUtilidad & { ventaId: number })[]>`
    SELECT v.id AS "ventaId", i.referencia, i."tipoProducto", i.origen
    FROM "Venta" v JOIN "InventarioSede" i ON i.id = v."inventarioSedeId"
    WHERE v.id IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  ` : [];
  const porVenta = new Map(equipos.map(equipo => [equipo.ventaId, esIphoneParaUtilidad(equipo)]));
  return ventas.map(venta => ({ ...venta,
    // Si falta el vínculo canónico no se infiere ni se certifica la marca.
    esIphone: typeof venta.esIphone === "boolean" ? venta.esIphone : porVenta.get(venta.ventaId),
  }));
}
