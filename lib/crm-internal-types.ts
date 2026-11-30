export type CrmInternalRole = "supervisor" | "seller";

export type CrmInternalActor = {
  profileId: number;
  name: string;
  role: CrmInternalRole;
};

export type CrmInternalMessage = {
  id: string;
  senderId: number;
  text: string;
  createdAt: string;
  readAt: string | null;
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
