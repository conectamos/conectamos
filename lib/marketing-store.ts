import "server-only";
import { createHash, randomUUID } from "node:crypto";
import prisma from "./prisma";
import { assertMarketingCapability, MarketingError, marketingActorKey, type MarketingActor, type MarketingGrantPermissions } from "./marketing-access";
import { createMarketingMetaAdapter, marketingCampaignStateConfigured, MarketingMetaError, readMarketingMetaConfig, type MarketingCampaignChange, type MarketingCampaignResult, type MarketingCampaignState, type MarketingCampaignTarget, type MarketingMetaConfig, type MarketingMetaSnapshot } from "./marketing-meta";
import { previewMarketingRules } from "./marketing-domain";
import { analyzeMarketingSnapshot, marketingAiConfig } from "./marketing-ai";
import { MARKETING_DAILY_LIMIT_COP, MARKETING_DEFAULT_RULES, type MarketingAnalysis, type MarketingAuditEntry, type MarketingDecision, type MarketingDraft, type MarketingDraftInput, type MarketingGrant, type MarketingOverview, type MarketingRange, type MarketingRules } from "./marketing-types";

type Query = Pick<typeof prisma, "$queryRawUnsafe">;
type Task = { id: string; action: string; fingerprint: string };
type TaskRow = { fingerprint: string; status: "pending" | "complete" | "failed" };
type DraftRow = Omit<MarketingDraft, keyof MarketingDraftInput | "status" | "createdAt" | "updatedAt"> & {
  actorKey: string;
  input: MarketingDraftInput;
  createdAt: Date;
  updatedAt: Date;
};

const DAY = 86_400_000;
const dateFormatter = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" });
const dateRange = (until: string, days: number): MarketingRange => ({
  since: new Date(Date.parse(until) - (days - 1) * DAY).toISOString().slice(0, 10),
  until,
});

export function marketingRange(raw: unknown, now = new Date()): MarketingRange {
  const today = dateFormatter.format(now);
  if (raw === null || raw === undefined) return dateRange(today, 30);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new MarketingError("El intervalo de fechas es inválido.");
  const { since, until } = raw as Partial<MarketingRange>;
  const valid = (value?: string) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!since || !until || !valid(since) || !valid(until) || since > until || until > today || Date.parse(until) - Date.parse(since) >= 93 * DAY) {
    throw new MarketingError("Selecciona un periodo válido de hasta 93 días.");
  }
  return { since, until };
}

export function marketingTask(id: string, action: string, input: unknown): Task {
  return { id, action, fingerprint: createHash("sha256").update(JSON.stringify(input)).digest("hex") };
}

async function taskReplay(db: Query, actor: MarketingActor, task: Task) {
  const [existing] = await db.$queryRawUnsafe<TaskRow[]>(
    'SELECT fingerprint,status FROM "MarketingRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid',
    actor.key, task.id,
  );
  if (!existing) return false;
  if (existing.fingerprint !== task.fingerprint) throw new MarketingError("La solicitud ya está asociada a otros datos.", 409);
  if (existing.status === "pending") throw new MarketingError("La solicitud todavía está pendiente de confirmación.", 409);
  if (existing.status === "failed") throw new MarketingError("El intento anterior terminó con error. Inicia un intento nuevo para continuar.", 409);
  return true;
}

async function beginTask(db: Query, actor: MarketingActor, task: Task) {
  const rows = await db.$queryRawUnsafe<TaskRow[]>(
    'INSERT INTO "MarketingRequest"("actorKey","requestId",action,fingerprint) VALUES ($1,$2::uuid,$3,$4) ON CONFLICT DO NOTHING RETURNING fingerprint,status',
    actor.key, task.id, task.action, task.fingerprint,
  );
  return rows.length > 0 || !await taskReplay(db, actor, task);
}

async function completeTask(db: Query, actor: MarketingActor, task: Task, status: "complete" | "failed" = "complete") {
  await db.$queryRawUnsafe(
    'UPDATE "MarketingRequest" SET status=$3 WHERE "actorKey"=$1 AND "requestId"=$2::uuid RETURNING "requestId"',
    actor.key, task.id, status,
  );
}

async function audit(db: Query, actor: MarketingActor, action: string, details: object = {}) {
  await db.$queryRawUnsafe(
    'INSERT INTO "MarketingAudit"("actorKey",actor,action,details) VALUES ($1,$2,$3,$4::jsonb) RETURNING id',
    actor.key, actor.name, action, JSON.stringify(details),
  );
}

function publicDraft(row: DraftRow): MarketingDraft {
  return { ...row.input, id: row.id, mediaId: row.mediaId, version: row.version, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), status: "draft" };
}

async function readSnapshot(config: MarketingMetaConfig, range: MarketingRange) {
  const [row] = await prisma.$queryRawUnsafe<{ data: MarketingMetaSnapshot }[]>(
    'SELECT data FROM "MarketingSnapshot" WHERE "accountId"=$1 AND "dateFrom"=$2::date AND "dateTo"=$3::date',
    config.adAccountId, range.since, range.until,
  );
  if (row?.data?.account?.accountId !== config.adAccountId || row.data.account.businessId !== config.businessId) return null;
  return row.data;
}

const campaignConfirmed = "Estado de campaña confirmado en Meta";
const campaignPending = "Cambio de campaña pendiente en Meta";

async function withCampaignStates(config: MarketingMetaConfig, snapshot: MarketingMetaSnapshot | null) {
  if (!snapshot) return null;
  const states = await prisma.$queryRawUnsafe<MarketingCampaignState[]>(
    `SELECT DISTINCT ON (details->>'campaignId') details->>'campaignId' AS id,details->>'status' AS status,
      details->>'effectiveStatus' AS "effectiveStatus",details->>'observedAt' AS "observedAt"
     FROM "MarketingAudit" WHERE action=$1 AND details->>'accountId'=$2 AND details->>'businessId'=$3
      AND details->>'observedAt'>=$4 ORDER BY details->>'campaignId',details->>'observedAt' DESC,"MarketingAudit".id DESC`,
    campaignConfirmed, config.adAccountId, config.businessId, snapshot.catalogueStartedAt ?? snapshot.syncedAt,
  );
  const byId = new Map(states.map(state => [state.id, state]));
  return { ...snapshot, objects: snapshot.objects.map(item => {
    const state = item.level === "campaign" ? byId.get(item.id) : undefined;
    return state ? { ...item, status: state.status, effectiveStatus: state.effectiveStatus } : item;
  }) };
}

function configuredCampaign(target: MarketingCampaignTarget) {
  const config = readMarketingMetaConfig();
  if (!config || config.adAccountId !== target.accountId) throw new MarketingError("La campaña no pertenece a la cuenta configurada de CONECTAMOS.", 409);
  return config;
}

async function lockCampaign(db: Query, target: MarketingCampaignTarget) {
  const [lock] = await db.$queryRawUnsafe<{ acquired: boolean }[]>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0::bigint)) AS acquired',
    `conectamos:marketing:campaign:${target.accountId}:${target.campaignId}`,
  );
  if (!lock?.acquired) throw new MarketingError("Ya se está comprobando esta campaña. Consulta su estado en unos segundos.", 409);
}

function recordCampaign(db: Query, actor: MarketingActor, config: MarketingMetaConfig, state: MarketingCampaignState) {
  return audit(db, actor, campaignConfirmed, { accountId: config.adAccountId, businessId: config.businessId,
    campaignId: state.id, status: state.status, effectiveStatus: state.effectiveStatus, observedAt: state.observedAt });
}

async function latestCampaignAudit(db: Query, config: MarketingMetaConfig, campaignId: string) {
  const [latest] = await db.$queryRawUnsafe<{ action: string; status: string; effectiveStatus: string | null; ageSeconds: number }[]>(
    `SELECT action,details->>'status' AS status,details->>'effectiveStatus' AS "effectiveStatus",
      EXTRACT(EPOCH FROM (now()-"createdAt"))::double precision AS "ageSeconds" FROM "MarketingAudit"
     WHERE action IN ($1,$2) AND details->>'accountId'=$3 AND details->>'businessId'=$4 AND details->>'campaignId'=$5
     ORDER BY "createdAt" DESC,id DESC LIMIT 1`, campaignConfirmed, campaignPending, config.adAccountId, config.businessId, campaignId,
  );
  return latest;
}

export async function marketingCampaignState(actor: MarketingActor, target: MarketingCampaignTarget) {
  assertMarketingCapability(actor, "canManageAccess");
  const config = configuredCampaign(target);
  return prisma.$transaction(async tx => {
    await lockCampaign(tx, target);
    const latest = await latestCampaignAudit(tx, config, target.campaignId);
    const state = await createMarketingMetaAdapter().campaignState(target);
    const confirmed = latest?.action === campaignPending ? state.status === latest.status
      : state.status !== latest?.status || state.effectiveStatus !== latest?.effectiveStatus;
    if (confirmed) await recordCampaign(tx, actor, config, state);
    return state;
  }, { timeout: 15000 });
}

export async function changeMarketingCampaignState(actor: MarketingActor, task: Task, input: MarketingCampaignChange): Promise<MarketingCampaignResult> {
  assertMarketingCapability(actor, "canManageAccess");
  const config = configuredCampaign(input);
  return prisma.$transaction(async tx => {
    await lockCampaign(tx, input);
    const adapter = createMarketingMetaAdapter();
    if (!await beginTask(tx, actor, task)) {
      // An idempotent replay may only observe the latest state in Meta.
      const campaign = await adapter.campaignState(input);
      return { outcome: campaign.status === input.status ? "confirmed" : "conflict", campaign } as const;
    }
    const pending = await latestCampaignAudit(tx, config, input.campaignId);
    if (pending?.action === campaignPending && pending.ageSeconds < 60) {
      const campaign = await adapter.campaignState(input);
      if (campaign.status !== pending.status) {
        await completeTask(tx, actor, task);
        return { outcome: "pending" };
      }
      await recordCampaign(tx, actor, config, campaign);
      const outcome = campaign.status === input.status ? "confirmed" : "conflict";
      await completeTask(tx, actor, task);
      return { outcome, campaign };
    }
    const result = await adapter.changeCampaignState(input);
    if (result.outcome === "pending") {
      await audit(tx, actor, campaignPending, { accountId: config.adAccountId, businessId: config.businessId,
        campaignId: input.campaignId, status: input.status });
    } else await recordCampaign(tx, actor, config, result.campaign);
    await completeTask(tx, actor, task);
    return result;
  }, { timeout: 20000 });
}

const readRules = async (db: Query) => (await db.$queryRawUnsafe<{ rules: MarketingRules | null }[]>('SELECT rules FROM "MarketingSettings" WHERE id=1'))[0]?.rules ?? MARKETING_DEFAULT_RULES;
const rulesHash = (rules: MarketingRules) => createHash("sha256")
  .update(JSON.stringify(Object.entries(rules).sort(([left], [right]) => left.localeCompare(right)))).digest("hex");

export async function marketingOverview(actor: MarketingActor, range: MarketingRange): Promise<MarketingOverview> {
  const meta = readMarketingMetaConfig(process.env);
  const ai = marketingAiConfig();
  const [schema] = await prisma.$queryRawUnsafe<{ ready: boolean; referrals: boolean }[]>(`SELECT
    to_regclass('public."MarketingAccess"') IS NOT NULL AS ready,
    to_regclass('public."MarketingCrmReferral"') IS NOT NULL AS referrals`);
  const base = {
    actor: { name: actor.name }, capabilities: actor.capabilities, range, dailyLimitCop: MARKETING_DAILY_LIMIT_COP,
    schemaReady: schema?.ready === true, snapshot: null, commercial: { attributedConversations: null }, drafts: [], rules: MARKETING_DEFAULT_RULES,
    simulation: null, analyses: [], audit: [], grants: [],
    integration: {
      status: meta ? "awaiting_sync" as const : "not_configured" as const,
      accountId: meta?.adAccountId ?? null, configured: Boolean(meta), lastSyncedAt: null, aiConfigured: Boolean(ai),
      stateChangeConfigured: marketingCampaignStateConfigured(),
      message: meta ? "Sincroniza el periodo para consultar métricas de Meta." : "Falta vincular y configurar la cuenta publicitaria propia de CONECTAMOS.",
    },
  };
  if (!base.schemaReady) return base;
  const rules = await readRules(prisma);
  const [snapshot, drafts, records, simulations, sync, analyses, grants, evidence] = await Promise.all([
    meta ? readSnapshot(meta, range).then(snapshot => withCampaignStates(meta, snapshot)) : null,
    prisma.$queryRawUnsafe<DraftRow[]>('SELECT * FROM "MarketingDraft" ORDER BY "updatedAt" DESC,id LIMIT 100'),
    prisma.$queryRawUnsafe<(Omit<MarketingAuditEntry, "createdAt"> & { createdAt: Date })[]>('SELECT id,actor,action,"createdAt" FROM "MarketingAudit" ORDER BY "createdAt" DESC,id LIMIT 50'),
    meta ? prisma.$queryRawUnsafe<{ auditedAt: Date; decisions: MarketingDecision[] }[]>(
      'SELECT "auditedAt",decisions FROM "MarketingSimulation" WHERE "accountId"=$1 AND "businessId"=$2 AND "dateTo"=$3::date AND "rulesHash"=$4 ORDER BY "auditedAt" DESC,id DESC LIMIT 1',
      meta.adAccountId, meta.businessId, range.until, rulesHash(rules),
    ) : [],
    meta ? prisma.$queryRawUnsafe<{ lastSyncedAt: Date | null; lastError: string | null }[]>('SELECT "lastSyncedAt","lastError" FROM "MarketingSync" WHERE "accountId"=$1 AND "businessId"=$2', meta.adAccountId, meta.businessId) : [],
    actor.capabilities.canAnalyze ? prisma.$queryRawUnsafe<(Pick<MarketingAnalysis, "id" | "question" | "answer"> & { since: string; until: string; createdAt: Date })[]>(
      'SELECT id,question,answer,"dateFrom"::text AS since,"dateTo"::text AS until,"createdAt" FROM "MarketingAnalysis" WHERE "actorKey"=$1 ORDER BY "createdAt" DESC,id LIMIT 25', actor.key,
    ) : [],
    actor.capabilities.canManageAccess ? prisma.$queryRawUnsafe<MarketingGrant[]>(`SELECT a."userId",a."profileId",a."canDraft",a."canSync",a."canManageRules",a."canAnalyze",COALESCE(p.nombre,u.nombre,'Perfil retirado') AS name
      FROM "MarketingAccess" a LEFT JOIN "Usuario" u ON u.id=a."userId" LEFT JOIN "PerfilVendedor" p ON p.id=a."profileId" ORDER BY name LIMIT 100`) : [],
    schema.referrals ? prisma.$queryRawUnsafe<{ count: number }[]>(`SELECT count(*)::integer AS count FROM (
      SELECT m."conversationId",min(r."createdAt") AS "firstSeen" FROM "MarketingCrmReferral" r
      JOIN "CrmMessage" m ON m.id=r."messageId" GROUP BY m."conversationId"
    ) evidence WHERE "firstSeen">=($1::date::timestamp AT TIME ZONE 'America/Bogota')
      AND "firstSeen"<(($2::date+1)::timestamp AT TIME ZONE 'America/Bogota')`, range.since, range.until) : [],
  ]);
  const integration = { ...base.integration, lastSyncedAt: sync[0]?.lastSyncedAt?.toISOString() ?? null, status: snapshot ? "ready" as const : base.integration.status };
  return {
    ...base,
    integration: sync[0]?.lastError ? { ...integration, status: "error", message: sync[0].lastError } :
      snapshot ? { ...integration, message: "Cuenta de Meta verificada y métricas sincronizadas." } : integration,
    snapshot,
    commercial: { attributedConversations: evidence[0]?.count ?? null },
    drafts: drafts.map(publicDraft),
    rules,
    simulation: simulations[0] ? { auditedAt: simulations[0].auditedAt.toISOString(), decisions: simulations[0].decisions } : null,
    analyses: analyses.map(({ since, until, createdAt, ...entry }) => ({ ...entry, createdAt: createdAt.toISOString(), range: { since, until } })),
    audit: records.map(entry => ({ ...entry, createdAt: entry.createdAt.toISOString() })),
    grants,
  };
}

export async function marketingReport(range: MarketingRange) {
  const config = readMarketingMetaConfig();
  const snapshot = config && await readSnapshot(config, range);
  if (!snapshot) throw new MarketingError("Sincroniza el periodo antes de exportar.", 409);
  return snapshot;
}

export async function saveMarketingDraft(actor: MarketingActor, task: Task, input: MarketingDraftInput, mediaId: string | null, edit: { id: string; version: number } | null) {
  await prisma.$transaction(async tx => {
    if (!await beginTask(tx, actor, task)) return;
    if (mediaId) {
      const [media] = await tx.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id FROM "MarketingMedia" WHERE id=$1::uuid AND ("actorKey"=$2 OR ($3::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM "MarketingDraft" d WHERE d.id=$3::uuid AND d."mediaId"=$1::uuid)))`,
        mediaId, actor.key, edit?.id ?? null,
      );
      if (!media) throw new MarketingError("La pieza publicitaria ya no está disponible.", 404);
    }
    const [draft] = edit ? await tx.$queryRawUnsafe<{ id: string }[]>(
      `UPDATE "MarketingDraft" SET input=$1::jsonb,"mediaId"=$2::uuid,"updatedAt"=now(),version=version+1
       WHERE id=$3::uuid AND version=$4 RETURNING id`,
      JSON.stringify(input), mediaId, edit.id, edit.version,
    ) : await tx.$queryRawUnsafe<{ id: string }[]>(
      'INSERT INTO "MarketingDraft"("actorKey",input,"mediaId") VALUES ($1,$2::jsonb,$3::uuid) RETURNING id',
      actor.key, JSON.stringify(input), mediaId,
    );
    if (!draft) throw new MarketingError("El borrador cambió. Actualiza antes de guardarlo.", 409);
    await audit(tx, actor, edit ? "Borrador actualizado" : "Borrador creado", { draftId: draft.id });
    await completeTask(tx, actor, task);
  });
}

export async function saveMarketingRules(actor: MarketingActor, task: Task, rules: MarketingRules) {
  await prisma.$transaction(async tx => {
    if (!await beginTask(tx, actor, task)) return;
    await tx.$queryRawUnsafe('UPDATE "MarketingSettings" SET rules=$1::jsonb,"updatedAt"=now() WHERE id=1 RETURNING id', JSON.stringify(rules));
    await audit(tx, actor, "Reglas de simulación actualizadas", { rules });
    await completeTask(tx, actor, task);
  });
}

export async function saveMarketingGrant(actor: MarketingActor, task: Task, ids: { userId: number; profileId: number | null }, permissions: MarketingGrantPermissions | null) {
  const key = marketingActorKey(ids.userId, ids.profileId);
  await prisma.$transaction(async tx => {
    if (!await beginTask(tx, actor, task)) return;
    if (permissions) {
      const user = await tx.usuario.findFirst({ where: { id: ids.userId, activo: true, sede: { activa: true } }, select: { sedeId: true } });
      const profileValid = ids.profileId === null || Boolean(user && await tx.perfilVendedor.findFirst({
        where: { id: ids.profileId, activo: true, eliminadoEn: null, OR: [{ tipo: { in: ["ADMINISTRADOR", "AUDITOR"] } }, { sedes: { some: { sedeId: user.sedeId } } }] },
        select: { id: true },
      }));
      if (!user || !profileValid) throw new MarketingError("El usuario o el perfil seleccionado no está activo en esa sede.", 404);
      await tx.$queryRawUnsafe(`INSERT INTO "MarketingAccess" ("actorKey","userId","profileId","canDraft","canSync","canManageRules","canAnalyze","grantedBy")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT ("actorKey") DO UPDATE SET "canDraft"=excluded."canDraft","canSync"=excluded."canSync",
        "canManageRules"=excluded."canManageRules","canAnalyze"=excluded."canAnalyze","grantedBy"=excluded."grantedBy" RETURNING "actorKey"`,
        key, ids.userId, ids.profileId, permissions.canDraft, permissions.canSync, permissions.canManageRules, permissions.canAnalyze, actor.key);
    } else await tx.$queryRawUnsafe('DELETE FROM "MarketingAccess" WHERE "actorKey"=$1 RETURNING "actorKey"', key);
    await audit(tx, actor, permissions ? "Acceso de Marketing actualizado" : "Acceso de Marketing retirado", { target: key, permissions });
    await completeTask(tx, actor, task);
  });
}

export async function syncMarketing(actor: MarketingActor, task: Task, range: MarketingRange) {
  const config = readMarketingMetaConfig(process.env);
  if (!config) throw new MarketingError("Configura primero una cuenta publicitaria de CONECTAMOS.", 409);
  const lease = randomUUID();
  const claimed = await prisma.$transaction(async tx => {
    if (!await beginTask(tx, actor, task)) return false;
    const [lock] = await tx.$queryRawUnsafe<{ leaseId: string }[]>(`INSERT INTO "MarketingSync" ("accountId","businessId","leaseId","leaseUntil")
      VALUES ($1,$2,$3::uuid,now()+interval '5 minutes') ON CONFLICT ("accountId") DO UPDATE
      SET "leaseId"=excluded."leaseId","leaseUntil"=excluded."leaseUntil","businessId"=excluded."businessId",
        "lastSyncedAt"=CASE WHEN "MarketingSync"."businessId"=excluded."businessId" THEN "MarketingSync"."lastSyncedAt" ELSE NULL END,
        "lastError"=CASE WHEN "MarketingSync"."businessId"=excluded."businessId" THEN "MarketingSync"."lastError" ELSE NULL END
      WHERE ("MarketingSync"."leaseUntil" IS NULL OR "MarketingSync"."leaseUntil"<now())
      AND ("MarketingSync"."businessId"<>excluded."businessId" OR "MarketingSync"."nextRetryAt" IS NULL OR "MarketingSync"."nextRetryAt"<=now()) RETURNING "leaseId"`,
      config.adAccountId, config.businessId, lease);
    if (!lock) throw new MarketingError("Ya hay una sincronización en curso o Meta pidió esperar antes de reintentar.", 409);
    return true;
  });
  if (!claimed) return;
  try {
    const snapshot = await createMarketingMetaAdapter({ env: process.env }).snapshot(range);
    await prisma.$transaction(async tx => {
      const [lock] = await tx.$queryRawUnsafe<{ leaseId: string }[]>('SELECT "leaseId" FROM "MarketingSync" WHERE "accountId"=$1 AND "leaseId"=$2::uuid FOR UPDATE', config.adAccountId, lease);
      if (!lock) throw new MarketingError("La sincronización quedó fuera de su plazo.", 409);
      await tx.$queryRawUnsafe(`INSERT INTO "MarketingSnapshot" ("accountId","dateFrom","dateTo",data,"syncedAt") VALUES ($1,$2::date,$3::date,$4::jsonb,$5::timestamptz)
        ON CONFLICT ("accountId","dateFrom","dateTo") DO UPDATE SET data=excluded.data,"syncedAt"=excluded."syncedAt" RETURNING "accountId"`,
        config.adAccountId, range.since, range.until, JSON.stringify(snapshot), snapshot.syncedAt);
      await tx.$queryRawUnsafe('UPDATE "MarketingSync" SET "leaseId"=NULL,"leaseUntil"=NULL,"lastSyncedAt"=$3::timestamptz,"lastError"=NULL,"nextRetryAt"=NULL WHERE "accountId"=$1 AND "leaseId"=$2::uuid RETURNING "accountId"', config.adAccountId, lease, snapshot.syncedAt);
      await audit(tx, actor, "Métricas de Meta sincronizadas", range);
      await completeTask(tx, actor, task);
    });
  } catch (error) {
    const message = "Meta no confirmó la sincronización. Verifica la cuenta, la moneda y los permisos de lectura.";
    const retryAt = error instanceof MarketingMetaError && error.retryable
      ? new Date(Date.now() + Math.min(24 * 60 * 60_000, Math.max(60_000, error.retryAfterMs ?? 60_000)))
      : null;
    await prisma.$transaction(async tx => {
      await tx.$queryRawUnsafe('UPDATE "MarketingSync" SET "leaseId"=NULL,"leaseUntil"=NULL,"lastError"=$3,"nextRetryAt"=$4::timestamptz WHERE "accountId"=$1 AND "leaseId"=$2::uuid RETURNING "accountId"', config.adAccountId, lease, message, retryAt);
      await audit(tx, actor, "Sincronización de Meta fallida", range);
      await completeTask(tx, actor, task, "failed");
    });
    throw new MarketingError(message, 502);
  }
}

export async function simulateMarketing(actor: MarketingActor, task: Task, range: MarketingRange) {
  const config = readMarketingMetaConfig(process.env);
  if (!config) throw new MarketingError("Conecta Meta para simular con datos reales.", 409);
  const rules = await readRules(prisma);
  const window = dateRange(range.until, rules.windowDays);
  const snapshot = await readSnapshot(config, window);
  if (!snapshot) throw new MarketingError(`Sincroniza del ${window.since} al ${window.until} para evaluar la ventana configurada.`, 409);
  const decisions = previewMarketingRules(snapshot.insights, rules, snapshot.syncedAt, new Date());
  await prisma.$transaction(async tx => {
    if (!await beginTask(tx, actor, task)) return;
    const [setting] = await tx.$queryRawUnsafe<{ rules: MarketingRules | null }[]>('SELECT rules FROM "MarketingSettings" WHERE id=1 FOR SHARE');
    const current = setting.rules ?? MARKETING_DEFAULT_RULES;
    if ((Object.keys(rules) as Array<keyof MarketingRules>).some(key => rules[key] !== current[key])) throw new MarketingError("Las reglas cambiaron. Simula nuevamente.", 409);
    await tx.$queryRawUnsafe('INSERT INTO "MarketingSimulation" ("accountId","businessId","dateTo","rulesHash",decisions) VALUES ($1,$2,$3::date,$4,$5::jsonb) RETURNING id',
      config.adAccountId, config.businessId, range.until, rulesHash(rules), JSON.stringify(decisions));
    await audit(tx, actor, "Simulación de reglas ejecutada", { ...window, evaluatedAds: decisions.length });
    await completeTask(tx, actor, task);
  });
}

export async function analyzeMarketing(actor: MarketingActor, task: Task, topic: string, range: MarketingRange) {
  const config = marketingAiConfig(), meta = readMarketingMetaConfig(process.env);
  if (!config) throw new MarketingError("La IA necesita una credencial de servidor propia de CONECTAMOS.", 409);
  const snapshot = meta && await readSnapshot(meta, range);
  if (!snapshot) throw new MarketingError("Sincroniza el periodo para analizar datos reales.", 409);
  const claimed = await prisma.$transaction(async tx => {
    await tx.$queryRawUnsafe("SELECT 1 AS locked FROM pg_advisory_xact_lock(55155413)");
    if (await taskReplay(tx, actor, task)) return false;
    const [count] = await tx.$queryRawUnsafe<{ count: number }[]>(
      `SELECT count(*)::integer AS count FROM "MarketingRequest" WHERE action='analyze' AND "createdAt">=date_trunc('month',now() AT TIME ZONE 'America/Bogota') AT TIME ZONE 'America/Bogota'`,
    );
    if (count.count >= config.monthlyLimit) throw new MarketingError("Se alcanzó el límite mensual de consultas de IA.", 429);
    return beginTask(tx, actor, task);
  });
  if (!claimed) return;
  try {
    const answer = await analyzeMarketingSnapshot(topic, snapshot, config);
    await prisma.$transaction(async tx => {
      await tx.$queryRawUnsafe('INSERT INTO "MarketingAnalysis" ("actorKey",question,answer,"dateFrom","dateTo") VALUES ($1,$2,$3,$4::date,$5::date) RETURNING id', actor.key, topic, answer, range.since, range.until);
      await audit(tx, actor, "Análisis de IA guardado", range);
      await completeTask(tx, actor, task);
    });
  } catch (error) {
    await completeTask(prisma, actor, task, "failed");
    throw error;
  }
}

export async function saveMarketingMedia(actor: MarketingActor, mime: string, bytes: Buffer) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return prisma.$transaction(async tx => {
    await tx.$queryRawUnsafe("SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext($1))", `marketing-media:${actor.key}`);
    const [prior] = await tx.$queryRawUnsafe<{ id: string }[]>('SELECT id FROM "MarketingMedia" WHERE "actorKey"=$1 AND sha256=$2', actor.key, sha256);
    if (prior) return prior.id;
    const [used] = await tx.$queryRawUnsafe<{ bytes: number }[]>('SELECT COALESCE(sum(octet_length(bytes)),0)::integer AS bytes FROM "MarketingMedia" WHERE "actorKey"=$1', actor.key);
    if (used.bytes + bytes.length > 100 * 1024 * 1024) throw new MarketingError("Se alcanzó el límite de almacenamiento de piezas para este perfil.", 409);
    const [media] = await tx.$queryRawUnsafe<{ id: string }[]>('INSERT INTO "MarketingMedia"("actorKey",sha256,mime,bytes) VALUES ($1,$2,$3,$4) RETURNING id', actor.key, sha256, mime, bytes);
    await audit(tx, actor, "Imagen publicitaria cargada", { mediaId: media.id });
    return media.id;
  });
}

export async function readMarketingMedia(actor: MarketingActor, id: string) {
  const [media] = await prisma.$queryRawUnsafe<{ mime: string; bytes: Uint8Array }[]>(
    `SELECT m.mime,m.bytes FROM "MarketingMedia" m WHERE m.id=$1::uuid AND (m."actorKey"=$2 OR EXISTS(SELECT 1 FROM "MarketingDraft" d WHERE d."mediaId"=m.id))`,
    id, actor.key,
  );
  if (!media) throw new MarketingError("Imagen no disponible.", 404);
  return media;
}

function workerTask(action: string, range: MarketingRange, run: string) {
  const raw = createHash("sha256").update(`${action}:${range.since}:${range.until}:${run}`).digest("hex");
  const id = `${raw.slice(0, 8)}-${raw.slice(8, 12)}-4${raw.slice(13, 16)}-8${raw.slice(17, 20)}-${raw.slice(20, 32)}`;
  return marketingTask(id, action, { range, run });
}

export async function runMarketingWorker(now = new Date()) {
  const config = readMarketingMetaConfig();
  if (!config) return { status: "unconfigured" as const };
  const actor: MarketingActor = { key: "system:marketing", name: "Motor de MARKETING IA", capabilities: {
    canDraft: false, canSync: true, canManageRules: true, canAnalyze: false, canManageAccess: false,
  } };
  const period = marketingRange(null, now);
  const rules = await readRules(prisma);
  const window = dateRange(period.until, rules.windowDays);
  const run = `${config.businessId}:${config.adAccountId}:${Math.floor(now.getTime() / (6 * 60 * 60_000))}`;
  await syncMarketing(actor, workerTask("sync", period, run), period);
  if (window.since !== period.since) await syncMarketing(actor, workerTask("sync", window, run), window);
  await simulateMarketing(actor, workerTask("simulate", window, run), window);
  return { status: "complete" as const };
}
