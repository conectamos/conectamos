import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { agregarEventoIphone, bloquearLoteIphones, puedeArchivarIphone } from "@/lib/bodega-iphone-data";
import { IphoneError, type IphoneActor } from "@/lib/bodega-iphone-domain";

async function actualizarArchivoIphone(tx: Prisma.TransactionClient, id: number, actor: IphoneActor, archivado: boolean) {
  const [equipo] = await tx.$queryRaw<{ imei: string; archivado: boolean }[]>`
    SELECT imei, archivado FROM "BodegaIphoneEquipo" WHERE id = ${id} FOR NO KEY UPDATE
  `;
  if (!equipo) throw new IphoneError("El equipo no existe en Bodega iPhone.", 404);
  if (equipo.archivado === archivado) return { ok: true, archivado };

  if (archivado && !(await puedeArchivarIphone(tx, id))) {
    throw new IphoneError("El equipo debe estar en Bodega iPhone sin envíos activos para poder retirarlo.", 409);
  }

  await tx.$executeRaw`
    UPDATE "BodegaIphoneEquipo" SET archivado = ${archivado} WHERE id = ${id}
  `;
  await agregarEventoIphone(tx, id, archivado ? "ARCHIVADO" : "RESTAURADO", actor, { imei: equipo.imei });
  return { ok: true, archivado };
}

export function archivarIphone(id: number, actor: IphoneActor) {
  return prisma.$transaction((tx) => actualizarArchivoIphone(tx, id, actor, true));
}

export function archivarIphones(ids: number[], actor: IphoneActor) {
  return prisma.$transaction(async (tx) => {
    const equipos = await bloquearLoteIphones(tx, ids);
    for (const id of equipos) await actualizarArchivoIphone(tx, id, actor, true);
    return { ok: true, cantidad: equipos.length };
  }, { maxWait: 15_000, timeout: 60_000 });
}

export function restaurarIphone(id: number, actor: IphoneActor) {
  return prisma.$transaction((tx) => actualizarArchivoIphone(tx, id, actor, false));
}
