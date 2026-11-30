import "server-only";

import webpush from "web-push";
import { esPerfilBodega, esRolBodega, esSedeBodegaPrincipal } from "@/lib/access-control";
import prisma from "@/lib/prisma";
import { CrmError } from "./crm-core";
import { crmInternalRole, type CrmInternalSession } from "./crm-internal-access";

type Subscription = { endpoint: string; p256dh: string; auth: string };

function pushConfig() {
  const { WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY, WEB_PUSH_SUBJECT } = process.env;
  const publicKey = WEB_PUSH_PUBLIC_KEY?.trim() ?? "";
  const privateKey = WEB_PUSH_PRIVATE_KEY?.trim() ?? "";
  const subject = WEB_PUSH_SUBJECT?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(privateKey) || !/^(mailto:|https:\/\/).+/i.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

export function internalPushPublicKey() {
  return pushConfig()?.publicKey ?? null;
}

function invalidSubscription() {
  return new CrmError("La suscripción de avisos del dispositivo no es válida.");
}

export function internalPushSubscription(value: unknown): Subscription {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidSubscription();
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || endpoint.length > 4096) throw invalidSubscription();
  let url: URL;
  try { url = new URL(endpoint); } catch { throw invalidSubscription(); }
  // Only browser push services may receive an outbound connection from CONECTAMOS.
  const host = url.hostname;
  const pushService = host === "fcm.googleapis.com" && (url.pathname.startsWith("/fcm/send/") || url.pathname.startsWith("/wp/"))
    || host === "updates.push.services.mozilla.com" && url.pathname.startsWith("/wpush/")
    || host.endsWith(".push.apple.com")
    || host.endsWith(".notify.windows.com") && url.pathname.startsWith("/w/");
  if (!pushService || url.protocol !== "https:" || url.username || url.password || url.port || url.hash || url.href !== endpoint) throw invalidSubscription();
  const { p256dh, auth } = keys ?? {};
  if (typeof p256dh !== "string" || !/^B[A-Za-z0-9_-]{86}$/.test(p256dh)
    || typeof auth !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(auth)) throw invalidSubscription();
  return { endpoint, p256dh, auth };
}

export async function internalPushEnabled(actor: CrmInternalSession) {
  const rows = await prisma.$queryRaw<{ enabled: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM crm_internal_push_subscriptions WHERE "sessionKey"=${actor.sessionKey}::uuid) AS enabled`;
  return rows[0]?.enabled ?? false;
}

export async function setInternalPush(actor: CrmInternalSession, subscription: Subscription | null) {
  if (!subscription) {
    await prisma.$executeRaw`DELETE FROM crm_internal_push_subscriptions WHERE "sessionKey"=${actor.sessionKey}::uuid`;
    return;
  }
  if (!pushConfig()) throw new CrmError("Los avisos del celular todavía no están configurados.", 503, "PUSH_UNAVAILABLE");
  await prisma.$transaction(async tx => {
    const { endpoint, p256dh, auth } = subscription;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`conectamos:crm:internal-push:${endpoint}`}::text,0::bigint))`;
    // A re-enrollment in the same app can claim this endpoint only with the original subscription keys.
    await tx.$executeRaw`DELETE FROM crm_internal_push_subscriptions
      WHERE endpoint=${endpoint} AND "sessionKey"<>${actor.sessionKey}::uuid AND p256dh=${p256dh} AND auth=${auth}`;
    const registered = await tx.$executeRaw`INSERT INTO crm_internal_push_subscriptions ("sessionKey",endpoint,p256dh,auth)
      SELECT "sessionKey",${endpoint},${p256dh},${auth} FROM crm_internal_mobile_sessions
        WHERE "sessionKey"=${actor.sessionKey}::uuid AND "profileId"=${actor.profileId} AND "expiresAt">now()
      ON CONFLICT ("sessionKey") DO UPDATE SET endpoint=EXCLUDED.endpoint,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth`;
    if (registered !== 1) throw new CrmError("Vuelve a iniciar sesión en la app de mensajes.", 401);
  });
}

export async function deliverInternalPush(recipientId: number, messageId: string) {
  const vapidDetails = pushConfig();
  if (!vapidDetails) return;
  try {
    const [subscription] = await prisma.$queryRaw<(Subscription & {
      sessionKey: string; accountRole: string; profileType: string; siteName: string;
    })[]>`
      SELECT sub."sessionKey",sub.endpoint,sub.p256dh,sub.auth,
        r.nombre AS "accountRole",p.tipo::text AS "profileType",site.nombre AS "siteName"
      FROM crm_internal_push_subscriptions sub JOIN crm_internal_mobile_sessions session USING ("sessionKey")
      JOIN "Usuario" u ON u.id=session."userId" AND u.activo
      JOIN "Rol" r ON r.id=u."rolId"
      JOIN "PerfilVendedor" p ON p.id=session."profileId" AND p.activo AND p."eliminadoEn" IS NULL AND NOT p."debeCambiarPin"
      JOIN "Sede" site ON site.id=u."sedeId" AND site.activa AND site."eliminadoEn" IS NULL
      WHERE session."profileId"=${recipientId}
        AND session."expiresAt">now()
        AND session."credentialTag"=sha256(convert_to(jsonb_build_array(u."claveHash",p."pinHash")::text, 'UTF8'))
        AND (p.tipo::text IN ('ADMINISTRADOR','AUDITOR') OR EXISTS (
          SELECT 1 FROM "PerfilVendedorSede" membership
          WHERE membership."perfilVendedorId"=p.id AND membership."sedeId"=site.id
        ))
        AND EXISTS (SELECT 1 FROM "CrmInternalMessage" WHERE id=${messageId}::uuid AND "recipientId"=p.id AND "readAt" IS NULL)`;
    if (!subscription || !crmInternalRole(subscription.profileType)) return;
    const warehouseProfile = esPerfilBodega(subscription.profileType);
    if (esRolBodega(subscription.accountRole) && !warehouseProfile
      || warehouseProfile && !esSedeBodegaPrincipal(subscription.siteName)) return;
    const { endpoint, p256dh, auth, sessionKey } = subscription;
    try {
      await webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify({ messageId }), {
        vapidDetails, TTL: 300, urgency: "high", timeout: 6_000,
      });
    } catch (error) {
      const status = (error as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await prisma.$executeRaw`DELETE FROM crm_internal_push_subscriptions WHERE "sessionKey"=${sessionKey}::uuid AND endpoint=${endpoint}`;
      } else {
        console.warn("CRM: el servicio push no confirmó el aviso interno.", status ?? "");
      }
    }
  } catch {
    // Delivery is outside the send transaction. A push failure cannot revert the message.
    console.warn("CRM: no fue posible entregar el aviso interno.");
  }
}
