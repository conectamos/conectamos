import 'server-only'
import prisma from '@/lib/prisma'
import {PILOT_HOLD_PATTERN} from './crm-pilot-auth'
import type {FixtureConfiguration} from './flow-fixture'
import type {SourceFacts} from './flow-fixture-read-source'
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
export async function readCurrentFixtureFacts(config:FixtureConfiguration,env=process.env){
 const conversationId=env.CRM_WHATSAPP_FLOW_FIXTURE_TEST_CONVERSATION_ID
 const marker=env.CRM_WHATSAPP_FLOW_FIXTURE_TEST_MARKER
 const authorizedAt=env.CRM_WHATSAPP_FLOW_FIXTURE_TEST_AUTHORIZED_AT
 const cohort=(env.MOVIL_PILOT_CONVERSATIONS??'').split(',').map(x=>x.trim().toLowerCase())
 if(!conversationId||!uuid.test(conversationId)||cohort.length!==5||new Set(cohort).size!==5||cohort.some(id=>!uuid.test(id))||
   cohort.includes(conversationId.toLowerCase())||!marker||marker.length<10||marker.length>100||!authorizedAt||
   !Number.isFinite(Date.parse(authorizedAt))||new Date(authorizedAt).toISOString()!==authorizedAt)throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
 // The existing CRM owns the original Meta message. Read only one pinned conversation.
 // No text, phone, names, contact list, or real-client data is returned.
 const facts=await prisma.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
  const rows=await tx.$queryRawUnsafe<{
   conversationId:string;crmVersion:number;crmInboundId:string;initialWamid:string;initialAt:Date;validMarker:boolean;
   newerInbound:boolean;outboundAfter:boolean;held:boolean
  }[]>(`SELECT c.id::text AS "conversationId",c.version AS "crmVersion",m.id::text AS "crmInboundId",m.wamid AS "initialWamid",m."sentAt" AS "initialAt",
       (SELECT count(*) FROM "CrmMessage" n WHERE n."conversationId"=c.id AND n.direction='inbound' AND n.text=$4 AND n."sentAt">=$5::timestamptz)=1 AS "validMarker",
       EXISTS(SELECT 1 FROM "CrmMessage" n WHERE n."conversationId"=c.id AND n.direction='inbound' AND n.id<>m.id AND n."sentAt">=m."sentAt") AS "newerInbound",
       EXISTS(SELECT 1 FROM "CrmMessage" n WHERE n."conversationId"=c.id AND n.direction='outbound' AND n."sentAt">=m."sentAt") AS "outboundAfter",
       EXISTS(SELECT 1 FROM "CrmMessage" n WHERE n."conversationId"=c.id AND n.direction='inbound' AND n."sentAt">=$5::timestamptz
         AND translate(lower(n.text),'áéíóúñü','aeiounu')~$7) AS "held"
    FROM "CrmConversation" c JOIN "CrmMessage" m ON m."conversationId"=c.id AND m.scope=c.scope
    WHERE c.id=$1::uuid AND c."wabaId"=$2 AND c."phoneNumberId"=$3 AND c."contactId"=$6
      AND (c.phone IS NULL OR regexp_replace(c.phone,'^\\+','','g')=$6) AND c."deletedAt" IS NULL AND c.status IN ('pending','open')
      AND m.direction='inbound' AND m.text=$4 AND m."sentAt">=$5::timestamptz AND m."createdAt">=$5::timestamptz
      AND m.attachment IS NULL AND m."sentAt"=c."lastInboundAt" AND m.wamid IS NOT NULL
    LIMIT 2`,conversationId,config.wabaId,config.phoneNumberId,marker,authorizedAt,config.testRecipient,PILOT_HOLD_PATTERN)
  if(rows.length!==1||rows[0].validMarker!==true||rows[0].newerInbound!==false||rows[0].outboundAfter!==false||rows[0].held!==false)
   throw new Error('FLOW_FIXTURE_SOURCE_READ_BLOCKED')
  const row=rows[0]
  return {conversationId:row.conversationId,crmVersion:row.crmVersion,crmInboundId:row.crmInboundId,initialWamid:row.initialWamid,
   initialAt:row.initialAt.toISOString(),recipientMatch:true,sourceOrigin:'conectamos-authenticated-meta-inbound',
   newerInbound:false,outboundAfter:false,held:false} satisfies SourceFacts
 },{isolationLevel:'RepeatableRead'})
 return {facts,conversationId,marker,authorizedAt}
}
