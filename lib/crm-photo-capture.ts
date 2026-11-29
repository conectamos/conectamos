import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { CrmError, crmUuid } from "./crm-core";
import { readCrmGroupsConfig } from "./crm-groups-meta";
import { isCrmGroupId } from "./crm-groups-types";
import { validateMetaAttentionMedia } from "./crm-meta";
import { assertTeamMember, currentActor, loadConversation, type CrmDatabase, type CrmDb } from "./crm-storage";
import type { CrmActor } from "./crm-types";
import { CRM_CAPTURE_MAX_BYTES, CRM_CAPTURE_MAX_PHOTOS, type CrmCapturedPhoto, type CrmPhotoTarget } from "./crm-photo-capture-types";

type CaptureRow = {
  id: string; targetKind: CrmPhotoTarget["kind"]; targetId: string; targetScope: string; actorKey: string;
  userId: number; profileId: number | null; sedeId: number; central: boolean; sessionHash: string;
  uploadUntil: Date | string; retainUntil: Date | string;
};
type PhotoRow = { id: string; mimeType: CrmCapturedPhoto["mimeType"]; createdAt: Date | string; size: number };
const uploadWindow = 10 * 60_000;
const photoRetention = 24 * 60 * 60_000;
const txOptions = { isolationLevel: "ReadCommitted" as const, timeout: 15_000, maxWait: 10_000 };
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const iso = (value: Date | string) => new Date(value).toISOString();

export function parseCrmPhotoTarget(kind: unknown, targetId: unknown): CrmPhotoTarget {
  if (kind === "conversation") return { kind, targetId: crmUuid(targetId) };
  if (kind === "group" && isCrmGroupId(targetId)) return { kind, targetId };
  throw new CrmError("Selecciona un chat válido para tomar las fotos.");
}

export function captureToken(authorization: string | null): string {
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/);
  if (!match) throw new CrmError("El enlace de la cámara no es válido.", 403, "CAPTURE_LINK_INVALID");
  return match[1];
}

async function targetScope(tx: CrmDb, actor: CrmActor, target: CrmPhotoTarget): Promise<string> {
  if (target.kind === "conversation") {
    const record = await loadConversation(tx, actor, target.targetId, true);
    if (record.status === "closed") throw new CrmError("Reabre la conversación para adjuntar fotos.", 409, "CAPTURE_CHAT_CLOSED");
    return record.scope;
  }
  await assertTeamMember(tx, actor);
  const scope = readCrmGroupsConfig()?.scope;
  if (scope?.groupId !== target.targetId) throw new CrmError("El grupo ya no está disponible.", 403, "CAPTURE_GROUP_UNAVAILABLE");
  const [group] = await tx.$queryRawUnsafe<{ status: string }[]>(`SELECT status FROM "CrmGroup"
    WHERE "wabaId"=$1 AND "phoneNumberId"=$2 AND "groupId"=$3 FOR SHARE`, scope.wabaId, scope.phoneNumberId, scope.groupId);
  if (group && group.status !== "active") throw new CrmError("El grupo no admite fotos en este momento.", 409, "CAPTURE_GROUP_CLOSED");
  return `${scope.wabaId}:${scope.phoneNumberId}`;
}

function expired(capture: CaptureRow, at: Date) {
  if (new Date(capture.uploadUntil).getTime() <= at.getTime()) {
    throw new CrmError("El código QR venció. Genera otro en el CRM.", 410, "CAPTURE_LINK_EXPIRED");
  }
}

async function verifyUpload(tx: CrmDb, token: string, now: () => Date, lock = false): Promise<CaptureRow> {
  const [capture] = await tx.$queryRawUnsafe<CaptureRow[]>(`SELECT * FROM "CrmPhotoCapture" WHERE "tokenHash"=$1`, hash(token));
  if (!capture) throw new CrmError("El enlace de la cámara no es válido.", 403, "CAPTURE_LINK_INVALID");
  expired(capture, now());
  const [profile] = capture.profileId === null
    ? await tx.$queryRawUnsafe<{ key: string | null }[]>(`SELECT "activeSessionKey" AS key FROM "Usuario" WHERE id=$1`, capture.userId)
    : await tx.$queryRawUnsafe<{ key: string | null }[]>(`SELECT "activeSessionKey" AS key FROM "PerfilVendedor" WHERE id=$1`, capture.profileId);
  if (!profile?.key || hash(profile.key) !== capture.sessionHash) {
    throw new CrmError("La sesión que abrió la cámara ya no está activa.", 403, "CAPTURE_SESSION_EXPIRED");
  }
  const actor: CrmActor = { key: capture.actorKey, userId: capture.userId, profileId: capture.profileId, sedeId: capture.sedeId,
    central: capture.central, sessionKey: profile.key, name: "" };
  await currentActor(tx, actor, now());
  let scope: string;
  try { scope = await targetScope(tx, actor, { kind: capture.targetKind, targetId: capture.targetId }); }
  catch (error) {
    if (error instanceof CrmError && error.status === 404) throw new CrmError("El enlace ya no corresponde al chat.", 403, "CAPTURE_SCOPE_CHANGED");
    throw error;
  }
  if (scope !== capture.targetScope) throw new CrmError("El enlace ya no corresponde al chat.", 403, "CAPTURE_SCOPE_CHANGED");
  if (!lock) return capture;
  const [current] = await tx.$queryRawUnsafe<CaptureRow[]>(`SELECT * FROM "CrmPhotoCapture" WHERE id=$1::uuid FOR UPDATE`, capture.id);
  if (!current) throw new CrmError("El enlace de la cámara venció.", 410, "CAPTURE_LINK_EXPIRED");
  expired(current, now());
  return current;
}

export function createCrmPhotoCaptureStore(database: CrmDatabase = prisma, now = () => new Date()) {
  return {
    async create(actor: CrmActor, target: CrmPhotoTarget) {
      const token = randomBytes(32).toString("base64url"),captureId=randomUUID();
      return database.$transaction(async tx => {
        const at = now();
        await currentActor(tx, actor, at);
        const scope = await targetScope(tx, actor, target);
        const uploadUntil = new Date(at.getTime() + uploadWindow), retainUntil = new Date(at.getTime() + photoRetention);
        await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text,0))`, `conectamos:captura:${actor.key}:${target.kind}:${scope}:${target.targetId}`);
        await tx.$queryRawUnsafe(`DELETE FROM "CrmPhotoCapture" WHERE id IN
          (SELECT id FROM "CrmPhotoCapture" WHERE "retainUntil" <= $1::timestamptz ORDER BY "retainUntil" LIMIT 40) RETURNING id`, at);
        await tx.$queryRawUnsafe(`UPDATE "CrmPhotoCapture" SET "uploadUntil"=$5::timestamptz
          WHERE "actorKey"=$1 AND "targetKind"=$2 AND "targetId"=$3 AND "targetScope"=$4 AND "uploadUntil">$5::timestamptz RETURNING id`,
          actor.key, target.kind, target.targetId, scope, at);
        await tx.$queryRawUnsafe(`INSERT INTO "CrmPhotoCapture" (id,"targetKind","targetId","targetScope","actorKey","userId","profileId","sedeId",central,
          "sessionHash","tokenHash","uploadUntil","retainUntil","createdAt")
          VALUES($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$13::timestamptz,$14::timestamptz) RETURNING id`,
          captureId, target.kind, target.targetId, scope, actor.key, actor.userId, actor.profileId, actor.sedeId, actor.central,
          hash(actor.sessionKey), hash(token), uploadUntil, retainUntil, at);
        return { captureId, token, uploadUntil: iso(uploadUntil) };
      }, txOptions);
    },

    async authorizeUpload(token: string) {
      await database.$transaction(tx => verifyUpload(tx, token, now), txOptions);
    },

    async upload(token: string, requestId: string, file: { bytes: Uint8Array; mimeType: string }) {
      if (!file.bytes.byteLength || file.bytes.byteLength > CRM_CAPTURE_MAX_BYTES) throw new CrmError("La foto admite hasta 5 MB.", 413, "CAPTURE_TOO_LARGE");
      if (file.mimeType !== "image/jpeg" && file.mimeType !== "image/png") throw new CrmError("Solo se admiten fotos JPG o PNG.", 415, "CAPTURE_IMAGE_REQUIRED");
      validateMetaAttentionMedia({ bytes: file.bytes, mimeType: file.mimeType, kind: "image" });
      const fingerprint = createHash("sha256").update(file.mimeType).update("\0").update(file.bytes).digest("hex");
      const attempt = crmUuid(requestId);
      return database.$transaction(async tx => {
        const capture = await verifyUpload(tx, token, now, true);
        const [state] = await tx.$queryRawUnsafe<{ count: number; prior: string | null }[]>(`SELECT count(*)::integer AS count,
          max(fingerprint) FILTER (WHERE "requestId"=$2::uuid) AS prior FROM "CrmCapturedPhoto" WHERE "captureId"=$1::uuid`, capture.id, attempt);
        if (state.prior) {
          if (state.prior !== fingerprint) throw new CrmError("Ya se guardó otra foto con este intento.", 409, "CAPTURE_REQUEST_CONFLICT");
          return { count: state.count };
        }
        if (state.count >= CRM_CAPTURE_MAX_PHOTOS) throw new CrmError("Este código QR ya recibió seis fotos.", 409, "CAPTURE_LIMIT_REACHED");
        await tx.$queryRawUnsafe(`INSERT INTO "CrmCapturedPhoto" (id,"captureId","requestId",fingerprint,"mimeType",bytes,"createdAt")
          VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::bytea,$7::timestamptz) RETURNING id`,
          randomUUID(), capture.id, attempt, fingerprint, file.mimeType, Buffer.from(file.bytes), now());
        return { count: state.count + 1 };
      }, txOptions);
    },

    async list(actor: CrmActor, target: CrmPhotoTarget, rawCaptureId?: string): Promise<CrmCapturedPhoto[]> {
      const captureId=rawCaptureId===undefined?undefined:crmUuid(rawCaptureId);
      return database.$transaction(async tx => {
        const at = now();
        await currentActor(tx, actor, at);
        const scope = await targetScope(tx, actor, target);
        const rows = await tx.$queryRawUnsafe<PhotoRow[]>(`SELECT p.id,p."mimeType",p."createdAt",octet_length(p.bytes) AS size
          FROM "CrmCapturedPhoto" p JOIN "CrmPhotoCapture" c ON c.id=p."captureId"
          WHERE c."actorKey"=$1 AND c."targetKind"=$2 AND c."targetId"=$3 AND c."targetScope"=$4 AND c."retainUntil">$5::timestamptz ${captureId?'AND c.id=$6::uuid':''}
          ORDER BY p."createdAt" DESC,p.id DESC LIMIT 24`, actor.key, target.kind, target.targetId, scope, at,...(captureId?[captureId]:[]));
        return rows.map(row => ({ ...row, createdAt: iso(row.createdAt) }));
      }, txOptions);
    },

    async photo(actor: CrmActor, photoId: string) {
      return database.$transaction(async tx => {
        const at = now();
        await currentActor(tx, actor, at);
        const [capture] = await tx.$queryRawUnsafe<CaptureRow[]>(`SELECT c.* FROM "CrmPhotoCapture" c JOIN "CrmCapturedPhoto" p ON p."captureId"=c.id
          WHERE p.id=$1::uuid AND c."actorKey"=$2 AND c."retainUntil">$3::timestamptz`, crmUuid(photoId), actor.key, at);
        if (!capture) throw new CrmError("Foto no disponible.", 404, "CAPTURE_PHOTO_NOT_FOUND");
        const scope = await targetScope(tx, actor, { kind: capture.targetKind, targetId: capture.targetId });
        if (scope !== capture.targetScope) throw new CrmError("Foto no disponible.", 404, "CAPTURE_PHOTO_NOT_FOUND");
        const [photo] = await tx.$queryRawUnsafe<{ bytes: Uint8Array; mimeType: CrmCapturedPhoto["mimeType"] }[]>(`SELECT bytes,"mimeType" FROM "CrmCapturedPhoto"
          WHERE id=$1::uuid AND "captureId"=$2::uuid`, photoId, capture.id);
        if (!photo) throw new CrmError("Foto no disponible.", 404, "CAPTURE_PHOTO_NOT_FOUND");
        return photo;
      }, txOptions);
    },
  };
}

export const crmPhotoCapture = createCrmPhotoCaptureStore();
