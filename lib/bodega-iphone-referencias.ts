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

export async function agregarReferenciaIphone(valor: unknown) {
  const nombre = leerTextoIphone(typeof valor === "string" ? normalizarReferenciaIphone(valor) : valor, "referencia", 160);
  const clave = claveReferenciaIphone(nombre);
  if (!clave || /\p{Cc}/u.test(nombre)) throw new IphoneError("Ingresa un nombre válido para la referencia.");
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
