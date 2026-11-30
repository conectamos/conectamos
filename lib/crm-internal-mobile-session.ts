import "server-only";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { esPerfilBodega, esRolBodega, esSedeBodegaPrincipal } from "@/lib/access-control";
import {
  CRM_INTERNAL_MOBILE_COOKIE_NAME, CRM_INTERNAL_MOBILE_MAX_AGE, createCrmInternalMobileToken,
  createOpaqueSessionKey, getCrmInternalMobileCookieOptions, verifyCrmInternalMobileToken,
} from "@/lib/session";

const credentialTag = `sha256(convert_to(jsonb_build_array(u."claveHash", p."pinHash")::text, 'UTF8'))`;
const expiry = () => new Date(Date.now() + CRM_INTERNAL_MOBILE_MAX_AGE * 1000);

type MobileIdentity = {
  id: number;
  perfilId: number;
  perfilNombre: string;
  perfilTipo: string;
  sedeId: number;
  sessionKey: string;
  expiresAt: Date;
  accountRole: string;
  siteName: string;
};

function setMobileCookie(response: NextResponse, userId: number, profileId: number, sessionKey: string, expiresAt: Date) {
  response.cookies.set(CRM_INTERNAL_MOBILE_COOKIE_NAME,
    createCrmInternalMobileToken(userId, profileId, sessionKey, expiresAt),
    getCrmInternalMobileCookieOptions());
}

export async function startCrmInternalMobileSession(response: NextResponse, userId: number, profileId: number) {
  const sessionKey = createOpaqueSessionKey();
  const expiresAt = expiry();
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "PerfilVendedor" WHERE id=${profileId} FOR UPDATE`;
    await tx.$executeRaw`DELETE FROM crm_internal_mobile_sessions WHERE "profileId"=${profileId}`;
    const inserted = await tx.$executeRawUnsafe(`INSERT INTO crm_internal_mobile_sessions
      ("profileId","userId","sessionKey","credentialTag","expiresAt")
      SELECT p.id,u.id,$3::uuid,${credentialTag},$4 FROM "PerfilVendedor" p CROSS JOIN "Usuario" u
      WHERE p.id=$1 AND p.activo AND p."eliminadoEn" IS NULL AND NOT p."debeCambiarPin"
        AND u.id=$2 AND u.activo`, profileId, userId, sessionKey, expiresAt);
    if (!inserted) throw new Error("El perfil ya no está disponible.");
  });
  setMobileCookie(response, userId, profileId, sessionKey, expiresAt);
}

async function mobileToken() {
  return verifyCrmInternalMobileToken((await cookies()).get(CRM_INTERNAL_MOBILE_COOKIE_NAME)?.value);
}

export async function getCrmInternalMobileIdentity() {
  const token = await mobileToken();
  if (!token) return null;
  const [identity] = await prisma.$queryRawUnsafe<MobileIdentity[]>(`SELECT u.id, p.id AS "perfilId", p.nombre AS "perfilNombre",
    p.tipo::text AS "perfilTipo", site.id AS "sedeId", mobile."sessionKey"::text AS "sessionKey",
    mobile."expiresAt", r.nombre AS "accountRole", site.nombre AS "siteName"
    FROM crm_internal_mobile_sessions mobile
    JOIN "PerfilVendedor" p ON p.id=mobile."profileId" AND p.activo AND p."eliminadoEn" IS NULL AND NOT p."debeCambiarPin"
    JOIN "Usuario" u ON u.id=mobile."userId" AND u.activo
    JOIN "Rol" r ON r.id=u."rolId"
    JOIN "Sede" site ON site.id=u."sedeId" AND site.activa AND site."eliminadoEn" IS NULL
    WHERE mobile."profileId"=$1 AND mobile."userId"=$2 AND mobile."sessionKey"=$3::uuid
      AND mobile."expiresAt">now() AND mobile."credentialTag"=${credentialTag}
      AND (p.tipo::text IN ('ADMINISTRADOR','AUDITOR') OR EXISTS (
        SELECT 1 FROM "PerfilVendedorSede" membership
        WHERE membership."perfilVendedorId"=p.id AND membership."sedeId"=site.id
      ))`, token.profileId, token.userId, token.sessionKey);
  if (!identity) return null;
  const warehouseProfile = esPerfilBodega(identity.perfilTipo);
  const warehouseAccount = esRolBodega(identity.accountRole);
  if (warehouseAccount && !warehouseProfile
    || warehouseProfile && !esSedeBodegaPrincipal(identity.siteName)) return null;
  return identity;
}

export async function renewCrmInternalMobileSession(response: NextResponse) {
  const identity = await getCrmInternalMobileIdentity();
  if (!identity) return false;
  const expiresAt = expiry();
  // Only extend the cookie after a month of use to avoid rewriting sessions on every visit.
  if (expiresAt.getTime() - identity.expiresAt.getTime() < 30 * 24 * 60 * 60 * 1000) return true;
  const renewed = await prisma.$executeRaw`UPDATE crm_internal_mobile_sessions
    SET "lastSeenAt"=now(), "expiresAt"=${expiresAt} WHERE "profileId"=${identity.perfilId}
      AND "userId"=${identity.id} AND "sessionKey"=${identity.sessionKey}::uuid AND "expiresAt">now()`;
  if (!renewed) return false;
  setMobileCookie(response, identity.id, identity.perfilId, identity.sessionKey, expiresAt);
  return true;
}

export async function endCrmInternalMobileSession(response: NextResponse) {
  const token = await mobileToken();
  if (token) await prisma.$executeRaw`DELETE FROM crm_internal_mobile_sessions
    WHERE "profileId"=${token.profileId} AND "userId"=${token.userId} AND "sessionKey"=${token.sessionKey}::uuid`;
  response.cookies.set(CRM_INTERNAL_MOBILE_COOKIE_NAME, "", { ...getCrmInternalMobileCookieOptions(), maxAge: 0 });
}
