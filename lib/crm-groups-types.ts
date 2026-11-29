import type { CrmDeliveryStatus } from "./crm-types";

/** Group IDs are opaque. Reject path metacharacters that could escape one Graph segment. */
export function isCrmGroupId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._~:+/=@-]{1,512}$/.test(value) && value !== "." && value !== "..";
}

export type CrmGroupScope = { wabaId: string; phoneNumberId: string; groupId: string; name: string };

export type CrmGroupMessage = {
  id: string;
  direction: "inbound" | "outbound";
  author: string;
  text: string;
  sentAt: string;
  deliveryStatus: CrmDeliveryStatus;
};

export type CrmGroupInbox = {
  configured: boolean;
  group: { id: string; name: string; canSend: boolean; reason: string | null } | null;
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
