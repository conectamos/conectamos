import prisma from "@/lib/prisma";
import { agregarEventoIphone } from "@/lib/bodega-iphone-data";
import { IphoneError, type IphoneActor } from "@/lib/bodega-iphone-domain";

async function actualizarArchivoIphone(id: number, actor: IphoneActor, archivado: boolean) {
  return prisma.$transaction(async (tx) => {
    const [equipo] = await tx.$queryRaw<{ imei: string; archivado: boolean }[]>`
      SELECT imei, archivado FROM "BodegaIphoneEquipo" WHERE id = ${id} FOR NO KEY UPDATE
    `;
    if (!equipo) throw new IphoneError("El equipo no existe en Bodega iPhone.", 404);
    if (equipo.archivado === archivado) return { ok: true, archivado };

    if (archivado) {
      const [movimientos] = await tx.$queryRaw<{ protegeArchivo: boolean }[]>`
        SELECT (
          EXISTS (SELECT 1 FROM "BodegaIphoneObligacion" WHERE "equipoId" = ${id}) OR
          EXISTS (SELECT 1 FROM "BodegaIphoneTraslado" WHERE "equipoId" = ${id})
        ) AS "protegeArchivo"
      `;
      if (movimientos.protegeArchivo) {
        throw new IphoneError("Para retirar un equipo del inventario, debe estar disponible y libre de obligaciones o traslados registrados.", 409);
      }
    }

    await tx.$executeRaw`
      UPDATE "BodegaIphoneEquipo" SET archivado = ${archivado} WHERE id = ${id}
    `;
    await agregarEventoIphone(tx, id, archivado ? "ARCHIVADO" : "RESTAURADO", actor, { imei: equipo.imei });
    return { ok: true, archivado };
  });
}

export function archivarIphone(id: number, actor: IphoneActor) {
  return actualizarArchivoIphone(id, actor, true);
}

export function restaurarIphone(id: number, actor: IphoneActor) {
  return actualizarArchivoIphone(id, actor, false);
}
