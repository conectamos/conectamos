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
