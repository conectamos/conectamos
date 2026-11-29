export const CRM_CAPTURE_MAX_BYTES = 5 * 1024 * 1024;
export const CRM_CAPTURE_MAX_PHOTOS = 6;
export type CrmPhotoTarget = { kind: "conversation" | "group"; targetId: string };
export type CrmCapturedPhoto = { id: string; mimeType: "image/jpeg" | "image/png"; createdAt: string; size: number };
export type CrmPhotoLink = { captureId: string; qrImage: string; uploadUntil: string };
