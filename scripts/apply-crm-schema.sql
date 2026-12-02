-- CRM independiente CONECTAMOS. Reused Attention transaction/outbox patterns;
-- no FINSERPAY credentials, customer records, tables or financial joins.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = public,pg_catalog;
SELECT pg_advisory_xact_lock(hashtextextended('conectamos:crm:schema',0::bigint));
CREATE TABLE IF NOT EXISTS "CrmAdvisor" (
  "profileId" INTEGER PRIMARY KEY REFERENCES "PerfilVendedor"(id) ON DELETE RESTRICT,
  enabled BOOLEAN NOT NULL DEFAULT false,
  available BOOLEAN NOT NULL DEFAULT false,
  "userId" INTEGER REFERENCES "Usuario"(id) ON DELETE RESTRICT,
  "sedeId" INTEGER REFERENCES "Sede"(id) ON DELETE RESTRICT,
  "sessionKey" TEXT,
  "lastSeenAt" TIMESTAMPTZ(3),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "CrmRoundRobin" (id INTEGER PRIMARY KEY CHECK(id=1), "lastProfileId" INTEGER NOT NULL DEFAULT 0);
INSERT INTO "CrmRoundRobin"(id) VALUES(1) ON CONFLICT DO NOTHING;
-- Manual remains the existing/default policy. Enabling automatic mode never
-- scans historical pending conversations; only newly created inbound chats qualify.
ALTER TABLE "CrmRoundRobin" ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'manual' CHECK(mode IN ('manual','automatic'));
ALTER TABLE "CrmRoundRobin" ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1 CHECK(version>0);
ALTER TABLE "CrmRoundRobin" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS "CrmConversation" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scope TEXT NOT NULL,
  "phoneNumberId" TEXT NOT NULL, "wabaId" TEXT NOT NULL, "contactId" TEXT NOT NULL,
  phone TEXT, name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','open','closed')),
  stage TEXT NOT NULL DEFAULT 'nuevo_cliente' CHECK(stage IN ('nuevo_cliente','en_atencion','en_estudio_credito','credito_aprobado','venta_realizada','seguimiento_pendiente','venta_no_concretada')),
  "assigneeProfileId" INTEGER REFERENCES "PerfilVendedor"(id) ON DELETE RESTRICT,
  "assigneeName" TEXT, "sedeId" INTEGER REFERENCES "Sede"(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "lastInboundAt" TIMESTAMPTZ(3), "lastContactAt" TIMESTAMPTZ(3), "waitingSince" TIMESTAMPTZ(3),
  "closedAt" TIMESTAMPTZ(3), "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(), "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  UNIQUE(scope,"contactId"), CHECK(("assigneeProfileId" IS NULL)=("assigneeName" IS NULL)),
  CHECK(status<>'open' OR "assigneeProfileId" IS NOT NULL)
);
ALTER TABLE "CrmConversation" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ(3);
ALTER TABLE "CrmConversation" ADD COLUMN IF NOT EXISTS "customName" TEXT;
CREATE INDEX IF NOT EXISTS "CrmConversation_assignee_status_idx" ON "CrmConversation"("assigneeProfileId",status,"lastContactAt" DESC,id);
CREATE INDEX IF NOT EXISTS "CrmConversation_status_lastContact_idx" ON "CrmConversation"(status,"lastContactAt" DESC,id);
CREATE TABLE IF NOT EXISTS "CrmDeletedEvent" (
  fingerprint TEXT PRIMARY KEY CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "CrmContactAlias" (
  scope TEXT NOT NULL, "contactId" TEXT NOT NULL,
  "conversationId" UUID NOT NULL REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  PRIMARY KEY(scope,"contactId")
);
CREATE INDEX IF NOT EXISTS "CrmContactAlias_conversation_idx" ON "CrmContactAlias"("conversationId");
CREATE TABLE IF NOT EXISTS "CrmMessage" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" UUID NOT NULL REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  scope TEXT NOT NULL, wamid TEXT, direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
  text TEXT NOT NULL DEFAULT '', author TEXT, "authorProfileId" INTEGER REFERENCES "PerfilVendedor"(id) ON DELETE RESTRICT,
  "sentAt" TIMESTAMPTZ(3) NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "deliveryStatus" TEXT NOT NULL DEFAULT 'sent' CHECK("deliveryStatus" IN ('queued','sending','accepted','sent','delivered','read','failed','uncertain')),
  "deliveryAt" TIMESTAMPTZ(3), "errorCode" TEXT, "replyToWamid" TEXT,
  attachment JSONB, "attachmentBytes" BYTEA,
  UNIQUE(scope,wamid)
);
CREATE INDEX IF NOT EXISTS "CrmMessage_conversation_sent_idx" ON "CrmMessage"("conversationId","sentAt",id);
-- Arrival order, not provider timestamps: a delayed inbound must remain unread.
-- Application writers hold their conversation lock before inserting messages.
CREATE SEQUENCE IF NOT EXISTS "CrmMessage_readSequence_seq" AS BIGINT;
-- ADD COLUMN backfills through PostgreSQL's rewrite, without firing message
-- UPDATE triggers or changing existing conversation activity timestamps.
ALTER TABLE "CrmMessage" ADD COLUMN IF NOT EXISTS "readSequence" BIGINT DEFAULT nextval('"CrmMessage_readSequence_seq"'::regclass);
ALTER SEQUENCE "CrmMessage_readSequence_seq" OWNED BY "CrmMessage"."readSequence";
SELECT setval('"CrmMessage_readSequence_seq"'::regclass,GREATEST(COALESCE((SELECT max("readSequence") FROM "CrmMessage"),0),(SELECT last_value FROM "CrmMessage_readSequence_seq")),true);
ALTER TABLE "CrmMessage" ALTER COLUMN "readSequence" SET DEFAULT nextval('"CrmMessage_readSequence_seq"'::regclass);
ALTER TABLE "CrmMessage" ALTER COLUMN "readSequence" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "CrmMessage_readSequence_key" ON "CrmMessage"("readSequence");
CREATE INDEX IF NOT EXISTS "CrmMessage_conversation_direction_read_idx" ON "CrmMessage"("conversationId",direction,"readSequence");
CREATE TABLE IF NOT EXISTS "CrmReadState" (
  "actorKey" TEXT NOT NULL, "conversationId" UUID NOT NULL REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  "readSequence" BIGINT NOT NULL CHECK("readSequence">=0), "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY("actorKey","conversationId")
);
CREATE INDEX IF NOT EXISTS "CrmReadState_conversation_idx" ON "CrmReadState"("conversationId");
CREATE TABLE IF NOT EXISTS "CrmNote" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" UUID NOT NULL REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  text TEXT NOT NULL, author TEXT NOT NULL, "actorKey" TEXT NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "CrmNote_conversation_idx" ON "CrmNote"("conversationId","createdAt",id);
CREATE TABLE IF NOT EXISTS "CrmTask" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" UUID NOT NULL REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  title TEXT NOT NULL, author TEXT NOT NULL, "actorKey" TEXT NOT NULL,
  "dueAt" TIMESTAMPTZ(3), "completedAt" TIMESTAMPTZ(3), "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "CrmTask_conversation_idx" ON "CrmTask"("conversationId","createdAt",id);
CREATE TABLE IF NOT EXISTS "CrmQuickReply" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), title TEXT NOT NULL, text TEXT NOT NULL,
  "approvedBy" TEXT NOT NULL, "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(), active BOOLEAN NOT NULL DEFAULT true
);
INSERT INTO "CrmQuickReply"(id,title,text,"approvedBy") VALUES
  ('b9ac4dc5-ec1c-4aa4-9ccc-83b3d51f9e01','Bienvenida',$crm_welcome$¡Hola! 👋 Gracias por comunicarse con CONECTAMOS.

Mi nombre es {nombre_asesor} y será un gusto atenderle y brindarle la mejor asesoría.

📱 ¿En qué podemos ayudarle hoy?$crm_welcome$,'Configuración CONECTAMOS'),
  ('b9ac4dc5-ec1c-4aa4-9ccc-83b3d51f9e02','Agradecimiento por compra',$crm_thanks$¡Gracias por elegirnos! ❤️

En *CONECTAMOS* estamos felices de haber sido parte de tu compra.

Soy *{nombre_asesor}* y ha sido un placer atenderte. Recuerda que puedes contar con nosotros siempre que lo necesites.

¡Esperamos verte pronto! 📱

*CONECTAMOS*
Conectamos con tu mundo y lo solucionamos.$crm_thanks$,'Configuración CONECTAMOS')
ON CONFLICT(id) DO NOTHING;
CREATE TABLE IF NOT EXISTS "CrmAudit" (
  id BIGSERIAL PRIMARY KEY, "conversationId" UUID REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  "actorKey" TEXT NOT NULL, action TEXT NOT NULL, metadata JSONB NOT NULL DEFAULT '{}', "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "CrmAudit_conversation_idx" ON "CrmAudit"("conversationId","createdAt",id);
CREATE OR REPLACE FUNCTION conectamos_crm_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'CRM audit records are immutable'; END $$;
DROP TRIGGER IF EXISTS conectamos_crm_audit_immutable ON "CrmAudit";
CREATE TRIGGER conectamos_crm_audit_immutable BEFORE UPDATE OR DELETE ON "CrmAudit" FOR EACH ROW EXECUTE FUNCTION conectamos_crm_audit_immutable();
CREATE TABLE IF NOT EXISTS "CrmRequest" (
  "actorKey" TEXT NOT NULL, "requestId" UUID NOT NULL, fingerprint TEXT NOT NULL, "resultId" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(), PRIMARY KEY("actorKey","requestId")
);
CREATE TABLE IF NOT EXISTS "CrmReply" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" UUID NOT NULL REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  "requestId" UUID NOT NULL, "actorKey" TEXT NOT NULL, "userId" INTEGER NOT NULL, "profileId" INTEGER,
  "authorName" TEXT NOT NULL, fingerprint TEXT NOT NULL, "conversationVersion" INTEGER NOT NULL,
  "phoneNumberId" TEXT NOT NULL, "wabaId" TEXT NOT NULL, "contactId" TEXT NOT NULL, text TEXT NOT NULL,
  attachment JSONB, "attachmentBytes" BYTEA, "uploadedMediaId" TEXT, "replyToWamid" TEXT, template JSONB,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','accepted','sent','delivered','read','failed','uncertain')),
  "messageId" UUID NOT NULL UNIQUE REFERENCES "CrmMessage"(id) ON DELETE RESTRICT,
  wamid TEXT, "leaseToken" UUID, "leaseUntil" TIMESTAMPTZ(3), "sendStartedAt" TIMESTAMPTZ(3),
  "acceptedAt" TIMESTAMPTZ(3), "deliveryAt" TIMESTAMPTZ(3), "errorCode" TEXT, attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(), "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  UNIQUE("actorKey","requestId"), UNIQUE("phoneNumberId",wamid)
);
CREATE INDEX IF NOT EXISTS "CrmReply_conversation_status_idx" ON "CrmReply"("conversationId",status);
ALTER TABLE "CrmReply" ADD COLUMN IF NOT EXISTS template JSONB;
CREATE TABLE IF NOT EXISTS "CrmResponseSample" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" UUID NOT NULL REFERENCES "CrmConversation"(id) ON DELETE RESTRICT,
  "outboundMessageId" UUID NOT NULL UNIQUE REFERENCES "CrmMessage"(id) ON DELETE RESTRICT,
  "profileId" INTEGER NOT NULL REFERENCES "PerfilVendedor"(id) ON DELETE RESTRICT,
  seconds DOUBLE PRECISION NOT NULL CHECK(seconds>=0), "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "CrmResponseSample_profile_idx" ON "CrmResponseSample"("profileId","createdAt");
-- Groups pilot is isolated from individual customers, assignment and sales.
CREATE TABLE IF NOT EXISTS "CrmGroup" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "wabaId" TEXT NOT NULL, "phoneNumberId" TEXT NOT NULL,
  "groupId" TEXT NOT NULL, name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','deleted')),
  "statusAt" TIMESTAMPTZ(3), "lastInboundAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(), "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  UNIQUE("wabaId","phoneNumberId","groupId")
);
CREATE TABLE IF NOT EXISTS "CrmGroupMessage" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "groupRecordId" UUID NOT NULL REFERENCES "CrmGroup"(id) ON DELETE RESTRICT,
  wamid TEXT, direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
  author TEXT NOT NULL, "participantId" TEXT, text TEXT NOT NULL,
  "sentAt" TIMESTAMPTZ(3) NOT NULL,
  "deliveryStatus" TEXT NOT NULL CHECK("deliveryStatus" IN ('queued','sending','accepted','sent','delivered','read','failed','uncertain')),
  "deliveryAt" TIMESTAMPTZ(3), "actorKey" TEXT, "requestId" UUID, fingerprint TEXT,
  "sendStartedAt" TIMESTAMPTZ(3), "postStartedAt" TIMESTAMPTZ(3), "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  UNIQUE("groupRecordId",wamid), UNIQUE("groupRecordId","actorKey","requestId"),
  CHECK(fingerprint IS NULL OR fingerprint ~ '^[a-f0-9]{64}$'),
  CHECK((direction='inbound' AND "participantId" IS NOT NULL AND "actorKey" IS NULL AND "requestId" IS NULL AND fingerprint IS NULL AND "sendStartedAt" IS NULL AND "postStartedAt" IS NULL)
    OR (direction='outbound' AND "participantId" IS NULL AND "actorKey" IS NOT NULL AND "requestId" IS NOT NULL AND fingerprint IS NOT NULL AND "sendStartedAt" IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS "CrmGroupMessage_group_sent_idx" ON "CrmGroupMessage"("groupRecordId","sentAt",id);
ALTER TABLE "CrmGroupMessage" ADD COLUMN IF NOT EXISTS attachment JSONB;
ALTER TABLE "CrmGroupMessage" ADD COLUMN IF NOT EXISTS "attachmentBytes" BYTEA;
ALTER TABLE "CrmGroupMessage" ADD COLUMN IF NOT EXISTS "uploadedMediaId" TEXT;
ALTER TABLE "CrmGroupMessage" ADD COLUMN IF NOT EXISTS "signatureMessageId" UUID;
ALTER TABLE "CrmGroupMessage" ADD COLUMN IF NOT EXISTS "auxiliaryFor" UUID;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='"CrmGroupMessage"'::regclass AND conname='CrmGroupMessage_signatureMessageId_fkey') THEN
    ALTER TABLE "CrmGroupMessage" ADD CONSTRAINT "CrmGroupMessage_signatureMessageId_fkey" FOREIGN KEY("signatureMessageId") REFERENCES "CrmGroupMessage"(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='"CrmGroupMessage"'::regclass AND conname='CrmGroupMessage_auxiliaryFor_fkey') THEN
    ALTER TABLE "CrmGroupMessage" ADD CONSTRAINT "CrmGroupMessage_auxiliaryFor_fkey" FOREIGN KEY("auxiliaryFor") REFERENCES "CrmGroupMessage"(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;
-- Notification metadata contains no customer text, numbers, names or tokens.
CREATE OR REPLACE FUNCTION conectamos_crm_conversation_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('conectamos_crm_changes',json_build_object('conversationId',NEW.id,'previousProfileId',CASE WHEN TG_OP='UPDATE' THEN OLD."assigneeProfileId" ELSE NULL END,'currentProfileId',NEW."assigneeProfileId")::text);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS conectamos_crm_conversation_change ON "CrmConversation";
CREATE TRIGGER conectamos_crm_conversation_change AFTER INSERT OR UPDATE ON "CrmConversation" FOR EACH ROW EXECUTE FUNCTION conectamos_crm_conversation_notify();
CREATE OR REPLACE FUNCTION conectamos_crm_child_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "CrmConversation" SET "updatedAt"=now() WHERE id=NEW."conversationId";
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS conectamos_crm_message_change ON "CrmMessage";
CREATE TRIGGER conectamos_crm_message_change AFTER INSERT OR UPDATE ON "CrmMessage" FOR EACH ROW EXECUTE FUNCTION conectamos_crm_child_notify();
CREATE OR REPLACE FUNCTION conectamos_crm_team_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_notify('conectamos_crm_changes','{"kind":"team"}'); RETURN NEW; END $$;
DROP TRIGGER IF EXISTS conectamos_crm_team_change ON "CrmAdvisor";
CREATE TRIGGER conectamos_crm_team_change AFTER INSERT OR UPDATE ON "CrmAdvisor" FOR EACH ROW EXECUTE FUNCTION conectamos_crm_team_notify();
-- Customer-facing branch information is independent from billing and administrative addresses.
CREATE TABLE IF NOT EXISTS "CrmStoreInvitation" (
  "sedeId" INTEGER PRIMARY KEY REFERENCES "Sede"(id) ON DELETE CASCADE,
  direccion TEXT NOT NULL CHECK(char_length(btrim(direccion)) BETWEEN 1 AND 220),
  informacion TEXT NOT NULL CHECK(char_length(btrim(informacion)) BETWEEN 1 AND 420),
  "imageBytes" BYTEA NOT NULL CHECK(octet_length("imageBytes") BETWEEN 1 AND 5242880),
  "imageMimeType" TEXT NOT NULL CHECK("imageMimeType" IN ('image/jpeg','image/png')),
  "imageSha256" TEXT NOT NULL CHECK("imageSha256" ~ '^[a-f0-9]{64}$'),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
COMMIT;
