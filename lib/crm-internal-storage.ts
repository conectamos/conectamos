import "server-only";
import prisma from "@/lib/prisma";
import { esRolBodega, esSedeBodegaPrincipal } from "@/lib/access-control";
import { SESSION_IDLE_TIMEOUT_SECONDS } from "@/lib/session";
import { CrmError, crmText } from "./crm-core";
import { crmInternalRole, type CrmInternalSession } from "./crm-internal-access";
import { crmInternalMediaRange, type CrmInternalUpload } from "./crm-internal-media";
import { CRM_INTERNAL_SEARCH_MAX_LENGTH, type CrmInternalAttachment, type CrmInternalDetail,
  type CrmInternalHistory, type CrmInternalMessage, type CrmInternalPeer } from "./crm-internal-types";
import type { CrmDatabase, CrmDb } from "./crm-storage";

const pageSize = 50;
const searchPageSize = 25;
const contextSideSize = 20;
const transactionOptions = { isolationLevel: "ReadCommitted" as const, timeout: 15000, maxWait: 10000 };
const messageFields = 'id, "senderId", text, "createdAt", "readAt", attachment';
const partnersOnly = `(("senderId"=$1 AND "recipientId"=$2) OR ("senderId"=$2 AND "recipientId"=$1))`;
const preview = `COALESCE(NULLIF(left(text,180),''), CASE attachment->>'kind'
  WHEN 'image' THEN 'Imagen' WHEN 'video' THEN 'Video' WHEN 'audio' THEN 'Audio'
  WHEN 'sticker' THEN 'Sticker' ELSE 'Archivo' END) AS text`;

// Store membership authorizes a login. It does not restrict which active profiles may correspond.
const activePeers = `FROM "PerfilVendedor" peer
  WHERE peer.id<>$1 AND peer.activo AND peer."eliminadoEn" IS NULL`;

type StoredFile = CrmInternalUpload["metadata"];
type Sticker = Extract<CrmInternalAttachment, { kind: "sticker" }>;
type StoredMessage = Omit<CrmInternalMessage, "createdAt" | "readAt" | "attachment"> & {
  createdAt: Date | string;
  readAt: Date | string | null;
  attachment: StoredFile | Sticker | null;
};
type ThreadAnchor = StoredMessage & { sequence: bigint };
type DirectoryRow = Pick<CrmInternalPeer, "id" | "name" | "sites" | "unreadCount"> & {
  profileType: string;
  lastText: string | null;
  lastAt: Date | string | null;
};

const iso = (value: Date | string) => new Date(value).toISOString();

function serialize(row: StoredMessage, actor: CrmInternalSession): CrmInternalMessage {
  const file = row.attachment;
  const attachment = file && (file.kind === "sticker" ? file : {
    kind: file.kind, name: file.name, mimeType: file.mimeType, size: file.size,
    url: `/api/crm/internos?media=${row.id}&profileId=${actor.profileId}${actor.mobile ? "&scope=mobile" : ""}`,
  });
  return { id: row.id, senderId: row.senderId, text: row.text, createdAt: iso(row.createdAt),
    readAt: row.readAt === null ? null : iso(row.readAt), ...(attachment ? { attachment } : {}) };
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
  if (actor.mobile) {
    const [session] = await tx.$queryRawUnsafe<{ valid: boolean }[]>(`SELECT true AS valid FROM crm_internal_mobile_sessions mobile
      JOIN "Usuario" u ON u.id=mobile."userId" JOIN "PerfilVendedor" p ON p.id=mobile."profileId"
      WHERE mobile."profileId"=$1 AND mobile."userId"=$2 AND mobile."sessionKey"=$3 AND mobile."expiresAt">$4::timestamptz
        AND NOT p."debeCambiarPin"
        AND mobile."credentialTag"=sha256(convert_to(jsonb_build_array(u."claveHash",p."pinHash")::text,'UTF8'))
      FOR SHARE OF mobile`, actor.profileId, actor.userId, actor.sessionKey, now);
    if (!session?.valid) throw new CrmError("Tu sesión ha vencido.", 401, "SESSION_EXPIRED");
    return;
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

async function threadAnchor(tx: CrmDb, profileId: number, peerId: number, id: string) {
  const [anchor] = await tx.$queryRawUnsafe<ThreadAnchor[]>(`SELECT ${messageFields},sequence FROM "CrmInternalMessage"
    WHERE ${partnersOnly} AND id=$3::uuid`, profileId, peerId, id);
  if (!anchor) throw missingMessage();
  return anchor;
}

// Canonical accent folding works with the built-in Unicode functions, without an extension or a backfill.
const combiningMarks = String.raw`[\0300-\036F\1AB0-\1AFF\1DC0-\1DFF\20D0-\20FF\FE20-\FE2F]`;
const searchMarks = /[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]/gu;

function searchExpression(field: string) {
  return `lower(regexp_replace(normalize(${field}, NFD), U&'${combiningMarks}', '', 'g'))`;
}

function internalSearchTerm(value: string) {
  const term = crmText(value, CRM_INTERNAL_SEARCH_MAX_LENGTH).normalize("NFD").replace(searchMarks, "").trim();
  if (!term || /[\p{Cs}]/u.test(term)) throw new CrmError("Escribe un término de búsqueda válido.");
  return term;
}

function threadPage(tx: CrmDb, profileId: number, peerId: number, boundary: bigint | null,
  direction: "before" | "after", limit: number, search?: string) {
  const order = direction === "before" ? "DESC" : "ASC";
  const comparison = direction === "before" ? "<" : ">";
  const filter = search ? `AND (strpos(${searchExpression("text")},lower($5::text))>0
    OR strpos(${searchExpression("attachment->>'name'")},lower($5::text))>0)` : "";
  const bounds = `AND ($3::bigint IS NULL OR sequence${comparison}$3::bigint) ${filter}`;
  return tx.$queryRawUnsafe<StoredMessage[]>(`SELECT ${messageFields} FROM (
    (SELECT ${messageFields},sequence FROM "CrmInternalMessage" WHERE "senderId"=$1 AND "recipientId"=$2
      ${bounds} ORDER BY sequence ${order} LIMIT $4)
    UNION ALL
    (SELECT ${messageFields},sequence FROM "CrmInternalMessage" WHERE "senderId"=$2 AND "recipientId"=$1
      ${bounds} ORDER BY sequence ${order} LIMIT $4)
  ) recent ORDER BY sequence ${order} LIMIT $4`, profileId, peerId, boundary, limit, ...(search ? [search] : []));
}

export function createCrmInternalStore(db: CrmDatabase, now = () => new Date()) {
  async function run<T>(actor: CrmInternalSession, operation: (tx: CrmDb) => Promise<T>) {
    return db.$transaction(async tx => {
      await authorize(tx, actor, now());
      return operation(tx);
    }, transactionOptions);
  }

  function sendWithStatus(actor: CrmInternalSession, peerId: number, text: string, requestId: string, attachment?: CrmInternalUpload | Sticker) {
    return run(actor, async tx => {
      await requirePeer(tx, actor, peerId);
      await lockConversation(tx, actor.profileId, peerId);
      const file = attachment && "bytes" in attachment ? attachment : null;
      const metadata = attachment ? JSON.stringify("metadata" in attachment ? attachment.metadata : attachment) : null;
      const [created] = await tx.$queryRawUnsafe<StoredMessage[]>(`INSERT INTO "CrmInternalMessage"
        ("senderId","recipientId",text,"requestId",attachment,"attachmentBytes") VALUES($1,$2,$3,$4::uuid,$5::jsonb,$6::bytea)
        ON CONFLICT ("senderId","requestId") DO NOTHING RETURNING ${messageFields}`,
        actor.profileId, peerId, text, requestId, metadata, file ? Buffer.from(file.bytes) : null);
      if (created) return { message: serialize(created, actor), inserted: true };

      const [existing] = await tx.$queryRawUnsafe<(StoredMessage & { recipientId: number; sameAttachment: boolean })[]>(`SELECT ${messageFields},"recipientId",
        attachment IS NOT DISTINCT FROM $3::jsonb AS "sameAttachment"
        FROM "CrmInternalMessage" WHERE "senderId"=$1 AND "requestId"=$2::uuid`, actor.profileId, requestId, metadata);
      if (!existing || existing.recipientId !== peerId || existing.text !== text || !existing.sameAttachment) {
        throw new CrmError("Ese intento de envío ya corresponde a otro mensaje.", 409, "REQUEST_CONFLICT");
      }
      return { message: serialize(existing, actor), inserted: false };
    });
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
              (SELECT ${preview},"createdAt",sequence FROM "CrmInternalMessage"
                WHERE "senderId"=$1 AND "recipientId"=p.id ORDER BY sequence DESC LIMIT 1)
              UNION ALL
              (SELECT ${preview},"createdAt",sequence FROM "CrmInternalMessage"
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
        const [row] = await tx.$queryRawUnsafe<{ unreadCount: number; receivedCount: number }[]>(`WITH partners AS (
          SELECT peer.id ${activePeers}
        ) SELECT count(*) FILTER (WHERE m."readAt" IS NULL AND p.id IS NOT NULL)::integer AS "unreadCount",
            count(*)::integer AS "receivedCount"
          FROM "CrmInternalMessage" m LEFT JOIN partners p ON p.id=m."senderId"
          WHERE m."recipientId"=$1`, actor.profileId);
        return row;
      });
    },
    detail(actor: CrmInternalSession, peerId: number, before?: string): Promise<CrmInternalDetail> {
      return run(actor, async tx => {
        await requirePeer(tx, actor, peerId);
        const anchor = before ? await threadAnchor(tx, actor.profileId, peerId, before) : null;
        const rows = await threadPage(tx, actor.profileId, peerId, anchor?.sequence ?? null, "before", pageSize + 1);
        return {
          messages: rows.slice(0, pageSize).reverse().map(row => serialize(row, actor)),
          nextCursor: rows.length > pageSize ? rows[pageSize - 1].id : null,
        };
      });
    },
    search(actor: CrmInternalSession, peerId: number, search: string, before?: string): Promise<CrmInternalDetail> {
      return run(actor, async tx => {
        await requirePeer(tx, actor, peerId);
        const term = internalSearchTerm(search);
        const anchor = before ? await threadAnchor(tx, actor.profileId, peerId, before) : null;
        const rows = await threadPage(tx, actor.profileId, peerId, anchor?.sequence ?? null, "before", searchPageSize + 1, term);
        return {
          messages: rows.slice(0, searchPageSize).map(row => serialize(row, actor)),
          nextCursor: rows.length > searchPageSize ? rows[searchPageSize - 1].id : null,
        };
      });
    },
    around(actor: CrmInternalSession, peerId: number, id: string): Promise<CrmInternalHistory> {
      return run(actor, async tx => {
        await requirePeer(tx, actor, peerId);
        const anchor = await threadAnchor(tx, actor.profileId, peerId, id);
        const older = await threadPage(tx, actor.profileId, peerId, anchor.sequence, "before", contextSideSize + 1);
        const newer = await threadPage(tx, actor.profileId, peerId, anchor.sequence, "after", contextSideSize + 1);
        const window = [...older.slice(0, contextSideSize).reverse(), anchor, ...newer.slice(0, contextSideSize)];
        return {
          messages: window.map(row => serialize(row, actor)),
          nextCursor: older.length > contextSideSize ? window[0].id : null,
          newerCursor: newer.length > contextSideSize ? window[window.length - 1].id : null,
        };
      });
    },
    newer(actor: CrmInternalSession, peerId: number, after: string): Promise<CrmInternalHistory> {
      return run(actor, async tx => {
        await requirePeer(tx, actor, peerId);
        const anchor = await threadAnchor(tx, actor.profileId, peerId, after);
        const rows = await threadPage(tx, actor.profileId, peerId, anchor.sequence, "after", pageSize + 1);
        return {
          messages: rows.slice(0, pageSize).map(row => serialize(row, actor)),
          nextCursor: rows[0]?.id ?? null,
          newerCursor: rows.length > pageSize ? rows[pageSize - 1].id : null,
        };
      });
    },
    sendWithStatus,
    async send(...args: Parameters<typeof sendWithStatus>) {
      return (await sendWithStatus(...args)).message;
    },
    media(actor: CrmInternalSession, id: string, requestedRange: string | null) {
      return run(actor, async tx => {
        const [message] = await tx.$queryRawUnsafe<{ attachment: StoredFile }[]>(`SELECT message.attachment FROM "CrmInternalMessage" message
          JOIN "PerfilVendedor" peer ON peer.id = CASE WHEN message."senderId"=$1 THEN message."recipientId" ELSE message."senderId" END
          WHERE message.id=$2::uuid AND (message."senderId"=$1 OR message."recipientId"=$1)
            AND peer.activo AND peer."eliminadoEn" IS NULL AND message."attachmentBytes" IS NOT NULL FOR SHARE OF peer`, actor.profileId, id);
        if (!message) throw missingMessage();
        const { attachment } = message;
        const range = requestedRange === null ? null : crmInternalMediaRange(requestedRange, attachment.size);
        if (requestedRange !== null && range === null) return { attachment, range, bytes: null };
        const [file] = await tx.$queryRawUnsafe<{ bytes: Uint8Array }[]>(`SELECT substring("attachmentBytes" FROM $2::integer FOR $3::integer) AS bytes
          FROM "CrmInternalMessage" WHERE id=$1::uuid`, id, (range?.start ?? 0) + 1,
          range ? range.end - range.start + 1 : attachment.size);
        if (!file) throw missingMessage();
        return { attachment, range, bytes: file.bytes };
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
