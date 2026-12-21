import prisma from "@/lib/prisma";
import {
  IphoneError, claveReferenciaIphone, leerTextoIphone, normalizarReferenciaIphone, type IphoneReferencia,
} from "@/lib/bodega-iphone-domain";

async function verificarCatalogoReferenciasIphone() {
  const [estado] = await prisma.$queryRaw<{ disponible: boolean }[]>`
    SELECT to_regclass('"BodegaIphoneReferencia"') IS NOT NULL AS disponible
  `;
  if (!estado?.disponible) throw new IphoneError("El catálogo de referencias de Bodega iPhone aún no está disponible.", 503);
}

export async function listarReferenciasIphone() {
  await verificarCatalogoReferenciasIphone();
  return prisma.$queryRaw<IphoneReferencia[]>`
    SELECT "id", "nombre" FROM "BodegaIphoneReferencia" ORDER BY "nombreNormalizado"
  `;
}

function leerNombreReferencia(valor: unknown) {
  const nombre = leerTextoIphone(typeof valor === "string" ? normalizarReferenciaIphone(valor) : valor, "referencia", 160);
  const clave = claveReferenciaIphone(nombre);
  if (!clave || /\p{Cc}/u.test(nombre)) throw new IphoneError("Ingresa un nombre válido para la referencia.");
  return { nombre, clave };
}

export async function agregarReferenciaIphone(valor: unknown) {
  const { nombre, clave } = leerNombreReferencia(valor);
  await verificarCatalogoReferenciasIphone();

  const [creada] = await prisma.$queryRaw<IphoneReferencia[]>`
    INSERT INTO "BodegaIphoneReferencia" ("nombre", "nombreNormalizado")
    VALUES (${nombre}, ${clave})
    ON CONFLICT ("nombreNormalizado") DO NOTHING
    RETURNING "id", "nombre"
  `;
  if (creada) return creada;

  const [existente] = await prisma.$queryRaw<IphoneReferencia[]>`
    SELECT "id", "nombre" FROM "BodegaIphoneReferencia" WHERE "nombreNormalizado" = ${clave}
  `;
  if (!existente) throw new IphoneError("Actualiza el catálogo de referencias y vuelve a intentar.", 409);
  return existente;
}

export async function editarReferenciaIphone(id: number, valor: unknown) {
  const { nombre, clave } = leerNombreReferencia(valor);
  await verificarCatalogoReferenciasIphone();

  // La ficha y los movimientos guardan el nombre registrado independientemente del catálogo.
  try {
    const [referencia] = await prisma.$queryRaw<IphoneReferencia[]>`
      UPDATE "BodegaIphoneReferencia"
      SET "nombre" = ${nombre}, "nombreNormalizado" = ${clave}
      WHERE "id" = ${id}
      RETURNING "id", "nombre"
    `;
    if (!referencia) throw new IphoneError("Esta referencia ya no está en el catálogo.", 404);
    return referencia;
  } catch (error) {
    const dbError = error as { code?: string; meta?: { code?: string } } | null;
    if (dbError?.code === "P2002" || dbError?.code === "23505" || dbError?.meta?.code === "23505") {
      throw new IphoneError("Ya existe otra referencia con ese nombre en el catálogo.", 409);
    }
    throw error;
  }
}

export async function quitarReferenciaIphone(id: number) {
  await verificarCatalogoReferenciasIphone();
  await prisma.$executeRaw`DELETE FROM "BodegaIphoneReferencia" WHERE "id" = ${id}`;
  return { id };
}
