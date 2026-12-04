import type { MarketingMetaSnapshot } from "./marketing-meta";

export const MARKETING_WHATSAPP = "+573142641769";
export const MARKETING_DAILY_LIMIT_COP = 50_000;

export type MarketingDraftInput = {
  name: string;
  mainText: string;
  headline: string;
  description: string;
  whatsappMessage: string;
  dailyBudgetCop: number;
  days: number;
  city: string;
  department: string;
};

export type MarketingDraft = MarketingDraftInput & {
  id: string;
  status: "draft";
  mediaId: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type MarketingRules = {
  windowDays: number;
  minSpendCop: number;
  minConversations: number;
  maxCostPerConversationCop: number;
  maxDataAgeMinutes: number;
};

export const MARKETING_DEFAULT_RULES: MarketingRules = {
  windowDays: 3,
  minSpendCop: 50_000,
  minConversations: 10,
  maxCostPerConversationCop: 3_000,
  maxDataAgeMinutes: 120,
};

export const IPHONE_TOLIMA_DRAFT: MarketingDraftInput = {
  name: "CONECTAMOS | IPHONE A CRÉDITO | TOLIMA",
  mainText: "Estrena tu iPhone a crédito en Ibagué. Consulta las referencias disponibles y el valor de la cuota inicial. Sujeto a estudio de crédito, disponibilidad y condiciones de financiación.",
  headline: "Estrena tu iPhone a crédito",
  description: "Con cuota inicial. Consulta las referencias disponibles.",
  whatsappMessage: "Hola, estoy interesado en adquirir un iPhone a crédito. Quiero conocer las referencias disponibles y el valor de la cuota inicial.",
  dailyBudgetCop: 50_000,
  days: 7,
  city: "Ibagué",
  department: "Tolima",
};

export type MarketingCapabilities = {
  canDraft: boolean;
  canSync: boolean;
  canManageRules: boolean;
  canAnalyze: boolean;
  canManageAccess: boolean;
};

export type MarketingRange = { since: string; until: string };
export type MarketingIntegration = {
  status: "not_configured" | "awaiting_sync" | "ready" | "error";
  configured: boolean;
  accountId: string | null;
  message: string;
  lastSyncedAt: string | null;
  aiConfigured: boolean;
  stateChangeConfigured: boolean;
};

export type MarketingDecision = {
  adId: string;
  name: string;
  outcome: "within_limit" | "insufficient" | "stale" | "review" | "would_pause";
  reason: string;
  spendCop: number | null;
  conversations: number | null;
  costPerConversationCop: number | null;
};

export type MarketingAuditEntry = { id: string; actor: string; action: string; createdAt: string };
export type MarketingAnalysis = { id: string; question: string; answer: string; createdAt: string; range: MarketingRange };
export type MarketingGrant = Omit<MarketingCapabilities, "canManageAccess"> & {
  userId: number;
  profileId: number | null;
  name: string;
};

export type MarketingOverview = {
  actor: { name: string };
  capabilities: MarketingCapabilities;
  schemaReady: boolean;
  range: MarketingRange;
  dailyLimitCop: number;
  integration: MarketingIntegration;
  snapshot: MarketingMetaSnapshot | null;
  commercial: { attributedConversations: number | null };
  drafts: MarketingDraft[];
  rules: MarketingRules;
  simulation: { auditedAt: string; decisions: MarketingDecision[] } | null;
  analyses: MarketingAnalysis[];
  audit: MarketingAuditEntry[];
  grants: MarketingGrant[];
};
