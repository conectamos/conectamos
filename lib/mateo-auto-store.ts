import "server-only";
import {randomUUID} from "node:crypto";
import type {CrmDb,CrmDatabase} from "./crm-storage";
import {createCrmStore} from "./crm-storage";
import {CRM_REPLY_LEASE_MS} from "./crm-core";
import type {MetaScope,MetaSendInput,MetaSendReceipt} from "./crm-meta";
import {MATEO_AUTO_ACTOR,MATEO_AUTO_NAME,MATEO_AUTO_DRAFT,MATEO_AUTO_MARKER,
  MateoAutoError,mateoAutoActive,mateoAutoRecipientDigest,same,mateoAutoReferences,mateoAutoRequestId,mateoAutoFingerprint,mateoAutoMessageRef,matchesMateoAutoRequest,
  type MateoAutoConfig,type MateoAutoRequest,type MateoAutoReceipt,type MateoAutoRefs} from "./mateo-auto-contract";

type MarkerRow={id:string;version:number;status:string;recipient:string;scope:string;phoneNumberId:string;wabaId:string;lastInboundAt:Date|string|null;inboundId:string;inboundAt:Date|string;
  inboundCreatedAt:Date|string;inboundWamid:string|null;uniqueMarker:boolean;latest:boolean;attachment:boolean;hold:boolean;
  outgoing:boolean;unresolved:boolean;priorWelcome:boolean;fiveScoped:boolean;canonicalAlias:boolean;excludedRecipient:boolean;previousBinding:boolean};
type ExistingRow={id:string;requestId:string;contactId:string;conversationId:string;conversationVersion:number;fingerprint:string;authorName:string;text:string;phoneNumberId:string;wabaId:string;
  actorKey:string;wamid:string|null;status:MateoAutoReceipt["deliveryStatus"];leaseToken:string|null;leaseUntil:Date|string|null;sendStartedAt:Date|string|null;
  acceptedAt:Date|string|null;messageId:string;messageWamid:string|null;messageText:string;messageAuthor:string|null;messageStatus:string;messageSentAt:Date|string;replyToWamid:string|null;
  messageScope:string;messageReplyToWamid:string|null;attempts:number};
type Reservation={attempt:MetaSendInput;leaseToken:string;refs:MateoAutoRefs;inboundId:string};
const day=86_400_000;
const holdPattern="(^|[^a-z])(stop|salir|basta|no autorizo|rechazar|no me interesa|no me (escriban|escribas|contacten|contactes|llamen|llames)|no quiero (mensajes|que me escriban|que me contacten|continuar|seguir)|retiro (mi )?consentimiento|revoco (mi )?consentimiento|atencion humana|asesor humano|hablar con (una )?persona|hablar con (un )?humano)([^a-z]|$)";
const positive=new Set(["accepted","sent","delivered","read"]);
const statuses=new Set(["accepted","sent","delivered","read","queued","sending","uncertain","failed"]);
const validWamid=(v:string|null):v is string=>!!v&&/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(v);
const ms=(v:Date|string|null)=>v?new Date(v).getTime():NaN;
const options={isolationLevel:"ReadCommitted" as const,timeout:30000,maxWait:10000};
const blocked=()=>new MateoAutoError(409);

/** Exactly one authorized conversation and marker; never projects the other five conversations or recipient values. */
async function marker(tx:CrmDb,config:MateoAutoConfig,scope:MetaScope,omit?:{messageId:string;replyId:string}):Promise<MarkerRow|null>{
  const [row]=await tx.$queryRawUnsafe<MarkerRow[]>(`SELECT c.id,c.version,c.status,c."contactId" AS recipient,c.scope,c."phoneNumberId",c."wabaId",c."lastInboundAt",
    i.id AS "inboundId",i."sentAt" AS "inboundAt",i."createdAt" AS "inboundCreatedAt",i.wamid AS "inboundWamid",
    (SELECT count(*)=1 FROM "CrmMessage" m WHERE m."conversationId"=c.id AND m.scope=c.scope AND m.direction='inbound'
      AND m.text=$5 AND m."sentAt">=$2::timestamptz AND m."createdAt">=$2::timestamptz) AS "uniqueMarker",
    NOT EXISTS(SELECT 1 FROM "CrmMessage" n WHERE n."conversationId"=c.id AND n.scope=c.scope AND n.direction='inbound'
      AND (n."readSequence">i."readSequence" OR n."sentAt">i."sentAt")) AS latest,
    (i.attachment IS NOT NULL OR i."attachmentBytes" IS NOT NULL) AS attachment,
    EXISTS(SELECT 1 FROM "CrmMessage" h WHERE h."conversationId"=c.id AND h.scope=c.scope AND h.direction='inbound'
      AND h."createdAt">=$2::timestamptz AND h."sentAt">=$2::timestamptz AND translate(lower(h.text),'áéíóúñü','aeiounu')~$9) AS hold,
    EXISTS(SELECT 1 FROM "CrmMessage" o WHERE o."conversationId"=c.id AND o.scope=c.scope AND o.direction='outbound'
      AND ($7::uuid IS NULL OR o.id<>$7::uuid) AND (o."readSequence">i."readSequence" OR o."sentAt">=i."sentAt")) AS outgoing,
    EXISTS(SELECT 1 FROM "CrmReply" r WHERE r."conversationId"=c.id AND r.status IN ('queued','sending','uncertain')
      AND ($10::uuid IS NULL OR r.id<>$10::uuid)) AS unresolved,
    EXISTS(SELECT 1 FROM "CrmMessage" o WHERE o."conversationId"=c.id AND o.scope=c.scope AND o.direction='outbound'
      AND o."sentAt"<i."sentAt" AND o."deliveryStatus" IN ('accepted','sent','delivered','read')) AS "priorWelcome",
    (SELECT count(*)=5 FROM "CrmConversation" s WHERE s.id=ANY($8::uuid[]) AND s."deletedAt" IS NULL AND s.scope=c.scope
      AND s."phoneNumberId"=c."phoneNumberId" AND s."wabaId"=c."wabaId"
      AND EXISTS(SELECT 1 FROM "CrmContactAlias" sa WHERE sa."conversationId"=s.id AND sa.scope=s.scope AND sa."contactId"=s."contactId")) AS "fiveScoped",
    EXISTS(SELECT 1 FROM "CrmContactAlias" a WHERE a."conversationId"=c.id AND a.scope=c.scope AND a."contactId"=c."contactId") AS "canonicalAlias",
    (CASE WHEN $11::uuid IS NULL THEN false ELSE
      ((c."contactId" ~ '^[1-9][0-9]{6,14}$' AND right(c."contactId",4)=$12
        AND (c.phone IS NULL OR (c.phone ~ '^\\+[1-9][0-9]{6,14}$' AND substring(c.phone FROM 2)=c."contactId")))
       OR (c."contactId" !~ '^[1-9][0-9]{6,14}$' AND c.phone ~ '^\\+[1-9][0-9]{6,14}$' AND right(c.phone,4)=$12))
      AND EXISTS(SELECT 1 FROM "CrmMessage" prior WHERE prior.id=$11::uuid AND prior."conversationId"=c.id AND prior.scope=c.scope AND prior.direction='inbound'
        AND prior.text='PRUEBA MATEO V3' AND prior.wamid ~ '^wamid\\.[A-Za-z0-9_+/=.-]+$' AND length(prior.wamid)<=506 AND prior."sentAt"<$2::timestamptz AND prior."createdAt"<$2::timestamptz
        AND prior."readSequence"<i."readSequence" AND prior.attachment IS NULL AND prior."attachmentBytes" IS NULL
        AND (SELECT count(*)=1 FROM "CrmMessage" oldReply WHERE oldReply."conversationId"=c.id AND oldReply.scope=c.scope
          AND oldReply.direction='outbound' AND oldReply."replyToWamid"=prior.wamid)
        AND EXISTS(SELECT 1 FROM "CrmMessage" oldReply JOIN "CrmReply" oldReceipt ON oldReceipt."messageId"=oldReply.id
          WHERE oldReply."conversationId"=c.id AND oldReply.scope=c.scope AND oldReply.direction='outbound' AND oldReply."replyToWamid"=prior.wamid
            AND oldReply.wamid ~ '^wamid\\.[A-Za-z0-9_+/=.-]+$' AND length(oldReply.wamid)<=506 AND oldReply."deliveryStatus" IN ('delivered','read')
            AND oldReply."sentAt">=prior."sentAt" AND oldReply."sentAt"<$2::timestamptz AND oldReply."readSequence"<i."readSequence"
            AND oldReceipt."conversationId"=c.id AND oldReceipt."contactId"=c."contactId" AND oldReceipt."wabaId"=c."wabaId" AND oldReceipt."phoneNumberId"=c."phoneNumberId"
            AND oldReceipt."replyToWamid"=prior.wamid AND oldReceipt.wamid=oldReply.wamid AND oldReceipt.status IN ('delivered','read') AND oldReceipt."acceptedAt" IS NOT NULL
            AND oldReceipt."acceptedAt"<$2::timestamptz AND oldReceipt.text=oldReply.text AND oldReceipt."authorName"=oldReply.author
            AND oldReceipt."userId">0 AND (oldReceipt."actorKey"='admin:'||oldReceipt."userId"::text OR oldReceipt."actorKey"='profile:'||oldReceipt."profileId"::text)
            AND oldReceipt.attachment IS NULL AND oldReceipt."attachmentBytes" IS NULL AND oldReceipt.template IS NULL
            AND oldReply.attachment IS NULL AND oldReply."attachmentBytes" IS NULL
            AND (oldReply.text=$13 OR oldReply.text=oldReceipt."authorName"||':'||E'\\n'||$13)))
      END) AS "previousBinding",
    EXISTS(SELECT 1 FROM "CrmConversation" s WHERE s.id=ANY($8::uuid[]) AND (s."contactId"=c."contactId"
      OR (c.phone IS NOT NULL AND (s.phone=c.phone OR c.phone='+'||s."contactId")) OR (s.phone IS NOT NULL AND s.phone='+'||c."contactId")
      OR EXISTS(SELECT 1 FROM "CrmContactAlias" a JOIN "CrmContactAlias" b ON b."contactId"=a."contactId" AND b.scope=a.scope
      WHERE a."conversationId"=c.id AND b."conversationId"=s.id AND a.scope=c.scope)
      OR EXISTS(SELECT 1 FROM "CrmContactAlias" a WHERE a."conversationId"=s.id AND a.scope=c.scope AND a."contactId"=c."contactId")
      OR EXISTS(SELECT 1 FROM "CrmContactAlias" a WHERE a."conversationId"=c.id AND a.scope=c.scope AND a."contactId"=s."contactId"))) AS "excludedRecipient"
    FROM "CrmConversation" c JOIN LATERAL(SELECT m.* FROM "CrmMessage" m WHERE m."conversationId"=c.id AND m.scope=c.scope
      AND m.direction='inbound' AND m.text=$5 AND m."createdAt">=$2::timestamptz AND m."sentAt">=$2::timestamptz
      AND ($6::uuid IS NULL OR m.id=$6::uuid) ORDER BY m."readSequence" DESC LIMIT 1) i ON true
    WHERE c.id=$1::uuid AND c."deletedAt" IS NULL AND c."wabaId"=$3 AND c."phoneNumberId"=$4 AND c.scope=$3||':'||$4`,
    config.conversationId,new Date(config.start).toISOString(),scope.wabaId,scope.phoneNumberId,MATEO_AUTO_MARKER,config.inboundId,
    omit?.messageId??null,config.excluded,holdPattern,omit?.replyId??null,config.previousInboundId,config.recipientSuffix,MATEO_AUTO_DRAFT);
  return row??null;
}

function exactIdentity(row:MarkerRow,config:MateoAutoConfig){
  return row.id===config.conversationId&&row.fiveScoped===true&&row.canonicalAlias===true&&row.excludedRecipient===false&&row.uniqueMarker===true&&
    typeof row.recipient==="string"&&(config.recipientDigest!==null?same(mateoAutoRecipientDigest(row.recipient,config.key),config.recipientDigest):
      config.previousInboundId!==null&&row.previousBinding===true)&&validWamid(row.inboundWamid)&&
    (!config.inboundId||row.inboundId===config.inboundId)&&row.attachment===false;
}
function mayReply(row:MarkerRow,config:MateoAutoConfig,now:number,welcomeRequired:boolean){
  const inbound=ms(row.inboundAt),created=ms(row.inboundCreatedAt),last=ms(row.lastInboundAt);
  return exactIdentity(row,config)&&mateoAutoActive(config,now)&&row.latest===true&&row.hold===false&&row.outgoing===false&&row.unresolved===false&&
    (row.status==="open"||row.status==="pending")&&Number.isSafeInteger(row.version)&&row.version>0&&(!config.sourceVersion||row.version===config.sourceVersion)&&
    Number.isFinite(inbound)&&Number.isFinite(created)&&Number.isFinite(last)&&inbound>=config.start&&created>=config.start&&inbound<=now&&created<=now&&
    last===inbound&&last+day>now+120_000&&(!welcomeRequired||row.priorWelcome===true);
}
async function existing(tx:CrmDb,config:MateoAutoConfig,source:MarkerRow):Promise<ExistingRow|null>{
  const [row]=await tx.$queryRawUnsafe<ExistingRow[]>(`SELECT r.id,r."requestId",r."contactId",r."conversationId",r."conversationVersion",r.fingerprint,r."authorName",r.text,
    r."actorKey",r.wamid,r.status,r."leaseToken",r."leaseUntil",r."sendStartedAt",r."acceptedAt",r."messageId",r."replyToWamid",r.attempts,r."phoneNumberId",r."wabaId",
    m.wamid AS "messageWamid",m.text AS "messageText",m.author AS "messageAuthor",m."deliveryStatus" AS "messageStatus",m."sentAt" AS "messageSentAt",
    m.scope AS "messageScope",m."replyToWamid" AS "messageReplyToWamid"
    FROM "CrmReply" r JOIN "CrmMessage" m ON m.id=r."messageId" AND m."conversationId"=r."conversationId" AND m.direction='outbound'
    WHERE r."actorKey"=$1 AND r."requestId"=$2::uuid`,MATEO_AUTO_ACTOR,mateoAutoRequestId(config.conversationId,source.inboundId));
  return row??null;
}
function receipt(row:ExistingRow,source:MarkerRow,config:MateoAutoConfig):MateoAutoReceipt{
  const refs=mateoAutoReferences(config,source.inboundId,row.conversationVersion),sent=positive.has(row.status);
  if(!exactIdentity(source,config)||row.actorKey!==MATEO_AUTO_ACTOR||row.conversationId!==config.conversationId||row.contactId!==source.recipient||
    row.replyToWamid!==source.inboundWamid||row.messageReplyToWamid!==source.inboundWamid||row.phoneNumberId!==source.phoneNumberId||row.wabaId!==source.wabaId||
    row.messageScope!==source.scope||row.fingerprint!==mateoAutoFingerprint(refs)||row.authorName!==MATEO_AUTO_NAME||row.messageAuthor!==MATEO_AUTO_NAME||
    row.text!==MATEO_AUTO_DRAFT||row.messageText!==MATEO_AUTO_DRAFT||row.messageStatus!==row.status||row.attempts!==1||!statuses.has(row.status)||
    !Number.isSafeInteger(row.conversationVersion)||row.conversationVersion<1||(config.sourceVersion!==null&&row.conversationVersion!==config.sourceVersion)||
    (sent&&(!validWamid(row.wamid)||row.wamid!==row.messageWamid||!Number.isFinite(ms(row.acceptedAt))||!Number.isFinite(ms(row.sendStartedAt))||!Number.isFinite(ms(row.messageSentAt)))))
    throw blocked();
  return {...refs,status:sent?"accepted":row.status as "queued"|"sending"|"uncertain"|"failed",deliveryStatus:row.status,
    messageRef:sent?mateoAutoMessageRef(row.messageId,config.key):null,sentAt:sent?new Date(row.messageSentAt).toISOString():null};
}
function event(row:MarkerRow,config:MateoAutoConfig){
  return {schemaVersion:1,source:"CONECTAMOS CRM",purpose:"campaign-financing-auto-test",campaignRef:"FINANCIACION-V3",
    ...mateoAutoReferences(config,row.inboundId,row.version),channel:"whatsapp",direction:"inbound",receivedAt:new Date(row.inboundAt).toISOString(),text:MATEO_AUTO_MARKER,
    consent:{state:"granted",evidenceRef:config.evidenceRef,expiresAt:new Date(Math.min(config.expires,config.consentExpires)).toISOString()},
    messaging:{canReply:true,windowExpiresAt:new Date(ms(row.lastInboundAt)+day).toISOString()},attribution:{sourceType:"test",adId:null}};
}

export function createMateoAutoStore(db:CrmDatabase,scope:MetaScope,now=()=>new Date(),welcomeRequired=false,cutoverConfirmed=false){
  const crm=createCrmStore(db,{scope,now});
  async function lock(tx:CrmDb,config:MateoAutoConfig){
    const [row]=await tx.$queryRawUnsafe<{id:string}[]>(`SELECT id FROM "CrmConversation" WHERE id=$1::uuid AND "deletedAt" IS NULL AND "wabaId"=$2 AND "phoneNumberId"=$3 FOR UPDATE`,
      config.conversationId,scope.wabaId,scope.phoneNumberId);
    if(!row)throw blocked();
  }
  return Object.freeze({
    async read(config:MateoAutoConfig){
      const row=await marker(db,config,scope);
      if(!row||!exactIdentity(row,config))return {event:null,receipt:null};
      const prior=await existing(db,config,row);
      if(prior)return {event:null,receipt:receipt(prior,row,config)};
      return {event:cutoverConfirmed&&mayReply(row,config,now().getTime(),welcomeRequired)?event(row,config):null,receipt:null};
    },
    async reserve(config:MateoAutoConfig,request:MateoAutoRequest,current:()=>boolean):Promise<{reservation:Reservation|null;receipt:MateoAutoReceipt|null}>{
      return db.$transaction(async tx=>{
        await lock(tx,config);
        const row=await marker(tx,config,scope);
        if(!current()||!row||!exactIdentity(row,config))throw blocked();
        const prior=await existing(tx,config,row);
        if(prior){
          const found=receipt(prior,row,config);
          if(!matchesMateoAutoRequest(request,found))throw blocked();
          return {reservation:null,receipt:found};
        }
        const at=now(),refs=mateoAutoReferences(config,row.inboundId,row.version);
        if(!cutoverConfirmed||!mayReply(row,config,at.getTime(),welcomeRequired)||!matchesMateoAutoRequest(request,refs))throw blocked();
        const id=randomUUID(),messageId=randomUUID(),leaseToken=randomUUID(),requestId=mateoAutoRequestId(config.conversationId,row.inboundId);
        await tx.$queryRawUnsafe(`INSERT INTO "CrmMessage"(id,"conversationId",scope,direction,text,author,"sentAt","deliveryStatus","replyToWamid") VALUES
          ($1::uuid,$2::uuid,$3,'outbound',$4,$5,$6::timestamptz,'queued',$7) RETURNING id`,
          messageId,config.conversationId,scope.wabaId+":"+scope.phoneNumberId,MATEO_AUTO_DRAFT,MATEO_AUTO_NAME,at,row.inboundWamid);
        await tx.$queryRawUnsafe(`INSERT INTO "CrmReply"(id,"conversationId","requestId","actorKey","userId","authorName",fingerprint,"conversationVersion",
          "phoneNumberId","wabaId","contactId",text,"replyToWamid","messageId","createdAt","updatedAt","leaseToken","leaseUntil",attempts)
          VALUES($1::uuid,$2::uuid,$3::uuid,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13::uuid,$14::timestamptz,$14::timestamptz,$15::uuid,$16::timestamptz,1) RETURNING id`,
          id,config.conversationId,requestId,MATEO_AUTO_ACTOR,MATEO_AUTO_NAME,mateoAutoFingerprint(refs),row.version,scope.phoneNumberId,scope.wabaId,row.recipient,
          MATEO_AUTO_DRAFT,row.inboundWamid,messageId,at,leaseToken,new Date(at.getTime()+CRM_REPLY_LEASE_MS));
        await tx.$queryRawUnsafe(`INSERT INTO "CrmAudit"("conversationId","actorKey",action,metadata,"createdAt") VALUES($1::uuid,$2,'MATEO_AUTO_RESERVED',$3::jsonb,$4::timestamptz) RETURNING id`,
          config.conversationId,MATEO_AUTO_ACTOR,JSON.stringify({replyId:id,requestRef:refs.requestRef}),at);
        const attempt={recipient:row.recipient,attemptId:id,lastInboundAt:new Date(row.lastInboundAt!).toISOString(),replyToId:row.inboundWamid!,cutoverConfirmed};
        return {reservation:{attempt,leaseToken,refs,inboundId:row.inboundId},receipt:null};
      },options);
    },
    async beforePosting(config:MateoAutoConfig,reservation:Reservation,current:()=>boolean){
      await db.$transaction(async tx=>{
        await lock(tx,config);
        const [own]=await tx.$queryRawUnsafe<{messageId:string}[]>(`SELECT "messageId" FROM "CrmReply" WHERE id=$1::uuid AND "actorKey"=$2`,
          reservation.attempt.attemptId,MATEO_AUTO_ACTOR);
        if(!own)throw blocked();
        const row=await marker(tx,config,scope,{messageId:own.messageId,replyId:reservation.attempt.attemptId}),at=now();
        if(!current()||!row||row.inboundId!==reservation.inboundId||!mayReply(row,config,at.getTime(),welcomeRequired)||
          row.recipient!==reservation.attempt.recipient||row.inboundWamid!==reservation.attempt.replyToId||row.version!==reservation.refs.sourceVersion)throw blocked();
        const stored=await existing(tx,config,row);
        if(!stored||stored.id!==reservation.attempt.attemptId||stored.leaseToken!==reservation.leaseToken||ms(stored.leaseUntil)<=at.getTime()||
          stored.sendStartedAt!==null||stored.status!=="queued"||stored.fingerprint!==mateoAutoFingerprint(reservation.refs)||stored.attempts!==1)throw blocked();
        receipt(stored,row,config); // check exact narrow durable identity/text before posting
        const [updated]=await tx.$queryRawUnsafe<{messageId:string}[]>(`UPDATE "CrmReply" SET status='sending',"sendStartedAt"=$2::timestamptz,"updatedAt"=$2::timestamptz
          WHERE id=$1::uuid AND "leaseToken"=$3::uuid AND status='queued' AND "sendStartedAt" IS NULL AND attempts=1 RETURNING "messageId"`,
          stored.id,at,reservation.leaseToken);
        if(!updated)throw blocked();
        await tx.$queryRawUnsafe(`UPDATE "CrmMessage" SET "deliveryStatus"='sending' WHERE id=$1::uuid RETURNING id`,updated.messageId);
      },options);
    },
    async accept(reservation:Reservation,value:MetaSendReceipt){
      if(value.recipient!==reservation.attempt.recipient||!validWamid(value.providerMessageId))throw blocked();
      await crm.acceptReply(reservation.attempt.attemptId,reservation.leaseToken,value.providerMessageId);
    },
    async fail(reservation:Reservation,uncertain:boolean){
      await crm.failReply(reservation.attempt.attemptId,reservation.leaseToken,{uncertain,code:uncertain?"MATEO_ACK_PENDING":"MATEO_SEND_BLOCKED"});
    },
  });
}
