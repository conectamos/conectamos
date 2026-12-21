import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { esNombreIphoneAngie, IphoneError, type IphoneProveedor } from "@/lib/bodega-iphone-domain";

type QueryDb = Pick<Prisma.TransactionClient, "$queryRaw">;

function nombreProveedorIphone(value: unknown) {
  if (typeof value !== "string" || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
    throw new IphoneError("Escribe un nombre válido para el proveedor.");
  }
  const nombre = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!nombre || nombre.length > 100) {
    throw new IphoneError("El nombre del proveedor debe tener entre 1 y 100 caracteres.");
  }
  return { nombre, normalizado: nombre.toLocaleUpperCase("es-CO") };
}

export async function esquemaProveedoresIphoneDisponible(db: QueryDb = prisma) {
  const [fila] = await db.$queryRaw<{ disponible: boolean }[]>`
    SELECT to_regclass('"BodegaIphoneProveedor"') IS NOT NULL AS disponible
  `;
  return fila?.disponible === true;
}

export async function listarProveedoresIphone(db: QueryDb = prisma) {
  return db.$queryRaw<IphoneProveedor[]>`
    SELECT "id", "nombre" FROM "BodegaIphoneProveedor"
    WHERE "activo" ORDER BY "nombreNormalizado", "id"
  `;
}

export async function proveedorActivoIphone(
  tx: Prisma.TransactionClient,
  id: number,
) {
  // El proveedor no se retira ni cambia de nombre durante el registro de un lote.
  const [proveedor] = await tx.$queryRaw<IphoneProveedor[]>`
    SELECT "id", "nombre" FROM "BodegaIphoneProveedor"
    WHERE "id" = ${id} AND "activo" FOR SHARE
  `;
  if (!proveedor) throw new IphoneError("El proveedor ya no está disponible. Actualiza el catálogo y selecciona un proveedor activo.", 409);
  if (esNombreIphoneAngie(proveedor.nombre)) {
    throw new IphoneError("Selecciona el proveedor al que se compró el equipo. iPhone Angie identifica la deuda interna de la sede.");
  }
  return proveedor;
}

export async function agregarProveedorIphone(value: unknown) {
  const { nombre, normalizado } = nombreProveedorIphone(value);
  return prisma.$transaction(async (tx) => {
    const [proveedor] = await tx.$queryRaw<IphoneProveedor[]>`
      INSERT INTO "BodegaIphoneProveedor" ("nombre", "nombreNormalizado")
      VALUES (${nombre}, ${normalizado})
      ON CONFLICT ("nombreNormalizado") DO UPDATE SET "activo" = true
      RETURNING "id", "nombre"
    `;
    return { proveedor, proveedores: await listarProveedoresIphone(tx) };
  });
}

export async function editarProveedorIphone(id: number, value: unknown) {
  const { nombre, normalizado } = nombreProveedorIphone(value);
  try {
    return await prisma.$transaction(async (tx) => {
      const [proveedor] = await tx.$queryRaw<IphoneProveedor[]>`
        UPDATE "BodegaIphoneProveedor"
        SET "nombre" = ${nombre}, "nombreNormalizado" = ${normalizado}
        WHERE "id" = ${id} AND "activo" RETURNING "id", "nombre"
      `;
      if (!proveedor) throw new IphoneError("El proveedor activo no existe.", 404);
      return { proveedor, proveedores: await listarProveedoresIphone(tx) };
    });
  } catch (error) {
    const dbError = error as { code?: string; meta?: { code?: string } } | null;
    if (dbError?.code === "P2002" || dbError?.code === "23505" || dbError?.meta?.code === "23505") {
      throw new IphoneError("El nombre ya pertenece a otro proveedor del catálogo.", 409);
    }
    throw error;
  }
}

export async function quitarProveedorIphone(id: number) {
  return prisma.$transaction(async (tx) => {
    const [proveedor] = await tx.$queryRaw<IphoneProveedor[]>`
      UPDATE "BodegaIphoneProveedor" SET "activo" = false
      WHERE "id" = ${id} RETURNING "id", "nombre"
    `;
    if (!proveedor) throw new IphoneError("El proveedor no existe.", 404);
    return { proveedor, proveedores: await listarProveedoresIphone(tx) };
  });
}
