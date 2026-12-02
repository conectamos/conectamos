import prisma from "@/lib/prisma";
import { CrmError } from "./crm-core";
import { currentActor, type CrmDatabase } from "./crm-storage";
import type { CrmActor } from "./crm-types";
import { BOGOTA_TIMEZONE, getBogotaDateKey, getBogotaDayRangeFromInput } from "./ventas-utils";

type DailyCounts = { assigned: number; sales: number; unanswered: number };
type DailyAdvisor = DailyCounts & { profileId: number | null; name: string };

export type CrmDailyReport = {
  date: string;
  timeZone: typeof BOGOTA_TIMEZONE;
  asOf: string;
  totals: DailyCounts;
  advisors: DailyAdvisor[];
};

export async function loadCrmDailyReport(
  actor: CrmActor,
  date?: string,
  database: CrmDatabase = prisma,
  now = new Date(),
): Promise<CrmDailyReport> {
  if (!actor.central) throw new CrmError("Solo administración o auditoría pueden consultar el informe diario.", 403, "FORBIDDEN");
  const today = getBogotaDateKey(now);
  const day = date ?? today;
  const range = getBogotaDayRangeFromInput(day);
  if (!range || getBogotaDateKey(range.start) !== day || day > today) {
    throw new CrmError("Elige una fecha válida hasta hoy, en hora de Bogotá.");
  }
  const cutoff = day === today ? now : range.end;

  const advisors = await database.$transaction(async tx => {
    const role = await currentActor(tx, actor, now);
    if (role !== "admin" && role !== "auditor") {
      throw new CrmError("Solo administración o auditoría pueden consultar el informe diario.", 403, "FORBIDDEN");
    }

    // Audit events prove when a chat was assigned or a sale was recorded.
    // Current assignee, stage and waiting flags can all change after the report cutoff.
    return tx.$queryRawUnsafe<DailyAdvisor[]>(`
      WITH assignments AS (
        SELECT DISTINCT ON (event."conversationId")
          event."conversationId", (event.metadata->>'profileId')::integer AS "profileId",
          event."createdAt" AS "assignedAt"
        FROM "CrmAudit" event
        JOIN "CrmConversation" conversation ON conversation.id = event."conversationId"
        LEFT JOIN LATERAL (
          SELECT audit.metadata->>'profileId' AS "profileId"
          FROM "CrmAudit" audit
          WHERE audit."conversationId" = event."conversationId"
            AND audit.action IN ('CONVERSATION_ASSIGN', 'ROUND_ROBIN_ASSIGNED',
              'ADVISOR_REMOVED_UNASSIGNED', 'INVALID_ADVISOR_UNASSIGNED')
            AND (audit."createdAt", audit.id) < (event."createdAt", event.id)
          ORDER BY audit."createdAt" DESC, audit.id DESC
          LIMIT 1
        ) previous ON true
        WHERE conversation."deletedAt" IS NULL
          AND event.action IN ('CONVERSATION_ASSIGN', 'ROUND_ROBIN_ASSIGNED')
          AND event."createdAt" >= $1::timestamptz AND event."createdAt" < $2::timestamptz
          AND event.metadata->>'profileId' IS NOT NULL
          AND event.metadata->>'profileId' IS DISTINCT FROM previous."profileId"
        ORDER BY event."conversationId", event."createdAt" DESC, event.id DESC
      ), assignment_counts AS (
        SELECT assignments."profileId", count(*)::integer AS assigned,
          count(*) FILTER (WHERE NOT EXISTS (
            SELECT 1 FROM "CrmMessage" message
            JOIN "CrmReply" reply ON reply."messageId" = message.id
            WHERE message."conversationId" = assignments."conversationId"
              AND message."authorProfileId" = assignments."profileId"
              AND message.direction = 'outbound'
              AND message."deliveryStatus" IN ('accepted', 'sent', 'delivered', 'read')
              AND message."sentAt" >= assignments."assignedAt" AND message."sentAt" < $2::timestamptz
              AND reply."acceptedAt" < $2::timestamptz AND reply.fingerprint NOT LIKE 'signature:%'
          ))::integer AS unanswered
        FROM assignments
        GROUP BY assignments."profileId"
      ), daily_stage AS (
        SELECT DISTINCT ON (event."conversationId")
          (event.metadata->>'assigneeProfileId')::integer AS "profileId",
          event.metadata->>'stage' AS stage
        FROM "CrmAudit" event
        JOIN "CrmConversation" conversation ON conversation.id = event."conversationId"
        WHERE conversation."deletedAt" IS NULL AND event.action = 'CONVERSATION_STAGE'
          AND event.metadata->>'changed' = 'true'
          AND event."createdAt" >= $1::timestamptz AND event."createdAt" < $2::timestamptz
        ORDER BY event."conversationId", event."createdAt" DESC, event.id DESC
      ), daily_counts AS (
        SELECT "profileId", assigned, unanswered, 0 AS sales FROM assignment_counts
        UNION ALL
        SELECT "profileId", 0, 0, count(*)::integer FROM daily_stage
        WHERE stage = 'venta_realizada'
        GROUP BY "profileId"
      )
      SELECT counts."profileId",
        COALESCE(profile.nombre, 'Sin asesor') AS name,
        sum(counts.assigned)::integer AS assigned,
        sum(counts.sales)::integer AS sales,
        sum(counts.unanswered)::integer AS unanswered
      FROM daily_counts counts
      LEFT JOIN "PerfilVendedor" profile ON profile.id = counts."profileId"
      GROUP BY counts."profileId", profile.nombre
      ORDER BY counts."profileId" IS NULL, sales DESC, assigned DESC, name, counts."profileId"
    `, range.start, cutoff);
  });

  const totals = advisors.reduce<DailyCounts>((total, advisor) => ({
    assigned: total.assigned + advisor.assigned,
    sales: total.sales + advisor.sales,
    unanswered: total.unanswered + advisor.unanswered,
  }), { assigned: 0, sales: 0, unanswered: 0 });

  return { date: day, timeZone: BOGOTA_TIMEZONE, asOf: cutoff.toISOString(), totals, advisors };
}
