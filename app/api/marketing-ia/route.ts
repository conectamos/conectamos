import { CrmError, crmUuid } from "@/lib/crm-core";
import { assertCrmOrigin, crmJson, readCrmJson } from "@/lib/crm-http";
import { assertMarketingCapability, getMarketingAccess, MarketingError, type MarketingGrantPermissions } from "@/lib/marketing-access";
import { marketingAnalysisTopic } from "@/lib/marketing-ai";
import { parseMarketingDraft } from "@/lib/marketing-domain";
import { analyzeMarketing, marketingOverview, marketingRange, marketingTask, saveMarketingDraft, saveMarketingGrant, saveMarketingRules, simulateMarketing, syncMarketing } from "@/lib/marketing-store";
import { MARKETING_DAILY_LIMIT_COP, type MarketingRules } from "@/lib/marketing-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(error: unknown) {
  if (error instanceof MarketingError || error instanceof CrmError) return crmJson({ error: error.message }, error.status);
  return crmJson({ error: "No fue posible completar la operación de MARKETING IA." }, 500);
}

export async function GET(request: Request) {
  try {
    const actor = await getMarketingAccess();
    const params = new URL(request.url).searchParams;
    if (params.size && (params.size !== 2 || !params.has("since") || !params.has("until"))) throw new MarketingError("El periodo es inválido.");
    const range = marketingRange(params.size ? { since: params.get("since"), until: params.get("until") } : null);
    return crmJson(await marketingOverview(actor, range));
  } catch (error) {
    return failure(error);
  }
}

function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MarketingError("La configuración es inválida.");
  return value as Record<string, unknown>;
}

function integer(value: unknown, lower: number, upper: number, message: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < lower || value > upper) throw new MarketingError(message);
  return value;
}

function parseRules(value: unknown): MarketingRules {
  const data = object(value);
  const limits = {
    windowDays: [1, 30],
    minSpendCop: [1, 50_000_000],
    minConversations: [1, 100_000],
    maxCostPerConversationCop: [1, 10_000_000],
    maxDataAgeMinutes: [15, 1_440],
  } satisfies Record<keyof MarketingRules, [number, number]>;
  const keys = Object.keys(limits) as Array<keyof MarketingRules>;
  if (Object.keys(data).length !== keys.length) throw new MarketingError("Completa las cinco reglas de simulación.");
  return Object.fromEntries(keys.map(key => [key, integer(data[key], ...limits[key], "Uno de los límites de simulación es inválido.")])) as MarketingRules;
}

function parseGrant(value: unknown): MarketingGrantPermissions | null {
  if (value === null) return null;
  const data = object(value);
  const keys = ["canDraft", "canSync", "canManageRules", "canAnalyze"] as const;
  if (Object.keys(data).length !== keys.length || keys.some(key => typeof data[key] !== "boolean")) throw new MarketingError("Revisa los permisos de acceso.");
  return Object.fromEntries(keys.map(key => [key, data[key]])) as MarketingGrantPermissions;
}

const actions = {
  draft: { capability: "canDraft", keys: ["input", "mediaId", "draftId", "version"] },
  sync: { capability: "canSync", keys: [] },
  rules: { capability: "canManageRules", keys: ["rules"] },
  simulate: { capability: "canManageRules", keys: [] },
  analyze: { capability: "canAnalyze", keys: ["question"] },
  access: { capability: "canManageAccess", keys: ["userId", "profileId", "permissions"] },
} as const;

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const actor = await getMarketingAccess();
    const input = await readCrmJson(request);
    const action = input.action as keyof typeof actions;
    if (typeof action !== "string" || !Object.hasOwn(actions, action)) throw new MarketingError("La acción solicitada es inválida.");
    const definition = actions[action];
    const allowed = new Set(["action", "requestId", "range", ...definition.keys]);
    if (Object.keys(input).some(key => !allowed.has(key))) throw new MarketingError("La acción contiene campos no admitidos.");
    assertMarketingCapability(actor, definition.capability);
    const requestId = crmUuid(input.requestId);
    const range = marketingRange(input.range);

    if (action === "draft") {
      let draft;
      try {
        draft = parseMarketingDraft(input.input, MARKETING_DAILY_LIMIT_COP);
      } catch (error) {
        throw new MarketingError(error instanceof Error ? error.message : "Revisa los datos del borrador.");
      }
      const mediaId = input.mediaId === null || input.mediaId === undefined ? null : crmUuid(input.mediaId);
      const edit = input.draftId === undefined && input.version === undefined ? null : {
        id: crmUuid(input.draftId),
        version: integer(input.version, 1, 2_000_000_000, "La versión del borrador es inválida."),
      };
      await saveMarketingDraft(actor, marketingTask(requestId, action, { action, draft, mediaId, edit }), draft, mediaId, edit);
    } else if (action === "rules") {
      const rules = parseRules(input.rules);
      await saveMarketingRules(actor, marketingTask(requestId, action, { action, rules }), rules);
    } else if (action === "access") {
      const ids = {
        userId: integer(input.userId, 1, 2_147_483_647, "El ID de usuario es inválido."),
        profileId: input.profileId === null ? null : integer(input.profileId, 1, 2_147_483_647, "El ID de perfil es inválido."),
      };
      const permissions = parseGrant(input.permissions);
      await saveMarketingGrant(actor, marketingTask(requestId, action, { action, ids, permissions }), ids, permissions);
    } else if (action === "analyze") {
      const topic = marketingAnalysisTopic(input.question);
      await analyzeMarketing(actor, marketingTask(requestId, action, { action, range, topic }), topic, range);
    } else if (action === "sync") {
      await syncMarketing(actor, marketingTask(requestId, action, { action, range }), range);
    } else {
      await simulateMarketing(actor, marketingTask(requestId, action, { action, range }), range);
    }
    return crmJson({ ok: true, overview: await marketingOverview(actor, range) });
  } catch (error) {
    return failure(error);
  }
}
