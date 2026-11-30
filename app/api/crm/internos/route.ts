import { CrmError, crmText, crmUuid } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { getCrmInternalSession } from "@/lib/crm-internal-access";
import { crmInternalStore } from "@/lib/crm-internal-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function invalidInput() {
  return new CrmError("Solicitud inválida para mensajes internos.");
}

function peerId(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) throw invalidInput();
  return value;
}

async function sessionFor(request: Request) {
  const actor = await getCrmInternalSession();
  const expectedProfile = request.headers.get("x-crm-internal-profile");
  if (expectedProfile !== null && expectedProfile !== String(actor.profileId)) {
    throw new CrmError("Tu perfil ha cambiado. Vuelve a abrir Mensajes internos.", 403, "PROFILE_CHANGED");
  }
  return actor;
}

export async function GET(request: Request) {
  try {
    const actor = await sessionFor(request);
    const params = new URL(request.url).searchParams;
    for (const key of params.keys()) {
      if (!["peerId", "before", "summary"].includes(key) || params.getAll(key).length !== 1) throw invalidInput();
    }
    if (params.has("summary")) {
      if (params.size !== 1 || params.get("summary") !== "1") throw invalidInput();
      return crmJson(await crmInternalStore.summary(actor));
    }
    const target = params.get("peerId");
    if (target === null) {
      if (params.has("before")) throw invalidInput();
      return crmJson({ peers: await crmInternalStore.peers(actor) });
    }
    if (!/^[1-9]\d{0,9}$/.test(target)) throw invalidInput();
    const cursor = params.get("before");
    return crmJson(await crmInternalStore.detail(actor, peerId(Number(target)), cursor === null ? undefined : crmUuid(cursor)));
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await sessionFor(request);
    const body = await readCrmJson(request);
    if (Object.keys(body).some(key => !["peerId", "text", "requestId"].includes(key))) throw invalidInput();
    const message = await crmInternalStore.send(actor, peerId(body.peerId), crmText(body.text), crmUuid(body.requestId));
    return crmJson({ message });
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await sessionFor(request);
    const body = await readCrmJson(request);
    if (Object.keys(body).some(key => !["peerId", "throughId"].includes(key))) throw invalidInput();
    await crmInternalStore.markRead(actor, peerId(body.peerId), crmUuid(body.throughId));
    return crmJson({ ok: true });
  } catch (error) {
    return crmHttpError(error);
  }
}
