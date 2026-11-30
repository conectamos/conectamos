import { CrmError } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { getCrmInternalMobileSession } from "@/lib/crm-internal-access";
import { internalPushEnabled, internalPushPublicKey, internalPushSubscription, setInternalPush } from "@/lib/crm-internal-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function actorFor(request: Request) {
  const actor = await getCrmInternalMobileSession();
  if (request.headers.get("x-crm-internal-profile") !== String(actor.profileId)) {
    throw new CrmError("Tu perfil ha cambiado. Vuelve a abrir Mensajes internos.", 403, "PROFILE_CHANGED");
  }
  return actor;
}

export async function GET(request: Request) {
  try {
    const actor = await actorFor(request);
    const publicKey = internalPushPublicKey();
    return crmJson({ publicKey, enabled: publicKey !== null && await internalPushEnabled(actor) });
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await actorFor(request);
    const body = await readCrmJson(request);
    if (Object.keys(body).length !== 1) throw new CrmError("Solicitud de avisos inválida.");
    await setInternalPush(actor, internalPushSubscription(body.subscription));
    return crmJson({ ok: true });
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    assertCrmOrigin(request);
    await setInternalPush(await actorFor(request), null);
    return crmJson({ ok: true });
  } catch (error) {
    return crmHttpError(error);
  }
}
