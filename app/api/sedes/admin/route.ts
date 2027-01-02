import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { hashPassword } from "@/lib/password";
import { ensureVendorProfilesSchema } from "@/lib/vendor-profile-schema";
import { puedeEliminarEntidadesCentrales } from "@/lib/admin-entity-removal-access";
import { AdminEntityRemovalError, eliminarSedeAdministrativa } from "@/lib/admin-entity-removal";
import { esAdministradorCentral } from "@/lib/access-control";
import { ORDEN_CATALOGO_SEDES } from "@/lib/sedes";
import { CODIGO_BIEN_IVA19 } from "@/lib/iva";

function esAdmin(rolNombre: string) {
  return ["ADMIN", "AUDITOR"].includes(String(rolNombre || "").trim().toUpperCase());
}

function normalizarNombreSede(valor: unknown) {
  return String(valor || "").replace(/\s+/g, " ").trim();
}

function normalizarCodigoSede(valor: unknown) {
  const codigo = String(valor || "").replace(/\s+/g, " ").trim().toUpperCase();
  return codigo || null;
}

function normalizarUsuarioAcceso(valor: unknown) {
  return String(valor || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

function normalizarTextoNullable(valor: unknown) {
  const texto = String(valor || "").replace(/\s+/g, " ").trim();
  return texto || null;
}

function normalizarEnteroPositivoNullable(valor: unknown) {
  const numero = Number(valor);
  return Number.isInteger(numero) && numero > 0 ? numero : null;
}

function normalizarEnteroNoNegativo(valor: unknown) {
  const numero = Number(valor);
  return Number.isInteger(numero) && numero >= 0 ? numero : 0;
}

function normalizarTipoDocumentoFacturacion(valor: unknown) {
  const tipo = String(valor || "").trim().toUpperCase();
  return ["NIT", "CC", "CE", "PPT"].includes(tipo) ? tipo : null;
}

function normalizarDatosFacturacion(body: Record<string, unknown>) {
  return {
    facturacionNombre: normalizarTextoNullable(body.facturacionNombre),
    facturacionTipoDocumento: normalizarTipoDocumentoFacturacion(
      body.facturacionTipoDocumento
    ),
    facturacionDocumento: normalizarTextoNullable(body.facturacionDocumento),
    facturacionCorreo:
      normalizarTextoNullable(body.facturacionCorreo)?.toLowerCase() || null,
    facturacionTelefono: normalizarTextoNullable(body.facturacionTelefono),
    facturacionDireccion: normalizarTextoNullable(body.facturacionDireccion),
  };
}

function normalizarConfiguracionSiigo(body: Record<string, unknown>) {
  return {
    siigoEnabled: Boolean(body.siigoEnabled),
    siigoInvoiceDocumentId: normalizarEnteroPositivoNullable(
      body.siigoInvoiceDocumentId
    ),
    siigoSellerId: normalizarEnteroPositivoNullable(body.siigoSellerId),
    siigoPaymentTypeId: normalizarEnteroPositivoNullable(
      body.siigoPaymentTypeId
    ),
    siigoItemCode: normalizarTextoNullable(body.siigoItemCode),
    siigoCostCenterId: normalizarEnteroPositivoNullable(
      body.siigoCostCenterId
    ),
    siigoDefaultCountryCode:
      normalizarTextoNullable(body.siigoDefaultCountryCode)?.toUpperCase() ||
      "CO",
    siigoDefaultStateCode: normalizarTextoNullable(body.siigoDefaultStateCode),
    siigoDefaultCityCode: normalizarTextoNullable(body.siigoDefaultCityCode),
    siigoDefaultPostalCode: normalizarTextoNullable(
      body.siigoDefaultPostalCode
    ),
    siigoStampSend: Boolean(body.siigoStampSend),
    siigoMailSend: Boolean(body.siigoMailSend),
    siigoPaymentDueDays: normalizarEnteroNoNegativo(
      body.siigoPaymentDueDays
    ),
  };
}

function nombreUsuarioSede(nombreSede: string) {
  return `Usuario ${nombreSede}`;
}

async function requireAdmin() {
  const user = await getSessionUser();

  if (!user) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "No autenticado" }, { status: 401 }),
    };
  }

  if (!esAdmin(user.rolNombre)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Solo el administrador puede gestionar sedes" },
        { status: 403 }
      ),
    };
  }

  return { ok: true as const, user };
}

async function obtenerRolUsuarioId() {
  const rol = await prisma.rol.findUnique({
    where: { nombre: "USUARIO" },
    select: { id: true },
  });

  return rol?.id ?? null;
}

async function obtenerSedesAdmin() {
  await ensureVendorProfilesSchema();

  const sedes = await prisma.sede.findMany({
    where: { eliminadoEn: null },
    select: {
      id: true,
      nombre: true,
      codigo: true,
      activa: true,
      soloInventarioPorCobrar: true,
      facturacionNombre: true,
      facturacionTipoDocumento: true,
      facturacionDocumento: true,
      facturacionCorreo: true,
      facturacionTelefono: true,
      facturacionDireccion: true,
      siigoEnabled: true,
      siigoInvoiceDocumentId: true,
      siigoSellerId: true,
      siigoPaymentTypeId: true,
      siigoItemCode: true,
      siigoCostCenterId: true,
      siigoDefaultCountryCode: true,
      siigoDefaultStateCode: true,
      siigoDefaultCityCode: true,
      siigoDefaultPostalCode: true,
      siigoStampSend: true,
      siigoMailSend: true,
      siigoPaymentDueDays: true,
      usuarios: {
        select: {
          id: true,
          nombre: true,
          usuario: true,
          activo: true,
          rol: {
            select: {
              nombre: true,
            },
          },
        },
        orderBy: {
          id: "asc",
        },
      },
    },
    orderBy: ORDEN_CATALOGO_SEDES,
  });

  return sedes.map((sede) => {
    const acceso = sede.usuarios.find(
      (usuario) => String(usuario.rol?.nombre || "").toUpperCase() === "USUARIO"
    );

    return {
      id: sede.id,
      nombre: sede.nombre,
      codigo: sede.codigo,
      activa: sede.activa,
      soloInventarioPorCobrar: sede.soloInventarioPorCobrar,
      facturacionNombre: sede.facturacionNombre,
      facturacionTipoDocumento: sede.facturacionTipoDocumento,
      facturacionDocumento: sede.facturacionDocumento,
      facturacionCorreo: sede.facturacionCorreo,
      facturacionTelefono: sede.facturacionTelefono,
      facturacionDireccion: sede.facturacionDireccion,
      siigoEnabled: sede.siigoEnabled,
      siigoInvoiceDocumentId: sede.siigoInvoiceDocumentId,
      siigoSellerId: sede.siigoSellerId,
      siigoPaymentTypeId: sede.siigoPaymentTypeId,
      siigoItemCode: sede.siigoItemCode,
      siigoCostCenterId: sede.siigoCostCenterId,
      siigoDefaultCountryCode: sede.siigoDefaultCountryCode,
      siigoDefaultStateCode: sede.siigoDefaultStateCode,
      siigoDefaultCityCode: sede.siigoDefaultCityCode,
      siigoDefaultPostalCode: sede.siigoDefaultPostalCode,
      siigoStampSend: sede.siigoStampSend,
      siigoMailSend: sede.siigoMailSend,
      siigoPaymentDueDays: sede.siigoPaymentDueDays,
      acceso: acceso
        ? {
            id: acceso.id,
            nombre: acceso.nombre,
            usuario: acceso.usuario,
            activo: acceso.activo,
          }
        : null,
    };
  });
}

export async function GET() {
  try {
    const session = await requireAdmin();

    if (!session.ok) {
      return session.response;
    }

    const sedes = await obtenerSedesAdmin();

    return NextResponse.json({ ok: true, sedes });
  } catch (error) {
    console.error("ERROR GET ADMIN SEDES:", error);
    return NextResponse.json(
      { error: "Error cargando sedes" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireAdmin();

    if (!session.ok) {
      return session.response;
    }

    await ensureVendorProfilesSchema();

    const body = (await req.json()) as Record<string, unknown>;
    const nombre = normalizarNombreSede(body.nombre);
    const codigo = normalizarCodigoSede(body.codigo);
    const usuarioAcceso = normalizarUsuarioAcceso(body.usuario);
    const clave = String(body.clave || "").trim();
    const soloInventarioPorCobrar = Boolean(body.soloInventarioPorCobrar);
    const datosFacturacion = normalizarDatosFacturacion(body);
    const siigoConfig = normalizarConfiguracionSiigo(body);

    if (!nombre) {
      return NextResponse.json(
        { error: "El nombre de la sede es obligatorio" },
        { status: 400 }
      );
    }

    if (!usuarioAcceso) {
      return NextResponse.json(
        { error: "El usuario de acceso es obligatorio" },
        { status: 400 }
      );
    }

    if (!clave) {
      return NextResponse.json(
        { error: "La clave es obligatoria" },
        { status: 400 }
      );
    }

    const rolUsuarioId = await obtenerRolUsuarioId();

    if (!rolUsuarioId) {
      return NextResponse.json(
        { error: "No existe el rol USUARIO en el sistema" },
        { status: 500 }
      );
    }

    const [sedeExistente, usuarioExistente] = await Promise.all([
      prisma.sede.findUnique({
        where: { nombre },
        select: { id: true },
      }),
      prisma.usuario.findUnique({
        where: { usuario: usuarioAcceso },
        select: { id: true },
      }),
    ]);

    if (sedeExistente) {
      return NextResponse.json(
        { error: "Ya existe una sede con ese nombre" },
        { status: 400 }
      );
    }

    if (codigo) {
      const codigoExistente = await prisma.sede.findUnique({
        where: { codigo },
        select: { id: true },
      });

      if (codigoExistente) {
        return NextResponse.json(
          { error: "Ese codigo de sede ya existe" },
          { status: 400 }
        );
      }
    }

    if (usuarioExistente) {
      return NextResponse.json(
        { error: "Ese usuario de acceso ya existe" },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      const sede = await tx.sede.create({
        data: {
          nombre,
          codigo,
          activa: true,
          soloInventarioPorCobrar,
          ...datosFacturacion,
          ...siigoConfig,
        },
        select: {
          id: true,
        },
      });

      await tx.usuario.create({
        data: {
          nombre: nombreUsuarioSede(nombre),
          usuario: usuarioAcceso,
          claveHash: hashPassword(clave),
          activo: true,
          rolId: rolUsuarioId,
          sedeId: sede.id,
        },
      });
    });

    const sedes = await obtenerSedesAdmin();

    return NextResponse.json({
      ok: true,
      mensaje: "Sede creada correctamente",
      sedes,
    });
  } catch (error) {
    console.error("ERROR POST ADMIN SEDES:", error);
    return NextResponse.json(
      { error: "Error creando sede" },
      { status: 500 }
    );
  }
}

async function reordenarSede(body: Record<string, unknown>) {
  const { sedeId, sedeVecinaId, direccion } = body;
  if (
    typeof sedeId !== "number" || !Number.isSafeInteger(sedeId) || sedeId <= 0 ||
    typeof sedeVecinaId !== "number" || !Number.isSafeInteger(sedeVecinaId) || sedeVecinaId <= 0 ||
    (direccion !== "subir" && direccion !== "bajar")
  ) {
    return NextResponse.json({ error: "El movimiento de sede no es válido." }, { status: 400 });
  }

  return prisma.$transaction(async (tx) => {
    // Use the same lock as sede removal so neighbors come from a consistent catalog.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('admin-entity-removal', 0))::text`;
    const sedes = await tx.sede.findMany({
      where: { eliminadoEn: null },
      select: { id: true },
      orderBy: ORDEN_CATALOGO_SEDES,
    });
    const index = sedes.findIndex(({ id }) => id === sedeId);
    const neighborIndex = index + (direccion === "subir" ? -1 : 1);
    if (index < 0 || sedes[neighborIndex]?.id !== sedeVecinaId) {
      return NextResponse.json({
        error: "El orden de las sedes cambió. Revisa la lista y vuelve a intentar.",
        sedes: sedes.map(({ id }) => ({ id })),
      }, { status: 409 });
    }

    [sedes[index], sedes[neighborIndex]] = [sedes[neighborIndex], sedes[index]];
    const posiciones = sedes.map(({ id }, index) => ({ id, orden: index + 1 }));
    // Preserve updatedAt because financial access sessions are bound to it.
    await tx.$executeRaw`
      UPDATE "Sede" AS sede SET "orden" = posicion.orden
      FROM jsonb_to_recordset(${JSON.stringify(posiciones)}::jsonb) AS posicion(id integer, orden integer)
      WHERE sede.id = posicion.id AND sede."orden" IS DISTINCT FROM posicion.orden
    `;
    return NextResponse.json({ ok: true, sedes });
  });
}

async function autocompletarProductoSiigo(body: Record<string, unknown>, autorId: number) {
  // El cliente indica qué valores vio. El producto de destino se decide en el servidor.
  const invalidos = () => NextResponse.json({ error: "Revisa la lista de sedes de Siigo." }, { status: 400 });
  if (Object.keys(body).length !== 2 || !Array.isArray(body.sedes) || !body.sedes.length) {
    return invalidos();
  }
  const previos = new Map<number, string | null>();
  for (const sede of body.sedes) {
    if (!sede || Object.keys(sede).length !== 2 || !Number.isSafeInteger(sede.id) || sede.id <= 0 ||
        previos.has(sede.id) || !(sede.siigoItemCode === null || typeof sede.siigoItemCode === "string")) {
      return invalidos();
    }
    previos.set(sede.id, sede.siigoItemCode);
  }

  const cambios = await prisma.$transaction(async (tx) => {
    const actuales = await tx.$queryRaw<Array<{ id: number; siigoItemCode: string | null }>>`
      SELECT "id", "siigoItemCode" FROM "Sede"
      WHERE "eliminadoEn" IS NULL ORDER BY "id" FOR UPDATE
    `;
    if (actuales.length !== previos.size ||
        actuales.some(({ id, siigoItemCode }) => previos.get(id) !== siigoItemCode)) {
      return null;
    }
    const pendientes = actuales.filter(sede => sede.siigoItemCode !== CODIGO_BIEN_IVA19);
    if (pendientes.length) {
      // Al igual que en el reordenamiento, conservar updatedAt y las sesiones de acceso financiero.
      const cantidad = await tx.$executeRaw`
        UPDATE "Sede" SET "siigoItemCode" = ${CODIGO_BIEN_IVA19}
        WHERE "eliminadoEn" IS NULL AND "id" = ANY(${pendientes.map(sede => sede.id)}::int[])
      `;
      if (cantidad !== pendientes.length) throw new Error("Actualización incompleta del producto de telefonía");
    }
    return pendientes;
  });
  if (!cambios) {
    return NextResponse.json({
      error: "Cambió la lista de sedes o su producto de telefonía. Actualiza la página y revisa los cambios.",
    }, { status: 409 });
  }
  if (cambios.length) {
    console.info("SIIGO_PRODUCTO_SEDES", {
      autorId, fecha: new Date().toISOString(), anteriores: cambios, producto: CODIGO_BIEN_IVA19,
    });
  }
  return NextResponse.json({ ok: true, siigoItemCode: CODIGO_BIEN_IVA19, actualizadas: cambios.length });
}

export async function PATCH(req: Request) {
  try {
    const session = await requireAdmin();

    if (!session.ok) {
      return session.response;
    }

    const body = (await req.json()) as Record<string, unknown>;
    if (body?.accion === "autocompletarProductoSiigo") {
      return await autocompletarProductoSiigo(body, session.user.id);
    }
    if (body?.accion === "reordenar") {
      if (!esAdministradorCentral(session.user)) {
        return NextResponse.json({ error: "Solo el administrador central puede reordenar las sedes." }, { status: 403 });
      }
      return await reordenarSede(body);
    }

    await ensureVendorProfilesSchema();

    const sedeId = Number(body.sedeId || 0);
    const nombre = normalizarNombreSede(body.nombre);
    const codigo = normalizarCodigoSede(body.codigo);
    const usuarioAcceso = normalizarUsuarioAcceso(body.usuario);
    const clave = String(body.clave || "").trim();
    const soloInventarioPorCobrar = Boolean(body.soloInventarioPorCobrar);
    const datosFacturacion = normalizarDatosFacturacion(body);
    const siigoConfig = normalizarConfiguracionSiigo(body);

    if (!Number.isInteger(sedeId) || sedeId <= 0) {
      return NextResponse.json({ error: "Sede invalida" }, { status: 400 });
    }

    if (!nombre) {
      return NextResponse.json(
        { error: "El nombre de la sede es obligatorio" },
        { status: 400 }
      );
    }

    const sedeActual = await prisma.sede.findUnique({
      where: { id: sedeId },
      select: {
        id: true,
        nombre: true,
        codigo: true,
        eliminadoEn: true,
        usuarios: {
          select: {
            id: true,
            usuario: true,
            rol: {
              select: {
                nombre: true,
              },
            },
          },
          orderBy: {
            id: "asc",
          },
        },
      },
    });

    if (!sedeActual) {
      return NextResponse.json(
        { error: "Sede no encontrada" },
        { status: 404 }
      );
    }

    if (sedeActual.eliminadoEn) {
      return NextResponse.json({ error: "La sede fue eliminada y no se puede modificar." }, { status: 409 });
    }

    const accesoExistente = sedeActual.usuarios.find(
      (usuario) => String(usuario.rol?.nombre || "").toUpperCase() === "USUARIO"
    );

    if (!accesoExistente && !usuarioAcceso) {
      return NextResponse.json(
        { error: "Debes definir el usuario de acceso para esta sede" },
        { status: 400 }
      );
    }

    if (!accesoExistente && !clave) {
      return NextResponse.json(
        { error: "Debes definir la clave inicial para esta sede" },
        { status: 400 }
      );
    }

    const otraSedeMismoNombre = await prisma.sede.findFirst({
      where: {
        nombre,
        id: { not: sedeId },
      },
      select: { id: true },
    });

    if (otraSedeMismoNombre) {
      return NextResponse.json(
        { error: "Ya existe otra sede con ese nombre" },
        { status: 400 }
      );
    }

    if (codigo) {
      const otraSedeMismoCodigo = await prisma.sede.findFirst({
        where: {
          codigo,
          id: { not: sedeId },
        },
        select: { id: true },
      });

      if (otraSedeMismoCodigo) {
        return NextResponse.json(
          { error: "Ya existe otra sede con ese codigo" },
          { status: 400 }
        );
      }
    }

    if (usuarioAcceso) {
      const otroUsuario = await prisma.usuario.findFirst({
        where: {
          usuario: usuarioAcceso,
          ...(accesoExistente ? { id: { not: accesoExistente.id } } : {}),
        },
        select: { id: true },
      });

      if (otroUsuario) {
        return NextResponse.json(
          { error: "Ese usuario de acceso ya existe" },
          { status: 400 }
        );
      }
    }

    const rolUsuarioId = !accesoExistente ? await obtenerRolUsuarioId() : null;

    if (!accesoExistente && !rolUsuarioId) {
      return NextResponse.json(
        { error: "No existe el rol USUARIO en el sistema" },
        { status: 500 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.sede.update({
        where: { id: sedeId, eliminadoEn: null },
        data: {
          nombre,
          codigo,
          soloInventarioPorCobrar,
          ...datosFacturacion,
          ...siigoConfig,
        },
      });

      if (accesoExistente) {
        await tx.usuario.update({
          where: { id: accesoExistente.id },
          data: {
            nombre: nombreUsuarioSede(nombre),
            ...(usuarioAcceso ? { usuario: usuarioAcceso } : {}),
            ...(clave ? { claveHash: hashPassword(clave) } : {}),
          },
        });
      } else {
        await tx.usuario.create({
          data: {
            nombre: nombreUsuarioSede(nombre),
            usuario: usuarioAcceso,
            claveHash: hashPassword(clave),
            activo: true,
            rolId: Number(rolUsuarioId),
            sedeId,
          },
        });
      }
    });

    const sedes = await obtenerSedesAdmin();

    return NextResponse.json({
      ok: true,
      mensaje: accesoExistente
        ? "Sede actualizada correctamente"
        : "Acceso de sede creado correctamente",
      sedes,
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2025") {
      return NextResponse.json({ error: "La sede ya no está disponible para edición. Actualiza el listado." }, { status: 409 });
    }
    console.error("ERROR PATCH ADMIN SEDES:", error);
    return NextResponse.json(
      { error: "Error actualizando sede" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await requireAdmin();
    if (!session.ok) return session.response;
    if (!puedeEliminarEntidadesCentrales(session.user)) {
      return NextResponse.json({ error: "Solo el administrador central puede eliminar sedes." }, { status: 403 });
    }
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch { return NextResponse.json({ error: "La solicitud no es válida." }, { status: 400 }); }
    if (body.confirmed !== true) return NextResponse.json({ error: "Debes confirmar la eliminación de la sede." }, { status: 400 });
    await eliminarSedeAdministrativa(session.user, body.sedeId);
    return NextResponse.json({ ok: true, mensaje: "Sede eliminada. Se conserva su historial.", sedes: await obtenerSedesAdmin() }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AdminEntityRemovalError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("ERROR DELETE ADMIN SEDES:", error);
    return NextResponse.json({ error: "No se pudo confirmar la eliminación de la sede. Conserva los datos y reintenta." }, { status: 500 });
  }
}
