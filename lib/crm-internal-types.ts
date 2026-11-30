import type { CrmInternalStickerId } from "./crm-internal-stickers";

export const CRM_INTERNAL_ROLE_LABELS = {
  admin: "Administrador",
  auditor: "Auditor",
  warehouse: "Bodega",
  billing: "Facturador",
  supervisor: "Supervisor de tienda",
  seller: "Vendedor",
  support: "Apoyo operativo",
} as const;

export type CrmInternalRole = keyof typeof CRM_INTERNAL_ROLE_LABELS;

export type CrmInternalActor = {
  profileId: number;
  name: string;
  role: CrmInternalRole;
};

export const CRM_INTERNAL_FILE_LIMITS = {
  image: 5 * 1024 * 1024,
  audio: 9 * 1024 * 1024,
  video: 9 * 1024 * 1024,
  document: 9 * 1024 * 1024,
} as const;

export type CrmInternalFileKind = keyof typeof CRM_INTERNAL_FILE_LIMITS;

const fileFormats: Record<string, { kind: CrmInternalFileKind; extensions: string[] }> = {
  "image/jpeg": { kind: "image", extensions: ["jpg", "jpeg"] },
  "image/png": { kind: "image", extensions: ["png"] },
  "image/webp": { kind: "image", extensions: ["webp"] },
  "image/gif": { kind: "image", extensions: ["gif"] },
  "audio/mpeg": { kind: "audio", extensions: ["mp3"] },
  "audio/mp4": { kind: "audio", extensions: ["m4a", "mp4"] },
  "audio/aac": { kind: "audio", extensions: ["aac"] },
  "audio/wav": { kind: "audio", extensions: ["wav"] },
  "audio/ogg": { kind: "audio", extensions: ["ogg", "oga", "opus"] },
  "audio/webm": { kind: "audio", extensions: ["webm"] },
  "video/mp4": { kind: "video", extensions: ["mp4", "m4v"] },
  "video/webm": { kind: "video", extensions: ["webm"] },
  "video/quicktime": { kind: "video", extensions: ["mov"] },
  "application/pdf": { kind: "document", extensions: ["pdf"] },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { kind: "document", extensions: ["docx"] },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { kind: "document", extensions: ["xlsx"] },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { kind: "document", extensions: ["pptx"] },
  "text/plain": { kind: "document", extensions: ["txt"] },
  "text/csv": { kind: "document", extensions: ["csv"] },
};

const fileMimeAliases: Record<string, string> = {
  "application/ogg": "audio/ogg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav",
  "audio/x-m4a": "audio/mp4", "video/x-m4v": "video/mp4", "application/csv": "text/csv",
};

export const CRM_INTERNAL_FILE_ACCEPT = [...new Set(Object.values(fileFormats)
  .flatMap(({ extensions }) => extensions.map(extension => `.${extension}`)))].join(",");

type CrmInternalFileInput = Pick<File, "size" | "name" | "type">;

export type CrmInternalFileMetadata = {
  kind: CrmInternalFileKind;
  name: string;
  mimeType: string;
  size: number;
};

export function inspectCrmInternalFile(file: CrmInternalFileInput): CrmInternalFileMetadata | { error: string; status: number } {
  const name = file.name.normalize("NFC").trim();
  const extension = /\.([a-z\d]+)$/i.exec(name)?.[1].toLowerCase();
  if (!extension || name.length > 180 || /[/\\\p{Cc}\p{Cf}\p{Cs}]/u.test(name)) {
    return { error: "El nombre del archivo no es válido.", status: 400 };
  }
  const declared = file.type.split(";")[0].trim().toLowerCase();
  const mimeType = !declared || ["application/octet-stream", "application/x-zip-compressed"].includes(declared)
    ? [...Object.keys(fileFormats)].reverse().find(mime => fileFormats[mime].extensions.includes(extension))
    : declared === "text/plain" && extension === "csv" ? "text/csv" : fileMimeAliases[declared] ?? declared;
  const format = mimeType && Object.hasOwn(fileFormats, mimeType) ? fileFormats[mimeType] : undefined;
  if (!mimeType || !format?.extensions.includes(extension)) {
    return { error: "El formato o la extensión del archivo no está admitido.", status: 415 };
  }
  const max = CRM_INTERNAL_FILE_LIMITS[format.kind];
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > max) {
    return { error: `El archivo está vacío o supera ${max / (1024 * 1024)} MB.`, status: 413 };
  }
  return { kind: format.kind, name, mimeType, size: file.size };
}

export function validateCrmInternalFile(file: CrmInternalFileInput): string | null {
  const result = inspectCrmInternalFile(file);
  return "error" in result ? result.error : null;
}

export type CrmInternalAttachment = (CrmInternalFileMetadata & { url: string })
  | { kind: "sticker"; stickerId: CrmInternalStickerId };

export type CrmInternalMessage = {
  id: string;
  senderId: number;
  text: string;
  createdAt: string;
  readAt: string | null;
  attachment?: CrmInternalAttachment;
};

export type CrmInternalPeer = {
  id: number;
  name: string;
  role: CrmInternalRole;
  sites: string[];
  unreadCount: number;
  lastMessage: Pick<CrmInternalMessage, "text" | "createdAt"> | null;
};

export type CrmInternalDetail = {
  messages: CrmInternalMessage[];
  nextCursor: string | null;
};

export const CRM_INTERNAL_SEARCH_MAX_LENGTH = 120;

export type CrmInternalHistory = CrmInternalDetail & {
  newerCursor: string | null;
};
