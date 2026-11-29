import type { CrmDeliveryStatus } from "./crm-types";

/** Group IDs are opaque. Reject path metacharacters that could escape one Graph segment. */
export function isCrmGroupId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._~:+/=@-]{1,512}$/.test(value) && value !== "." && value !== "..";
}

export type CrmGroupScope = { wabaId: string; phoneNumberId: string; groupId: string; name: string };
export type CrmGroupAttachment = { kind: "image" | "audio"; mimeType: string; fileName: string | null; url: string };
/** Server-only attachment input. HTTP derives every field from the uploaded file. */
export type CrmGroupAttachmentInput = { kind: "image" | "audio"; mimeType: string; fileName: string | null; bytes: Uint8Array; sha256: string; size: number };

export type CrmGroupMessage = {
  id: string;
  direction: "inbound" | "outbound";
  author: string;
  text: string;
  sentAt: string;
  deliveryStatus: CrmDeliveryStatus;
  attachment?: CrmGroupAttachment;
};

export type CrmGroupInbox = {
  configured: boolean;
  group: { id: string; name: string; canSend: boolean; canAudio: boolean; reason: string | null } | null;
  messages: CrmGroupMessage[];
  hasMore: boolean;
};

export type CrmGroupEvents = {
  scope: CrmGroupScope;
  messages: { wamid: string; author: string; participantId: string; text: string; sentAt: string }[];
  statuses: { wamid: string; status: "sent" | "delivered" | "read" | "failed"; sentAt: string; reference: string | null }[];
  availability: { status: "active" | "suspended" | "deleted"; sentAt: string }[];
};

export type CrmGroupSendResult = { status: "accepted"; wamid: string } | { status: "failed" | "uncertain" };
export type CrmGroupAttempt = { message: CrmGroupMessage | null; canResume: boolean; canCancel: boolean; cancelled?: boolean };
