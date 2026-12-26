import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type Env = Record<string, string | undefined>;
export type MetaScope = { phoneNumberId: string; wabaId: string };
export type ReadDb = { $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T> };
type Config = { id: string; inboundId: string | null; key: string; start: number; expires: number; consentExpires: number; evidence: string };
type Projection = {
  id: string; version: number; status: string; lastInboundAt: Date | string | null;
  inboundId: string; inboundAt: Date | string; inboundCreatedAt: Date | string; inboundText: string | null;
  hasProviderMessage: boolean; hasAttachment: boolean; humanOrOtherOutbound: boolean; uniqueMarker: boolean;
  withdrawn: boolean; needsHuman: boolean;
};
class Blocked extends Error {
  status: number;
  constructor(status: number) { super("Mateo test unavailable"); this.status = status; }
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const keyFormat = /^[a-f0-9]{64}$/i;
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
const day = 86_400_000;
const marker = "PRUEBA MATEO V3";
const withdrawPattern = "(^|[^a-z])(stop|salir|basta|no autorizo|no me interesa|no me (escriban|escribas|contacten|contactes|llamen|llames)|no quiero (mensajes|que me escriban|que me contacten|continuar|seguir)|retiro (mi )?consentimiento|revoco (mi )?consentimiento)([^a-z]|$)";
const humanPattern = "(^|[^a-z])(atencion humana|asesor humano|hablar con (una )?persona|hablar con (un )?humano)([^a-z]|$)";
const digest = (s: string) => createHash("sha256").update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));
const dateValue = (value: string | undefined) => value && iso.test(value) ? Date.parse(value) : NaN;

function authorize(request: Request, env: Env, now: number): Config | null {
  const url = new URL(request.url);
  if (request.method !== "GET") throw new Blocked(405);
  const publicHost = url.host === "conectamos.app" || request.headers.get("host") === "conectamos.app";
  const publicHttps = url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
  if (!publicHost || !publicHttps ||
      url.pathname !== "/api/movil-ai-mateo-test" || url.search || url.hash) throw new Blocked(403);
  const expected = env.MOVIL_MATEO_TEST_TOKEN ?? "";
  const sofia = env.MOVIL_PILOT_SERVICE_TOKEN ?? "";
  const projectionKey = env.MOVIL_MATEO_TEST_REFERENCE_KEY ?? "";
  const header = request.headers.get("authorization") ?? "";
  const tokenMatch = same(expected, header.startsWith("Bearer ") ? header.slice(7) : "");
  if (!keyFormat.test(expected) || !/^Bearer [a-f0-9]{64}$/i.test(header) || !tokenMatch) throw new Blocked(401);
  if (!keyFormat.test(sofia) || !keyFormat.test(projectionKey) || same(expected, sofia) ||
      same(expected, projectionKey) || same(sofia, projectionKey)) throw new Blocked(503);
  if (env.MOVIL_MATEO_TEST_ENABLED !== "true" || env.MOVIL_MATEO_TEST_CONSENT_GRANTED !== "true" ||
      env.MOVIL_MATEO_TEST_PAUSED !== "false") return null;
  const id = (env.MOVIL_MATEO_TEST_CONVERSATION_ID ?? "").toLowerCase();
  const inboundId = env.MOVIL_MATEO_TEST_INBOUND_ID?.toLowerCase() ?? null;
  const excluded = (env.MOVIL_PILOT_CONVERSATIONS ?? "").split(",").map(value => value.trim().toLowerCase());
  const evidence = env.MOVIL_MATEO_TEST_CONSENT_EVIDENCE_REF ?? "";
  const start = dateValue(env.MOVIL_MATEO_TEST_START_AT);
  const expires = dateValue(env.MOVIL_MATEO_TEST_EXPIRES_AT);
  const consentExpires = dateValue(env.MOVIL_MATEO_TEST_CONSENT_EXPIRES_AT);
  if (!uuid.test(id) || (inboundId !== null && !uuid.test(inboundId)) ||
      excluded.length !== 5 || new Set(excluded).size !== 5 ||
      !excluded.every(value => uuid.test(value)) || excluded.includes(id) ||
      !/^(?:MATEO-TEST-CONSENT-[a-f0-9]{32}|LAB-TEST-CONSENT-[0-9]{1,6})$/.test(evidence) ||
      ![start, expires, consentExpires, now].every(Number.isFinite) ||
      expires <= start || consentExpires <= start || expires - start > day) throw new Blocked(503);
  if (now < start || now >= expires || now >= consentExpires) return null;
  return { id, inboundId, key: projectionKey, start, expires, consentExpires, evidence };
}

// One parameterized SELECT. It never reads contact identifiers, provider IDs, notes,
// media bytes or inbox lists. Only the unique, latest authorized test marker can be projected.
export const selectMateoTest = `SELECT c.id,c.version,c.status,c."lastInboundAt",
  i.id AS "inboundId",i."sentAt" AS "inboundAt",i."createdAt" AS "inboundCreatedAt",
  CASE WHEN i.text=$7::text THEN i.text ELSE NULL END AS "inboundText",
  i."hasProviderMessage",i."hasAttachment",
  (SELECT count(*)=1 FROM "CrmMessage" t WHERE t."conversationId"=c.id AND t.scope=c.scope
    AND t.direction='inbound' AND t."createdAt">=$2::timestamptz AND t."sentAt">=$2::timestamptz
    AND t.text=$7::text) AS "uniqueMarker",
  EXISTS(SELECT 1 FROM "CrmMessage" o WHERE o."conversationId"=c.id AND o.scope=c.scope
    AND o.direction='outbound' AND (o."readSequence">i."readSequence" OR o."sentAt">=i."sentAt")) AS "humanOrOtherOutbound",
  EXISTS(SELECT 1 FROM "CrmMessage" h WHERE h."conversationId"=c.id AND h.scope=c.scope
    AND h.direction='inbound' AND h."createdAt">=$2::timestamptz AND h."sentAt">=$2::timestamptz
    AND translate(lower(h.text),'áéíóúñü','aeiounu')~$5) AS "withdrawn",
  EXISTS(SELECT 1 FROM "CrmMessage" h WHERE h."conversationId"=c.id AND h.scope=c.scope
    AND h.direction='inbound' AND h."createdAt">=$2::timestamptz AND h."sentAt">=$2::timestamptz
    AND translate(lower(h.text),'áéíóúñü','aeiounu')~$6) AS "needsHuman"
  FROM "CrmConversation" c
  JOIN LATERAL (SELECT id,"sentAt","createdAt",text,"readSequence",
    (wamid IS NOT NULL AND wamid<>'') AS "hasProviderMessage",
    (attachment IS NOT NULL OR "attachmentBytes" IS NOT NULL) AS "hasAttachment"
    FROM "CrmMessage" m WHERE m."conversationId"=c.id AND m.scope=c.scope
    AND m.direction='inbound'
    ORDER BY m."readSequence" DESC LIMIT 1) i ON true
  WHERE c.id=$1::uuid AND c."deletedAt" IS NULL AND c."phoneNumberId"=$3 AND c."wabaId"=$4
    AND i."createdAt">=$2::timestamptz AND i."sentAt">=$2::timestamptz
    AND i.text=$7::text AND ($8::uuid IS NULL OR i.id=$8::uuid)`;

export function opaqueMateoReference(kind: "C" | "E" | "M", rawId: string, key: string) {
  const opaque = createHmac("sha256", key).update("conectamos-mateo-test:" + kind + ":" + rawId.toLowerCase()).digest("hex").slice(0, 32);
  return "MATEO-TEST-" + kind + "-" + opaque;
}

function json(event: unknown, status = 200) {
  const response = Response.json({ event }, { status, headers: {
    "Cache-Control": "private, no-store, max-age=0",
    Vary: "Authorization", "X-Content-Type-Options": "nosniff",
  } });
  if (status === 405) response.headers.set("Allow", "GET");
  return response;
}

export async function handleMateoTest(request: Request, dependencies: {
  db: ReadDb; env: Env; scope: MetaScope | null; now?: () => number;
}) {
  const clock = dependencies.now ?? Date.now;
  try {
    const config = authorize(request, dependencies.env, clock());
    if (!config) return json(null);
    const scope = dependencies.scope;
    if (!scope || !/^\d{5,30}$/.test(scope.phoneNumberId) || !/^\d{5,30}$/.test(scope.wabaId)) return json(null, 503);
    const [row] = await dependencies.db.$queryRawUnsafe<Projection[]>(selectMateoTest, config.id,
      new Date(config.start).toISOString(), scope.phoneNumberId, scope.wabaId, withdrawPattern, humanPattern, marker, config.inboundId);
    // Recheck consent, pause, window, and immutable scope after the read.
    const now = clock();
    const after = authorize(request, dependencies.env, now);
    if (!after || after.id !== config.id || after.inboundId !== config.inboundId || after.start !== config.start || after.key !== config.key ||
        after.evidence !== config.evidence || after.expires !== config.expires || after.consentExpires !== config.consentExpires ||
        !row || row.id !== config.id || !uuid.test(row.inboundId) ||
        (config.inboundId !== null && row.inboundId !== config.inboundId) || row.uniqueMarker !== true ||
        !Number.isSafeInteger(row.version) || row.version < 1 || row.withdrawn !== false ||
        row.hasProviderMessage !== true || row.hasAttachment !== false) return json(null);
    const text = row.inboundText;
    const at = new Date(row.inboundAt).getTime();
    const created = new Date(row.inboundCreatedAt).getTime();
    const last = row.lastInboundAt ? new Date(row.lastInboundAt).getTime() : NaN;
    if (text !== marker || ![at, created, last].every(Number.isFinite) ||
        at < config.start || created < config.start || at > now || created > now || last < at || last > now) return json(null);
    const windowExpiresAt = last + day;
    const canReply = windowExpiresAt > now + 120_000 && row.needsHuman === false &&
      row.humanOrOtherOutbound === false && (row.status === "open" || row.status === "pending");
    if (!canReply) return json(null);
    return json({
      schemaVersion: 1, source: "CONECTAMOS CRM", purpose: "campaign-financing-test", campaignRef: "FINANCIACION-V3",
      eventId: opaqueMateoReference("E", row.inboundId, config.key),
      conversationRef: opaqueMateoReference("C", config.id, config.key),
      inboundMessageId: opaqueMateoReference("M", row.inboundId, config.key),
      sourceVersion: row.version, channel: "whatsapp", direction: "inbound",
      receivedAt: new Date(at).toISOString(), text,
      consent: { state: "granted", evidenceRef: config.evidence, expiresAt: new Date(Math.min(config.expires, config.consentExpires)).toISOString() },
      messaging: { canReply: true, windowExpiresAt: new Date(windowExpiresAt).toISOString() },
      attribution: { sourceType: "test", adId: null },
    });
  } catch (error) {
    // Never log request headers, raw UUIDs, text, SQL values or DB error details.
    return json(null, error instanceof Blocked ? error.status : 503);
  }
}
