import "server-only";
import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { CrmError, crmText } from "./crm-core";
import { readCrmBody } from "./crm-http";
import { validateMetaAttentionMedia } from "./crm-meta";
import { assertTeamMember, currentActor, type CrmDatabase, type CrmDb } from "./crm-storage";
import type { CrmActor, CrmReplyAttachment } from "./crm-types";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ADDRESS = 220;
const MAX_INFO = 420;
const UNSAFE_FORMAT = /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

type InvitationImage = { imageBytes: Uint8Array; imageMimeType: string; imageSha256: string };
type InvitationFields = { direccion: string; informacion: string };
type InvitationMetadata = InvitationFields & Pick<InvitationImage, "imageSha256">;
type InvitationInput = { direccion: unknown; informacion: unknown; imagen?: { bytes: Uint8Array; mimeType: string } };
type InvitationProfile = InvitationFields & { imagenUrl: string };

export function parseCrmStoreInvitationSedeId(value: unknown): number {
  const id = typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : value;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > 2147483647) {
    throw new CrmError("Selecciona una sede válida.");
  }
  return id;
}

function invitationField(value: unknown, maximum: number, label: string) {
  if (typeof value !== "string") throw new CrmError(`Completa ${label}.`);
  const normalized = value.normalize("NFC").replace(UNSAFE_FORMAT, "").replace(/\r\n?/g, "\n").trim();
  try { return crmText(normalized, maximum); }
  catch { throw new CrmError(`Completa ${label} con un máximo de ${maximum} caracteres.`); }
}

function imageAttachment(sedeId: number, bytes: Uint8Array, mimeType: string): CrmReplyAttachment {
  if (mimeType !== "image/jpeg" && mimeType !== "image/png") throw new CrmError("La imagen de la sede debe ser JPG o PNG.", 415);
  const fileName = `sede-${sedeId}.${mimeType === "image/jpeg" ? "jpg" : "png"}`;
  const validated = validateMetaAttentionMedia({ bytes, mimeType, fileName, kind: "image" });
  return { ...validated, bytes, fileName, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function invitationProfile(sedeId: number, row: InvitationMetadata): InvitationProfile {
  return { direccion: row.direccion, informacion: row.informacion,
    imagenUrl: `/api/sedes/invitaciones/${sedeId}/imagen?v=${row.imageSha256}` };
}

async function requireInvitationManager(tx: CrmDb, actor: CrmActor, now: Date) {
  if (!actor.central || !["admin", "auditor"].includes(await currentActor(tx, actor, now))) {
    throw new CrmError("Solo Administración o Auditoría puede gestionar invitaciones de tienda.", 403, "FORBIDDEN");
  }
}

async function requireSede(tx: CrmDb, sedeId: number) {
  const [sede] = await tx.$queryRawUnsafe<{ id: number }[]>(`SELECT id FROM "Sede" WHERE id=$1 AND "eliminadoEn" IS NULL FOR SHARE`, sedeId);
  if (!sede) throw new CrmError("Sede no encontrada.", 404, "NOT_FOUND");
}

export async function readCrmStoreInvitationForm(request: Request): Promise<InvitationInput> {
  const contentType = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(contentType) || contentType.length > 250) {
    throw new CrmError("Envía los datos de la sede como formulario.", 415);
  }
  const raw = await readCrmBody(request, MAX_IMAGE_BYTES + 65_536);
  let form: FormData;
  try { form = await new Response(Buffer.from(raw), { headers: { "Content-Type": contentType } }).formData(); }
  catch { throw new CrmError("No se pudo leer el formulario de la sede."); }
  for (const key of form.keys()) {
    if (!["direccion", "informacion", "imagen"].includes(key) || form.getAll(key).length > 1) {
      throw new CrmError("El formulario contiene campos inválidos o repetidos.");
    }
  }
  const direccion = form.get("direccion"), informacion = form.get("informacion"), file = form.get("imagen");
  if (!file) return { direccion, informacion };
  if (typeof file === "string") throw new CrmError("Adjunta una imagen JPG o PNG válida.");
  if (file.size > MAX_IMAGE_BYTES) throw new CrmError("La imagen puede pesar hasta 5 MB.", 413);
  return { direccion, informacion, imagen: { bytes: new Uint8Array(await file.arrayBuffer()), mimeType: file.type } };
}

export async function getCrmStoreInvitationProfile(actor: CrmActor, sedeId: number, database: CrmDatabase = prisma, now = new Date()) {
  return database.$transaction(async tx => {
    await requireInvitationManager(tx, actor, now);
    await requireSede(tx, sedeId);
    const [row] = await tx.$queryRawUnsafe<InvitationMetadata[]>(`SELECT direccion,informacion,"imageSha256" FROM "CrmStoreInvitation" WHERE "sedeId"=$1`, sedeId);
    return row ? invitationProfile(sedeId, row) : null;
  });
}

export async function saveCrmStoreInvitationProfile(actor: CrmActor, sedeId: number, input: InvitationInput, database: CrmDatabase = prisma, now = new Date()) {
  return database.$transaction(async tx => {
    await requireInvitationManager(tx, actor, now);
    await requireSede(tx, sedeId);
    const direccion = invitationField(input.direccion, MAX_ADDRESS, "la dirección");
    const informacion = invitationField(input.informacion, MAX_INFO, "la información de la sede");
    const image = input.imagen ? imageAttachment(sedeId, input.imagen.bytes, input.imagen.mimeType) : null;
    const [row] = image ? await tx.$queryRawUnsafe<InvitationMetadata[]>(`
      INSERT INTO "CrmStoreInvitation" ("sedeId",direccion,informacion,"imageBytes","imageMimeType","imageSha256")
      VALUES ($1,$2,$3,$4::bytea,$5,$6)
      ON CONFLICT ("sedeId") DO UPDATE SET direccion=EXCLUDED.direccion,informacion=EXCLUDED.informacion,
        "imageBytes"=EXCLUDED."imageBytes","imageMimeType"=EXCLUDED."imageMimeType","imageSha256"=EXCLUDED."imageSha256","updatedAt"=now()
      RETURNING direccion,informacion,"imageSha256"`, sedeId, direccion, informacion, Buffer.from(image.bytes), image.mimeType, image.sha256)
      : await tx.$queryRawUnsafe<InvitationMetadata[]>(`
      UPDATE "CrmStoreInvitation" SET direccion=$2,informacion=$3,"updatedAt"=now() WHERE "sedeId"=$1
      RETURNING direccion,informacion,"imageSha256"`, sedeId, direccion, informacion);
    if (!row) throw new CrmError("Sube una imagen para guardar la ficha de esta sede.");
    return invitationProfile(sedeId, row);
  });
}

export async function getCrmStoreInvitationImage(actor: CrmActor, sedeId: number, database: CrmDatabase = prisma, now = new Date()) {
  return database.$transaction(async tx => {
    await requireInvitationManager(tx, actor, now);
    await requireSede(tx, sedeId);
    const [row] = await tx.$queryRawUnsafe<InvitationImage[]>(`SELECT "imageBytes","imageMimeType","imageSha256" FROM "CrmStoreInvitation" WHERE "sedeId"=$1`, sedeId);
    if (!row) throw new CrmError("La sede todavía no tiene una imagen guardada.", 404, "NOT_FOUND");
    return savedImage(sedeId, row);
  });
}

function savedImage(sedeId: number, row: InvitationImage) {
  const image = imageAttachment(sedeId, row.imageBytes, row.imageMimeType);
  if (image.sha256 !== row.imageSha256) throw new CrmError("La imagen guardada no coincide con su registro. Vuelve a guardarla en Sedes.", 409, "STORE_INVITATION_UNAVAILABLE");
  return image;
}

export async function listCrmStoreInvitations(actor: CrmActor, database: CrmDatabase = prisma, now = new Date()) {
  return database.$transaction(async tx => {
    await currentActor(tx, actor, now);
    await assertTeamMember(tx, actor);
    return tx.$queryRawUnsafe<{ id: number; nombre: string }[]>(`
      SELECT s.id,s.nombre FROM "Sede" s JOIN "CrmStoreInvitation" i ON i."sedeId"=s.id
      WHERE s.activa AND s."eliminadoEn" IS NULL ORDER BY s.nombre,s.id`);
  });
}

/** Internal send snapshot for an already authorized conversation. */
export async function loadCrmStoreInvitation(sedeId: number, database: CrmDb = prisma) {
  const [row] = await database.$queryRawUnsafe<(InvitationFields & InvitationImage & { nombre: string })[]>(`
    SELECT s.nombre,i.direccion,i.informacion,i."imageBytes",i."imageMimeType",i."imageSha256"
    FROM "Sede" s JOIN "CrmStoreInvitation" i ON i."sedeId"=s.id
    WHERE s.id=$1 AND s.activa AND s."eliminadoEn" IS NULL`, sedeId);
  if (!row) throw new CrmError("Esa sede ya no tiene una invitación disponible. Actualiza la lista de sedes.", 409, "STORE_INVITATION_UNAVAILABLE");
  const name = row.nombre.replace(UNSAFE_FORMAT, "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 155);
  return { text: `Te invitamos a visitar ${name}.\n\nDirección: ${row.direccion}\n\n${row.informacion}`, attachment: savedImage(sedeId, row) };
}
