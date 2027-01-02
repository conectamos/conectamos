import prisma from "@/lib/prisma";

export const PAYJOY_PERFILES_OCULTOS = "PAYJOY_PERFILES_OCULTOS";

// El permiso corresponde al perfil seleccionado, independientemente de la cuenta base.
export async function consultarPayJoyOculto(perfilId: number | null, perfilTipo: string | null) {
  if (!perfilId || perfilTipo !== "AUDITOR") return false;
  try {
    const rows = await prisma.$queryRaw<{ valor: unknown }[]>`
      SELECT "valor" FROM "ConfiguracionSistema" WHERE "clave" = ${PAYJOY_PERFILES_OCULTOS}
    `;
    const ids = rows[0]?.valor ?? [];
    if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id <= 0))
      throw new Error("Configuración de visibilidad PayJoy inválida.");
    return ids.includes(perfilId);
  } catch {
    console.error("No se pudo comprobar la visibilidad de PayJoy del perfil auditor.");
    return true;
  }
}
