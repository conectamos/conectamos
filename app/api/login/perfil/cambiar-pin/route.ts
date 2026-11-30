import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { hashPassword, verifyPassword } from "@/lib/password";
import {
  createSessionToken,
  getSessionCookieOptions,
  SESSION_COOKIE_NAME,
  verifyPendingPinChangeToken,
  verifyPendingProfileToken,
} from "@/lib/session";
import { clearPendingLoginCookies, crmInternalLoginOriginError, pendingLoginCookies } from "@/lib/crm-internal-login";
import { startCrmInternalMobileSession } from "@/lib/crm-internal-mobile-session";
import { createProfileSession } from "@/lib/session-state";
import { esPerfilBodega, esRolBodega, esSedeBodegaPrincipal } from "@/lib/access-control";
import {
  etiquetaTipoPerfilVendedor,
  obtenerPerfilesAccesoPorSede,
} from "@/lib/vendor-profiles";

async function getPendingPinChangeContext(chatOnly: boolean) {
  const cookieStore = await cookies();
  const pendingCookies = pendingLoginCookies(chatOnly);
  const pendingProfile = verifyPendingProfileToken(
    cookieStore.get(pendingCookies.profile)?.value
  );
  const pendingPinChange = verifyPendingPinChangeToken(
    cookieStore.get(pendingCookies.pinChange)?.value
  );

  if (!pendingProfile || !pendingPinChange || Boolean(pendingProfile.chatOnly) !== chatOnly
    || Boolean(pendingPinChange.chatOnly) !== chatOnly) {
    return null;
  }

  if (pendingProfile.userId !== pendingPinChange.userId) {
    return null;
  }

  const user = await prisma.usuario.findUnique({
    where: { id: pendingProfile.userId },
    select: {
      id: true,
      nombre: true,
      usuario: true,
      activo: true,
      sedeId: true,
      rol: { select: { nombre: true } },
      sede: {
        select: {
          nombre: true,
          activa: true,
        },
      },
    },
  });

  if (!user || !user.activo || user.sede?.activa === false) {
    return null;
  }

  if (esRolBodega(user.rol?.nombre) && !esSedeBodegaPrincipal(user.sede?.nombre)) return null;

  const perfil = await prisma.perfilVendedor.findFirst({
    where: {
      id: pendingPinChange.profileId,
      activo: true,
      OR: [
        { tipo: { in: ["ADMINISTRADOR", "AUDITOR"] } },
        {
          sedes: {
            some: {
              sedeId: user.sedeId,
            },
          },
        },
      ],
    },
    select: {
      id: true,
      nombre: true,
      tipo: true,
      debeCambiarPin: true,
      pinHash: true,
    },
  });

  if (!perfil || !perfil.debeCambiarPin) {
    return null;
  }

  if (esPerfilBodega(perfil.tipo) && !esSedeBodegaPrincipal(user.sede?.nombre)) return null;
  if (esRolBodega(user.rol?.nombre) && !esPerfilBodega(perfil.tipo)) return null;

  return {
    user,
    perfil,
  };
}

export async function GET(req: Request) {
  try {
    const chatOnly = new URL(req.url).searchParams.get("chatOnly") === "1";
    const context = await getPendingPinChangeContext(chatOnly);

    if (!context) {
      return NextResponse.json(
        { error: "No hay un cambio de PIN pendiente" },
        { status: 401 }
      );
    }

    const perfiles = await obtenerPerfilesAccesoPorSede(context.user.sedeId, { soloBodega: esRolBodega(context.user.rol?.nombre) });

    return NextResponse.json({
      ok: true,
      ...(chatOnly && { chatOnly: true }),
      usuario: {
        id: context.user.id,
        nombre: context.user.nombre,
        usuario: context.user.usuario,
        sedeId: context.user.sedeId,
        sedeNombre: context.user.sede?.nombre ?? "Sede sin configurar",
      },
      perfil: {
        id: context.perfil.id,
        nombre: context.perfil.nombre,
        tipo: context.perfil.tipo,
        tipoLabel: etiquetaTipoPerfilVendedor(
          context.perfil.tipo as Parameters<typeof etiquetaTipoPerfilVendedor>[0]
        ),
        debeCambiarPin: context.perfil.debeCambiarPin,
      },
      perfiles,
    });
  } catch (error) {
    console.error("ERROR GET CAMBIO PIN PERFIL:", error);
    return NextResponse.json(
      { error: "Error consultando el cambio de PIN" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const chatOnly = body.chatOnly === true;
    if (chatOnly) {
      const originError = crmInternalLoginOriginError(req);
      if (originError) return originError;
    }
    const context = await getPendingPinChangeContext(chatOnly);

    if (!context) {
      return NextResponse.json(
        { error: "No hay un cambio de PIN pendiente" },
        { status: 401 }
      );
    }

    const nuevoPin = String(body.nuevoPin || "").trim();
    const confirmarPin = String(body.confirmarPin || "").trim();

    if (!/^\d{4,6}$/.test(nuevoPin)) {
      return NextResponse.json(
        { error: "El nuevo PIN debe tener entre 4 y 6 digitos" },
        { status: 400 }
      );
    }

    if (nuevoPin !== confirmarPin) {
      return NextResponse.json(
        { error: "La confirmacion del PIN no coincide" },
        { status: 400 }
      );
    }

    if (verifyPassword(nuevoPin, context.perfil.pinHash)) {
      return NextResponse.json(
        { error: "El nuevo PIN debe ser diferente al PIN actual" },
        { status: 400 }
      );
    }

    await prisma.perfilVendedor.update({
      where: { id: context.perfil.id, ...(chatOnly && { activo: true, debeCambiarPin: true, pinHash: context.perfil.pinHash }) },
      data: {
        pinHash: hashPassword(nuevoPin),
        debeCambiarPin: false,
      },
    });

    const response = NextResponse.json({
      ok: true,
      ...(chatOnly && { chatOnly: true }),
      mensaje: "PIN actualizado correctamente",
    });

    if (chatOnly) await startCrmInternalMobileSession(response, context.user.id, context.perfil.id);
    else {
      response.cookies.set(
        SESSION_COOKIE_NAME,
        createSessionToken(context.user.id, context.perfil.id, await createProfileSession(context.perfil.id)),
        getSessionCookieOptions()
      );
    }
    clearPendingLoginCookies(response, chatOnly);

    return response;
  } catch (error) {
    console.error("ERROR POST CAMBIO PIN PERFIL:", error);
    return NextResponse.json(
      { error: "Error actualizando el PIN" },
      { status: 500 }
    );
  }
}
