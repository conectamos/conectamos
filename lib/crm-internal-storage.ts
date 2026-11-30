import "server-only";
import prisma from "@/lib/prisma";
import { esRolBodega, esSedeBodegaPrincipal } from "@/lib/access-control";
import { SESSION_IDLE_TIMEOUT_SECONDS } from "@/lib/session";
import { CrmError } from "./crm-core";
import { crmInternalRole, type CrmInternalSession } from "./crm-internal-access";
import type { CrmInternalDetail, CrmInternalMessage, CrmInternalPeer } from "./crm-internal-types";
import type { CrmDatabase, CrmDb } from "./crm-storage";

const pageSize = 50;
const transactionOptions = { isolationLevel: "ReadCommitted" as const, timeout: 15000, maxWait: 10000 };
const messageFields = 'id, "senderId", text, "createdAt", "readAt"';
const partnersOnly = `(("senderId"=$1 AND "recipientId"=$2) OR ("senderId"=$2 AND "recipientId"=$1))`;

// Store membership authorizes a login. It does not restrict which active profiles may correspond.
const activePeers = `FROM "PerfilVendedor" peer
  WHERE peer.id<>$1 AND peer.activo AND peer."eliminadoEn" IS NULL`;

type StoredMessage = Omit<CrmInternalMessage, "createdAt" | "readAt"> & {
  createdAt: Date | string;
  readAt: Date | string | null;
};
type DirectoryRow = Pick<CrmInternalPeer, "id" | "name" | "sites" | "unreadCount"> & {
  profileType: string;
  lastText: string | null;
  lastAt: Date | string | null;
};

const iso = (value: Date | string) => new Date(value).toISOString();

function serialize(row: StoredMessage): CrmInternalMessage {
  return { id: row.id, senderId: row.senderId, text: row.text, createdAt: iso(row.createdAt),
    readAt: row.readAt === null ? null : iso(row.readAt) };
}

async function authorize(tx: CrmDb, actor: CrmInternalSession, now: Date) {
  const [profile] = await tx.$queryRawUnsafe<{
    sessionKey: string | null; lastSeen: Date | string | null; profileType: string; accountRole: string; siteName: string;
  }[]>(`SELECT p."activeSessionKey" AS "sessionKey", p."activeSessionLastSeenAt" AS "lastSeen",
      p.tipo::text AS "profileType", r.nombre AS "accountRole", site.nombre AS "siteName"
    FROM "PerfilVendedor" p JOIN "Usuario" u ON u.id=$2 AND u.activo
    JOIN "Rol" r ON r.id=u."rolId"
    JOIN "Sede" site ON site.id=u."sedeId" AND site.activa AND site."eliminadoEn" IS NULL
    WHERE p.id=$1 AND p.activo AND p."eliminadoEn" IS NULL AND site.id=$3
      AND (p.tipo::text IN ('ADMINISTRADOR','AUDITOR') OR EXISTS (
        SELECT 1 FROM "PerfilVendedorSede" membership
          WHERE membership."perfilVendedorId"=p.id AND membership."sedeId"=site.id
        FOR SHARE OF membership
      ))
    FOR SHARE OF p,u,r,site`, actor.profileId, actor.userId, actor.sedeId);

  const role = crmInternalRole(profile?.profileType);
  const warehouseAccount = esRolBodega(profile?.accountRole);
  if (!profile || role !== actor.role || warehouseAccount && role !== "warehouse"
    || role === "warehouse" && !esSedeBodegaPrincipal(profile.siteName)) {
    throw new CrmError("Este perfil ya no tiene acceso a mensajes internos.", 403, "FORBIDDEN");
  }
  const lastSeen = profile.lastSeen && new Date(profile.lastSeen).getTime();
  if (!actor.sessionKey || profile.sessionKey !== actor.sessionKey || !lastSeen
    || lastSeen <= now.getTime() - SESSION_IDLE_TIMEOUT_SECONDS * 1000) {
    throw new CrmError("Tu sesión ha vencido.", 401, "SESSION_EXPIRED");
  }
}

async function requirePeer(tx: CrmDb, actor: CrmInternalSession, peerId: number) {
  const [peer] = await tx.$queryRawUnsafe<{ id: number }[]>(`SELECT peer.id ${activePeers}
    AND peer.id=$2 FOR SHARE OF peer`, actor.profileId, peerId);
  if (!peer) throw new CrmError("Esta conversación interna ya no está disponible.", 404, "INTERNAL_PEER_NOT_FOUND");
}

async function lockConversation(tx: CrmDb, first: number, second: number) {
  // Serialize sends and read receipts so new messages cannot receive an earlier cursor than a message already shown.
  const pair = `conectamos:crm:internal:${Math.min(first, second)}:${Math.max(first, second)}`;
  await tx.$queryRawUnsafe("SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))", pair);
}

function missingMessage() {
  return new CrmError("El mensaje ya no está disponible en esta conversación.", 404, "INTERNAL_MESSAGE_NOT_FOUND");
}

export function createCrmInternalStore(db: CrmDatabase, now = () => new Date()) {
  async function run<T>(actor: CrmInternalSession, operation: (tx: CrmDb) => Promise<T>) {
    return db.$transaction(async tx => {
      await authorize(tx, actor, now());
      return operation(tx);
    }, transactionOptions);
  }

  return {
    peers(actor: CrmInternalSession) {
      return run(actor, async tx => {
        const rows = await tx.$queryRawUnsafe<DirectoryRow[]>(`WITH partners AS (
          SELECT peer.id, peer.nombre AS name, peer.tipo::text AS "profileType", ARRAY(
            SELECT DISTINCT site.nombre FROM "PerfilVendedorSede" membership
              JOIN "Sede" site ON site.id=membership."sedeId" AND site.activa AND site."eliminadoEn" IS NULL
              WHERE membership."perfilVendedorId"=peer.id ORDER BY site.nombre
          ) AS sites ${activePeers}
        ) SELECT p.id, p.name, p."profileType", p.sites, m.text AS "lastText", m."createdAt" AS "lastAt",
            (SELECT count(*)::integer FROM "CrmInternalMessage" unread
              WHERE unread."recipientId"=$1 AND unread."senderId"=p.id AND unread."readAt" IS NULL) AS "unreadCount"
          FROM partners p LEFT JOIN LATERAL (
            SELECT recent.text,recent."createdAt",recent.sequence FROM (
              (SELECT left(text,180) AS text,"createdAt",sequence FROM "CrmInternalMessage"
                WHERE "senderId"=$1 AND "recipientId"=p.id ORDER BY sequence DESC LIMIT 1)
              UNION ALL
              (SELECT left(text,180) AS text,"createdAt",sequence FROM "CrmInternalMessage"
                WHERE "senderId"=p.id AND "recipientId"=$1 ORDER BY sequence DESC LIMIT 1)
            ) recent ORDER BY recent.sequence DESC LIMIT 1
          ) m ON true ORDER BY m.sequence DESC NULLS LAST, p.name, p.id`, actor.profileId);
        return rows.flatMap(({ id, name, profileType, sites, unreadCount, lastText, lastAt }): CrmInternalPeer[] => {
          const role = crmInternalRole(profileType);
          return role ? [{ id, name, role, sites, unreadCount,
            lastMessage: lastText === null || lastAt === null ? null : { text: lastText, createdAt: iso(lastAt) } }] : [];
        });
      });
    },
    summary(actor: CrmInternalSession) {
      return run(actor, async tx => {
        const [row] = await tx.$queryRawUnsafe<{ unreadCount: number }[]>(`WITH partners AS (
          SELECT peer.id ${activePeers}
        ) SELECT count(*)::integer AS "unreadCount" FROM "CrmInternalMessage" unread JOIN partners p ON p.id=unread."senderId"
          WHERE unread."recipientId"=$1 AND unread."readAt" IS NULL`, actor.profileId);
        return row;
      });
    },
    detail(actor: CrmInternalSession, peerId: number, before?: string): Promise<CrmInternalDetail> {
      return run(actor, async tx => {
        await requirePeer(tx, actor, peerId);
        const cursor = before ? (await tx.$queryRawUnsafe<{ sequence: bigint }[]>(`SELECT sequence FROM "CrmInternalMessage"
          WHERE ${partnersOnly} AND id=$3::uuid`, actor.profileId, peerId, before))[0] : null;
        if (before && !cursor) throw missingMessage();

        const rows = await tx.$queryRawUnsafe<StoredMessage[]>(`SELECT ${messageFields} FROM (
          (SELECT ${messageFields},sequence FROM "CrmInternalMessage" WHERE "senderId"=$1 AND "recipientId"=$2
            AND ($3::bigint IS NULL OR sequence<$3::bigint) ORDER BY sequence DESC LIMIT $4)
          UNION ALL
          (SELECT ${messageFields},sequence FROM "CrmInternalMessage" WHERE "senderId"=$2 AND "recipientId"=$1
            AND ($3::bigint IS NULL OR sequence<$3::bigint) ORDER BY sequence DESC LIMIT $4)
        ) recent ORDER BY sequence DESC LIMIT $4`, actor.profileId, peerId, cursor?.sequence ?? null, pageSize + 1);
        return {
          messages: rows.slice(0, pageSize).reverse().map(serialize),
          nextCursor: rows.length > pageSize ? rows[pageSize - 1].id : null,
        };
      });
    },
    send(actor: CrmInternalSession, peerId: number, text: string, requestId: string) {
      return run(actor, async tx => {
        await requirePeer(tx, actor, peerId);
        await lockConversation(tx, actor.profileId, peerId);
        const [created] = await tx.$queryRawUnsafe<StoredMessage[]>(`INSERT INTO "CrmInternalMessage" ("senderId","recipientId",text,"requestId")
          VALUES($1,$2,$3,$4::uuid) ON CONFLICT ("senderId","requestId") DO NOTHING RETURNING ${messageFields}`,
          actor.profileId, peerId, text, requestId);
        if (created) return serialize(created);

        const [existing] = await tx.$queryRawUnsafe<(StoredMessage & { recipientId: number })[]>(`SELECT ${messageFields},"recipientId"
          FROM "CrmInternalMessage" WHERE "senderId"=$1 AND "requestId"=$2::uuid`, actor.profileId, requestId);
        if (!existing || existing.recipientId !== peerId || existing.text !== text) {
          throw new CrmError("Ese intento de envío ya corresponde a otro mensaje.", 409, "REQUEST_CONFLICT");
        }
        return serialize(existing);
      });
    },
    markRead(actor: CrmInternalSession, peerId: number, throughId: string) {
      return run(actor, async tx => {
        await requirePeer(tx, actor, peerId);
        await lockConversation(tx, actor.profileId, peerId);
        const [through] = await tx.$queryRawUnsafe<{ sequence: bigint }[]>(`SELECT sequence FROM "CrmInternalMessage"
          WHERE id=$3::uuid AND "recipientId"=$1 AND "senderId"=$2`, actor.profileId, peerId, throughId);
        if (!through) throw missingMessage();

        await tx.$queryRawUnsafe(`WITH updated AS (
          UPDATE "CrmInternalMessage" SET "readAt"=greatest(clock_timestamp(),"createdAt")
          WHERE "recipientId"=$1 AND "senderId"=$2 AND "readAt" IS NULL AND sequence<=$3::bigint RETURNING 1
        ) SELECT count(*) FROM updated`, actor.profileId, peerId, through.sequence);
      });
    },
  };
}

export const crmInternalStore = createCrmInternalStore(prisma);
