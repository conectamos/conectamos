import { after } from "next/server";
import { CrmError, crmText, crmUuid } from "@/lib/crm-core";
import { assertCrmOrigin, crmHttpError, crmJson, readCrmJson } from "@/lib/crm-http";
import { getCrmInternalMobileSession, getCrmInternalSession } from "@/lib/crm-internal-access";
import { readCrmInternalUpload } from "@/lib/crm-internal-media";
import { deliverInternalPush } from "@/lib/crm-internal-push";
import { CRM_INTERNAL_STICKERS } from "@/lib/crm-internal-stickers";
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

function peerParam(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) throw invalidInput();
  return peerId(Number(value));
}

function assertProfile(actorId: number, expected: string) {
  if (expected !== String(actorId)) {
    throw new CrmError("Tu perfil ha cambiado. Vuelve a abrir Mensajes internos.", 403, "PROFILE_CHANGED");
  }
}

async function sessionFor(request: Request, mediaProfile: string | null = null, mediaScope: string | null = null) {
  const headerProfile = request.headers.get("x-crm-internal-profile");
  const scope = request.headers.get("x-crm-internal-scope") ?? mediaScope;
  if (scope !== null && scope !== "mobile") throw invalidInput();
  const actor = scope === "mobile" ? await getCrmInternalMobileSession() : await getCrmInternalSession();
  if (headerProfile !== null) assertProfile(actor.profileId, headerProfile);
  if (mediaProfile !== null) assertProfile(actor.profileId, mediaProfile);
  return actor;
}

async function attachmentResponse(request: Request, actor: Awaited<ReturnType<typeof sessionFor>>, id: string) {
  const { attachment, bytes, range } = await crmInternalStore.media(actor, id, request.headers.get("range"));
  const fileName = encodeURIComponent(attachment.name).replace(/[!'()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
  const disposition = attachment.kind === "document" ? "attachment" : "inline";
  const headers = new Headers({
    "Content-Type": attachment.mimeType,
    "Content-Disposition": `${disposition}; filename*=UTF-8''${fileName}`,
    "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin",
    "Accept-Ranges": "bytes",
  });
  if (bytes === null) {
    headers.set("Content-Range", `bytes */${attachment.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${attachment.size}`);
  headers.set("Content-Length", String(bytes.byteLength));
  return new Response(new Uint8Array(bytes), { status: range ? 206 : 200, headers });
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const media = params.has("media");
    const actor = await sessionFor(request, media ? params.get("profileId") : null, media ? params.get("scope") : null);
    for (const key of params.keys()) {
      if (!["peerId", "before", "after", "around", "summary", "media", "profileId", "scope"].includes(key)
        || params.getAll(key).length !== 1) throw invalidInput();
    }
    if (media) {
      const expectedProfile = params.get("profileId");
      if (params.size !== 2 + Number(params.has("scope")) || expectedProfile === null) throw invalidInput();
      return await attachmentResponse(request, actor, crmUuid(params.get("media")));
    }
    if (params.has("profileId") || params.has("scope")) throw invalidInput();
    if (params.has("summary")) {
      if (params.size !== 1 || params.get("summary") !== "1") throw invalidInput();
      return crmJson(await crmInternalStore.summary(actor));
    }
    const target = params.get("peerId");
    if (target === null) {
      if (params.size) throw invalidInput();
      return crmJson({ peers: await crmInternalStore.peers(actor) });
    }
    if (params.size > 2) throw invalidInput();
    const peer = peerParam(target);
    const around = params.get("around");
    if (around !== null) return crmJson(await crmInternalStore.around(actor, peer, crmUuid(around)));
    const after = params.get("after");
    if (after !== null) return crmJson(await crmInternalStore.newer(actor, peer, crmUuid(after)));
    const cursor = params.get("before");
    return crmJson(await crmInternalStore.detail(actor, peer, cursor === null ? undefined : crmUuid(cursor)));
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await sessionFor(request);
    if (request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      const body = await readCrmInternalUpload(request);
      const recipient = peerParam(body.peerId);
      const { message, inserted } = await crmInternalStore.sendWithStatus(actor, recipient, crmText(body.text, 4096, true), crmUuid(body.requestId), body.upload);
      if (inserted) after(() => deliverInternalPush(recipient, message.id));
      return crmJson({ message });
    }
    const body = await readCrmJson(request);
    if (Object.hasOwn(body, "search")) {
      if (typeof body.search !== "string" || Object.keys(body).some(key => !["peerId", "search", "before"].includes(key))) throw invalidInput();
      return crmJson(await crmInternalStore.search(actor, peerId(body.peerId), body.search,
        body.before === undefined ? undefined : crmUuid(body.before)));
    }
    if (Object.keys(body).some(key => !["peerId", "text", "requestId", "stickerId"].includes(key))) throw invalidInput();
    const sticker = body.stickerId !== undefined ? CRM_INTERNAL_STICKERS.find(item => item.id === body.stickerId) : undefined;
    if (body.stickerId !== undefined && !sticker) throw new CrmError("El sticker no está disponible.");
    const recipient = peerId(body.peerId);
    const { message, inserted } = await crmInternalStore.sendWithStatus(actor, recipient, crmText(body.text, 4096, Boolean(sticker)), crmUuid(body.requestId),
      sticker && { kind: "sticker", stickerId: sticker.id });
    if (inserted) after(() => deliverInternalPush(recipient, message.id));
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
