import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  createPendingPinChangeToken,
  createSessionToken,
  getSessionCookieOptions,
  SESSION_COOKIE_NAME,
  verifyPendingPinChangeToken,
  verifyPendingProfileToken,
} from "@/lib/session";
import { clearPendingLoginCookies, crmInternalLoginOriginError, pendingLoginCookies } from "@/lib/crm-internal-login";
import { startCrmInternalMobileSession } from "@/lib/crm-internal-mobile-session";
import { createProfileSession } from "@/lib/session-state";
import { esRolBodega, esSedeBodegaPrincipal } from "@/lib/access-control";
import {
  obtenerPerfilesAccesoPorSede,
  validarPerfilAccesoPorSede,
} from "@/lib/vendor-profiles";

async function getPendingUser(chatOnly: boolean) {
  const cookieStore = await cookies();
  const pendingToken = cookieStore.get(pendingLoginCookies(chatOnly).profile)?.value;
  const pending = verifyPendingProfileToken(pendingToken);

  if (!pending || Boolean(pending.chatOnly) !== chatOnly) {
    return null;
  }

  const user = await prisma.usuario.findUnique({
    where: { id: pending.userId },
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

  return user;
}

export async function GET(req: Request) {
  try {
    const chatOnly = new URL(req.url).searchParams.get("chatOnly") === "1";
    const user = await getPendingUser(chatOnly);

    if (!user) {
      return NextResponse.json(
        { error: "No hay una autenticacion pendiente" },
        { status: 401 }
      );
    }

    const perfiles = await obtenerPerfilesAccesoPorSede(user.sedeId, { soloBodega: esRolBodega(user.rol?.nombre) });
    if (chatOnly && perfiles.length === 0) {
      const response = NextResponse.json({ error: "Esta cuenta no tiene un perfil activo para Mensajes internos." }, { status: 403 });
      clearPendingLoginCookies(response, true);
      return response;
    }
    const pendingPin = verifyPendingPinChangeToken((await cookies()).get(pendingLoginCookies(chatOnly).pinChange)?.value);

    return NextResponse.json({
      ok: true,
      ...(chatOnly && { chatOnly: true }),
      usuario: {
        id: user.id,
        nombre: user.nombre,
        usuario: user.usuario,
        sedeId: user.sedeId,
        sedeNombre: user.sede?.nombre ?? "Sede sin configurar",
      },
      perfiles,
      pendingPinChange: pendingPin?.userId === user.id && Boolean(pendingPin.chatOnly) === chatOnly
        ? pendingPin.profileId : null,
    });
  } catch (error) {
    console.error("ERROR GET LOGIN PERFIL:", error);
    return NextResponse.json(
      { error: "Error consultando perfiles de acceso" },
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
      if (body.cancelPending === true) {
        const response = NextResponse.json({ ok: true });
        clearPendingLoginCookies(response, true);
        return response;
      }
    }
    const user = await getPendingUser(chatOnly);

    if (!user) {
      return NextResponse.json(
        { error: "No hay una autenticacion pendiente" },
        { status: 401 }
      );
    }

    const perfilId = Number(body.perfilId || 0);
    const pin = String(body.pin || "").trim();

    if (!Number.isInteger(perfilId) || perfilId <= 0) {
      return NextResponse.json(
        { error: "Debes seleccionar un perfil valido" },
        { status: 400 }
      );
    }

    if (!/^\d{4,6}$/.test(pin)) {
      return NextResponse.json(
        { error: "El PIN debe tener entre 4 y 6 digitos" },
        { status: 400 }
      );
    }

    const perfil = await validarPerfilAccesoPorSede({
      perfilId,
      pin,
      sedeId: user.sedeId,
      soloBodega: esRolBodega(user.rol?.nombre),
    });

    if (!perfil) {
      return NextResponse.json(
        { error: "PIN invalido o perfil no disponible para esta sede" },
        { status: 401 }
      );
    }

    if (perfil.debeCambiarPin) {
      const response = NextResponse.json({
        ok: true,
        requiresPinChange: true,
        ...(chatOnly && { chatOnly: true }),
        mensaje: "Debes cambiar tu PIN para continuar",
        perfil,
      });

      const pending = pendingLoginCookies(chatOnly);
      response.cookies.set(
        pending.pinChange,
        createPendingPinChangeToken(user.id, perfil.id, chatOnly),
        pending.options
      );
      if (!chatOnly) {
        response.cookies.set(SESSION_COOKIE_NAME, "", {
          ...getSessionCookieOptions(),
          expires: new Date(0),
          maxAge: 0,
        });
      }

      return response;
    }

    const response = NextResponse.json({
      ok: true,
      requiresPinChange: false,
      ...(chatOnly && { chatOnly: true }),
      mensaje: `Bienvenido ${perfil.nombre}`,
      perfil,
    });

    if (chatOnly) await startCrmInternalMobileSession(response, user.id, perfil.id);
    else {
      response.cookies.set(
        SESSION_COOKIE_NAME,
        createSessionToken(user.id, perfil.id, await createProfileSession(perfil.id)),
        getSessionCookieOptions()
      );
    }
    clearPendingLoginCookies(response, chatOnly);

    return response;
  } catch (error) {
    console.error("ERROR POST LOGIN PERFIL:", error);
    return NextResponse.json(
      { error: "Error validando el perfil" },
      { status: 500 }
    );
  }
}
