export const CRM_STAGES = {
  nuevo_cliente: "Nuevo cliente", en_atencion: "En atención", en_estudio_credito: "En estudio de crédito",
  credito_aprobado: "Crédito aprobado", venta_realizada: "Venta realizada", seguimiento_pendiente: "Seguimiento pendiente",
  venta_no_concretada: "Venta no concretada",
} as const;
export type CrmStage = keyof typeof CRM_STAGES;
export type CrmStatus = "pending" | "open" | "closed";
export type CrmActor = { userId: number; profileId: number | null; key: string; name: string; central: boolean; sedeId: number; sessionKey: string };
export type CrmPublicActor = Omit<CrmActor, "sessionKey">;
export type CrmConversation = {
  id: string; contactId: string; phone: string | null; name: string; customName: string | null; status: CrmStatus; stage: CrmStage;
  channel: "whatsapp"; assigneeProfileId: number | null; assigneeName: string | null; sedeId: number | null;
  version: number; lastInboundAt: string | null; waitingSince: string | null; lastContactAt: string | null;
  createdAt: string; updatedAt: string; preview: string | null; tags: string[];
  /** Personal CRM read state; independent of WhatsApp delivery and response time. */
  unreadCount?: number;
};
export type CrmDeliveryStatus = "queued" | "sending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "uncertain";
export type CrmMediaKind = "image" | "audio" | "video" | "document" | "sticker";
export type CrmMessage = {
  id: string; direction: "inbound" | "outbound"; text: string; author: string | null; sentAt: string;
  deliveryStatus: CrmDeliveryStatus; deliveryError: string | null; canReplyTo: boolean;
  replyTo?: { id: string | null; text: string; author: string | null; attachment?: {kind:CrmMediaKind;fileName:string|null} };
  attachment?: { id: string; kind: CrmMediaKind; url: string; mimeType: string; fileName: string | null };
};
export type CrmNote = { id: string; text: string; author: string; createdAt: string };
export type CrmTask = { id: string; title: string; dueAt: string | null; completedAt: string | null; author: string };
export type CrmQuickReply = { id: string; title: string; text: string; approvedBy: string; approvedAt: string };
export type CrmAdvisor = {
  profileId: number; key: string; name: string; active: boolean; enabled: boolean; available: boolean; online: boolean;
  sedeIds: number[]; assigned: number; attended: number; sales: number; conversion: number; averageResponseSeconds: number | null;
  /** Assigned conversations outside the closed section and those still awaiting a reply. */
  activeAssigned: number; unansweredAssigned: number;
  conversionWindowDays: number;
};
export type CrmAdvisorCandidate = { profileId: number; name: string; sedeIds: number[] };
export type CrmAssignmentMode = "manual" | "automatic";
export type CrmAssignmentPolicy = { mode: CrmAssignmentMode; version: number; updatedAt: string };
export type CrmAssignmentPolicyInput = { mode: CrmAssignmentMode; version: number; requestId: string };
export type CrmTagOption = { id: number; name: string };
export type CrmFilters = { search: string; filter: "all" | "mine" | "pending" | "open" | "closed" | "unassigned" | "unanswered" | "unread" | "attended";
  page: number; assigneeProfileId?: number; stage?: CrmStage; tag?: string; section?: "active" | "closed" };
export type CrmInbox = { schemaReady: boolean; conversations: CrmConversation[]; total: number; page: number; pageSize: number;
  assignmentPolicy?: CrmAssignmentPolicy;
  /** Stage-filter matches in the other inbox section; never mixed into this page. */
  otherSection?: {section:"active"|"closed";total:number} | null;
  metrics: { pending: number; open: number; closed: number; mine: number; unassigned: number; activeUnassigned: number; unanswered: number; unread?: number; attended: number; sales: number; conversion: number };
  team: CrmAdvisor[]; advisorCandidates: CrmAdvisorCandidate[]; tagOptions: CrmTagOption[]; tagOptionsError: string | null; quickReplies: CrmQuickReply[]; actor: CrmPublicActor };
export type CrmBoardColumn = { stage: CrmStage; title: string; conversations: CrmConversation[]; total: number; page: number; pageSize: number };
export type CrmBoard = { schemaReady: boolean; columns: CrmBoardColumn[]; totals: Record<CrmStage,number>; totalAll: number; pageSize: number; actor: CrmPublicActor };
export type CrmDetail = { conversation: CrmConversation; messages: CrmMessage[]; notes: CrmNote[]; tasks: CrmTask[];
  /** First observed signed ad reference. No inferred campaign, platform or conversion. */
  adReferral?: { adId: string; headline: string | null } | null;
  permissions: { manage: boolean; assign: boolean; canSend: boolean; canDelete: boolean }; messaging: { canReply: boolean; windowExpiresAt: string | null; reason: string | null };
  historyTruncated: boolean; notesTruncated: boolean; tasksTruncated: boolean;
  /** Exact inbound boundary from this response, never a caller-provided timestamp. */
  readThrough?: string | null;
  /** A deliberate human action; never an automatic provider send. */
  welcome?: {text:string} | null };
export type CrmDeleteInput = { version: number; requestId: string; confirmation: 'ELIMINAR' };
export type CrmMutation = { action: "assign" | "status" | "stage" | "rename" | "note" | "tags" | "task" | "complete_task";
  version: number; requestId: string; profileId?: number | null; status?: CrmStatus; stage?: CrmStage;
  text?: string; name?: string | null; tags?: string[]; dueAt?: string | null; taskId?: string };
export type CrmReplyAttachment = { kind: CrmMediaKind; mimeType: string; fileName: string | null; bytes: Uint8Array; sha256: string; size: number;
  /** Server-only durable dependency for media types without a caption. Never accept from HTTP. */
  signatureRequestId?: string };
export type CrmReplyInput = { requestId: string; version: number; text: string; attachment?: CrmReplyAttachment; replyToMessageId?: string;
  template?: import("./crm-meta-templates").MetaTemplateSnapshot };
/** Server-only durable send record. Never serialize its bytes or lease/session tokens to the UI. */
export type CrmReply = { id: string; conversationId: string; requestId: string; actorKey: string; authorName: string;
  messageId: string;
  conversationVersion: number; phoneNumberId: string; wabaId: string; contactId: string; text: string;
  attachment: CrmReplyAttachment | null; uploadedMediaId: string | null; replyToWamid: string | null;
  template: import("./crm-meta-templates").MetaTemplateSnapshot | null;
  status: CrmDeliveryStatus; leaseToken: string | null; leaseUntil: Date | string | null; sendStartedAt: Date | string | null;
  acceptedAt: Date | string | null; createdAt: Date | string; updatedAt: Date | string; wamid: string | null;
  errorCode: string | null; attempts: number; userId: number; profileId: number | null; fingerprint: string; canStartNew?: boolean };
