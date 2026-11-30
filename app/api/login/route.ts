import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { hashPassword, isPasswordHash, verifyPassword } from "@/lib/password";
import {
  createPendingProfileToken,
  createSessionToken,
  getSessionCookieOptions,
  PENDING_PROFILE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "@/lib/session";
import { clearPendingLoginCookies, crmInternalLoginOriginError, pendingLoginCookies } from "@/lib/crm-internal-login";
import { createUserSession } from "@/lib/session-state";
import { esRolAdministrativo, esRolBodega, esSedeBodegaPrincipal } from "@/lib/access-control";
import { obtenerPerfilesAccesoPorSede } from "@/lib/vendor-profiles";

function esAdmin(rolNombre: string | null | undefined) {
  return esRolAdministrativo(rolNombre);
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const chatOnly = body.chatOnly === true;
    if (chatOnly) {
      const originError = crmInternalLoginOriginError(req);
      if (originError) return originError;
    }
    const usuario = String(body.usuario ?? "").trim();
    const clave = String(body.clave ?? "");

    if (!usuario || !clave) {
      return NextResponse.json(
        { error: "Usuario y clave son obligatorios" },
        { status: 400 }
      );
    }

    const user = await prisma.usuario.findUnique({
      where: { usuario },
      select: {
        id: true,
        nombre: true,
        usuario: true,
        claveHash: true,
        rol: true,
        sedeId: true,
        sede: {
          select: {
            nombre: true,
            activa: true,
          },
        },
        activo: true,
      },
    });

    if (!user) {
      return NextResponse.json(
        { error: "Credenciales inválidas" },
        { status: 401 }
      );
    }

    if (!user.activo) {
      return NextResponse.json(
        { error: "Usuario inactivo" },
        { status: 401 }
      );
    }

    if (user.sede?.activa === false) {
      return NextResponse.json({ error: "La sede está inactiva y no permite iniciar sesión." }, { status: 401 });
    }

    if (!verifyPassword(clave, user.claveHash)) {
      return NextResponse.json(
        { error: "Credenciales inválidas" },
        { status: 401 }
      );
    }

    if (esRolBodega(user.rol?.nombre) && !esSedeBodegaPrincipal(user.sede?.nombre)) {
      return NextResponse.json({ error: "El acceso Bodega requiere la sede BODEGA PRINCIPAL" }, { status: 403 });
    }

    if (!isPasswordHash(user.claveHash)) {
      await prisma.usuario.update({
        where: { id: user.id },
        data: {
          claveHash: hashPassword(clave),
        },
      });
    }

    if (chatOnly || !esAdmin(user.rol?.nombre)) {
      const perfiles = await obtenerPerfilesAccesoPorSede(user.sedeId, { soloBodega: esRolBodega(user.rol?.nombre) });

      if (perfiles.length > 0) {
        const response = NextResponse.json({
          requiresProfile: true,
          ...(chatOnly && { chatOnly: true }),
          mensaje: "Selecciona tu perfil y valida el PIN",
          usuario: {
            id: user.id,
            nombre: user.nombre,
            usuario: user.usuario,
            rol: user.rol,
            sedeId: user.sedeId,
            sedeNombre: user.sede?.nombre ?? "Sede sin configurar",
          },
          perfiles,
        });

        const pending = pendingLoginCookies(chatOnly);
        if (chatOnly) clearPendingLoginCookies(response, true);
        response.cookies.set(
          pending.profile,
          createPendingProfileToken(user.id, chatOnly),
          pending.options
        );
        if (!chatOnly) {
          response.cookies.set(SESSION_COOKIE_NAME, "", {
            ...getSessionCookieOptions(),
            expires: new Date(0),
            maxAge: 0,
          });
          response.cookies.delete("userId");
        }
        return response;
      }
      if (chatOnly) {
        const response = NextResponse.json({ error: "Esta cuenta no tiene un perfil activo para Mensajes internos." }, { status: 403 });
        clearPendingLoginCookies(response, true);
        return response;
      }
    }

    const response = NextResponse.json({
      requiresProfile: false,
      mensaje: "Login correcto",
      usuario: {
        id: user.id,
        nombre: user.nombre,
        usuario: user.usuario,
        rol: user.rol,
        sedeId: user.sedeId,
        sedeNombre: user.sede?.nombre ?? "Sede sin configurar",
      },
    });

    response.cookies.set(
      SESSION_COOKIE_NAME,
      createSessionToken(user.id, null, await createUserSession(user.id)),
      getSessionCookieOptions()
    );
    response.cookies.set(PENDING_PROFILE_COOKIE_NAME, "", {
      ...getSessionCookieOptions(),
      expires: new Date(0),
      maxAge: 0,
    });
    response.cookies.delete("userId");
    return response;
  } catch (error) {
    console.error("ERROR LOGIN API:", error);
    return NextResponse.json(
      { error: "Error al conectar con el servidor" },
      { status: 500 }
    );
  }
}
