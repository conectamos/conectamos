import { createHmac, timingSafeEqual } from "node:crypto";
import type { PilotConfig } from "./crm-pilot-auth";
import type { PilotSlot } from "./crm-pilot-inbound";

export const PILOT_SUPERVISION_PATH = "/api/movil-ai-pilot/supervision";
const origin = "https://conectamos.app";
const freshnessMs = 60_000;
const hex64 = /^[a-f0-9]{64}$/;
const headers = { "Cache-Control": "private, no-store, max-age=0", "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", Vary: "X-Movil-Supervision-Signature" };

export type PilotSupervisionObservation = {
  version: 1; requestNonce: string; observedAt: string;
  authorization: "active" | "inactive";
  databaseReady: boolean; channelConfigured: boolean;
  observedSlots: number | null; eligiblePending: number | null; oldestPendingAt: string | null; pausedSlots: number | null;
};

type Source = {
  readConfig(now: Date): PilotConfig | null;
  databaseReady(): Promise<boolean>;
  channelConfigured(): boolean;
  readSlots(config: PilotConfig, now: Date): Promise<readonly PilotSlot[]>;
};

const hmac = (key: string, value: string) => createHmac("sha256", Buffer.from(key, "hex")).update(value).digest("hex");
function readKeys(env: NodeJS.ProcessEnv) {
  const request = env.MOVIL_CONECTAMOS_SUPERVISION_REQUEST_KEY_HEX;
  const response = env.MOVIL_CONECTAMOS_SUPERVISION_RESPONSE_KEY_HEX;
  return env.MOVIL_CONECTAMOS_SUPERVISION_ENABLED === "true" && request && response && hex64.test(request) && hex64.test(response) && request !== response &&
    request !== env.MOVIL_PILOT_SERVICE_TOKEN && response !== env.MOVIL_PILOT_SERVICE_TOKEN ? { request, response } : null;
}

const fixedError = (status: number) => Response.json({ error: "SUPERVISION_UNAVAILABLE" }, { status, headers });

function signedRequestNonce(request: Request, key: string, now: Date): string | null {
  const url = new URL(request.url);
  const hostMatches = url.host === "conectamos.app" || request.headers.get("host") === "conectamos.app";
  const secure = url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
  if (request.method !== "GET" || !hostMatches || !secure || url.pathname !== PILOT_SUPERVISION_PATH || url.search || url.hash) return null;
  const at = request.headers.get("x-movil-supervision-time") ?? "";
  const nonce = request.headers.get("x-movil-supervision-nonce") ?? "";
  const signature = request.headers.get("x-movil-supervision-signature") ?? "";
  if (!hex64.test(nonce) || !hex64.test(signature) || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at || Math.abs(now.getTime() - Date.parse(at)) > freshnessMs) return null;
  const canonical = ["movil.conectamos.supervision.request.v1", "GET", origin + PILOT_SUPERVISION_PATH, at, nonce].join("\n");
  const expected = hmac(key, canonical);
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex")) ? nonce : null;
}

async function observation(source: Source, requestNonce: string, clock: () => Date): Promise<PilotSupervisionObservation> {
  const now = clock();
  const config = source.readConfig(now);
  const base: PilotSupervisionObservation = { version: 1, requestNonce, observedAt: now.toISOString(), authorization: config ? "active" : "inactive", databaseReady: false, channelConfigured: false,
    observedSlots: null, eligiblePending: null, oldestPendingAt: null, pausedSlots: null };
  try { base.databaseReady = await source.databaseReady(); } catch { /* no customer or database details leave the source */ }
  try { base.channelConfigured = source.channelConfigured(); } catch { /* unavailable */ }
  // An expired/disabled authorization has no customer scope, so it can verify
  // the endpoint and the database connection but cannot inspect conversations.
  if (config && base.databaseReady && base.channelConfigured) {
    try {
      const rows = await source.readSlots(config, now);
      const fresh = source.readConfig(clock());
      if (!fresh || fresh.startsAt !== config.startsAt || fresh.ids.join(",") !== config.ids.join(",") || fresh.paused.join(",") !== config.paused.join(",")) {
        base.authorization = fresh ? "active" : "inactive";
      } else if (rows.length === config.ids.length && new Set(rows.map(row => row.conversationId)).size === config.ids.length && rows.every(row => config.ids.includes(row.conversationId))) {
        const eligible = rows.filter(row => row.canReply);
        const dates = eligible.map(row => row.at ? Date.parse(row.at) : NaN);
        if (dates.every(value => Number.isFinite(value) && value <= now.getTime())) {
          base.observedSlots = rows.length;
          base.eligiblePending = eligible.length;
          base.oldestPendingAt = dates.length ? new Date(Math.min(...dates)).toISOString() : null;
          base.pausedSlots = config.paused.length;
        }
      }
    } catch { /* keep aggregate counts unknown instead of claiming zero */ }
  }
  return { ...base, observedAt: clock().toISOString() };
}

/** This read-only route owns independent credentials and cannot dispatch messages. */
export function createPilotSupervisionGet(source: Source, env = process.env, clock = () => new Date()) {
  return async (request: Request) => {
    const keys = readKeys(env);
    if (!keys) return fixedError(503);
    const nonce = signedRequestNonce(request, keys.request, clock());
    if (!nonce) return fixedError(401);
    try {
      const result = await observation(source, nonce, clock);
      const body = JSON.stringify(result);
      const signature = hmac(keys.response, ["movil.conectamos.supervision.response.v1", body].join("\n"));
      return new Response(body, { status: 200, headers: { ...headers, "X-Movil-Supervision-Response-Signature": signature } });
    } catch { return fixedError(503); }
  };
}
