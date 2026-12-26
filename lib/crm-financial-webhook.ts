import "server-only";
import type { CrmDb } from "./crm-storage";
import type { MetaInboundMessage, MetaScope,MetaWebhookEvents } from "./crm-meta";
import type { FinancialConsentGuard, createFinancialConsentGate } from "./crm-financial-consent";
import {financialLinkEcho,financialContinuationEcho} from "./crm-financial-link-redaction";

type Gate = ReturnType<typeof createFinancialConsentGate>;
type CurrentInbound = {
  conversationId:string; messageId:string; version:number; contactId:string;
  lastInboundAt:Date|string; scope:MetaScope;
};

/** Trusted, transaction-local authority. Must resolve the approved current case/hold and actor under lock. */
export type FinancialWebhookAuthority = (
  tx:CrmDb, inbound:Readonly<CurrentInbound>
) => Promise<{gate:Gate;guard:FinancialConsentGuard}|null>;

export type FinancialIngestHook = (tx:CrmDb, conversationId:string, messageId:string,
  message:MetaInboundMessage,scope:MetaScope)=>Promise<void>;

export function financialButtonCandidate(message:MetaInboundMessage):boolean {
  return message.type==="text"&&!message.media&&!message.quickReply&&Boolean(message.replyToId)&&
    (message.text==="SÍ AUTORIZO"||message.text==="NO AUTORIZO");
}

/** Route only batches containing a financial interaction or a protected financial echo.
 * The normal Meta parser has already authenticated the raw message. This selector grants no authority. */
export function financialWebhookBatch(events:MetaWebhookEvents,raw:Uint8Array):boolean{
  if(events.echoes?.some(echo=>!!financialLinkEcho(echo.text)||!!financialContinuationEcho(echo.text)))return true;
  const candidates=new Map(events.messages.filter(financialButtonCandidate).map(message=>[message.id,message]));
  if(!candidates.size)return false;
  const obj=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
  const list=(value:unknown):unknown[]=>Array.isArray(value)?value:[];
  const root=obj(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)));
  for(const item of list(root.entry)){
    const entry=obj(item);if(entry.id!==events.scope.wabaId)continue;
    for(const changeItem of list(entry.changes)){
      const change=obj(changeItem),value=obj(change.value);
      if(change.field!=="messages"||obj(value.metadata).phone_number_id!==events.scope.phoneNumberId)continue;
      for(const rawMessage of list(value.messages)){
        const message=obj(rawMessage),interactive=obj(message.interactive),reply=obj(interactive.button_reply),context=obj(message.context);
        const verified=candidates.get(String(message.id));
        if(verified&&message.type==="interactive"&&interactive.type==="button_reply"&&typeof reply.id==="string"&&/^fin-auth-(yes|no):[a-f0-9]{32}$/.test(reply.id)&&
          reply.title===verified.text&&context.id===verified.replyToId)return true;
      }
    }
  }
  return false;
}

/** Called only during the existing CRM ingest transaction; the raw webhook never leaves this closure. */
export function createFinancialIngestHook(raw:Uint8Array, signature:string|null,
  resolve:FinancialWebhookAuthority, now=Date.now):FinancialIngestHook {
  const original=new Uint8Array(raw);
  return async (tx,conversationId,messageId,message,scope)=>{
    if(!financialButtonCandidate(message))return;
    const scopeKey=scope.wabaId+":"+scope.phoneNumberId;
    const [current]=await tx.$queryRawUnsafe<CurrentInbound[]>(`SELECT c.id AS "conversationId",m.id AS "messageId",c.version,c."contactId",c."lastInboundAt"
      FROM public."CrmConversation" c JOIN public."CrmMessage" m ON m."conversationId"=c.id
      WHERE c.id=$1::uuid AND c."deletedAt" IS NULL AND c.status<>'closed'
        AND c."wabaId"=$2 AND c."phoneNumberId"=$3 AND c.scope=$4 AND c."contactId"=$5
        AND m.id=$6::uuid AND m.wamid=$7 AND m.scope=$4 AND m.direction='inbound'
        AND m.text=$8 AND m."replyToWamid"=$9 AND m.attachment IS NULL
        AND EXISTS(SELECT 1 FROM public."CrmContactAlias" a WHERE a."conversationId"=c.id AND a.scope=$4 AND a."contactId"=$5)
        AND NOT EXISTS(SELECT 1 FROM public."CrmMessage" newer WHERE newer."conversationId"=c.id AND newer.direction='inbound' AND newer."readSequence">m."readSequence")
        FOR UPDATE OF c`,conversationId,scope.wabaId,scope.phoneNumberId,scopeKey,message.from,messageId,message.id,message.text,message.replyToId);
    if(!current||!Number.isSafeInteger(current.version))return;
    const age=now()-new Date(current.lastInboundAt).getTime();
    if(!Number.isFinite(age)||age<0||age>=86_400_000)return;
    const resolved=await resolve(tx,Object.freeze({...current,scope:Object.freeze({...scope})}));
    if(!resolved)return;
    const {gate,guard}=resolved;
    if(guard.conversationId!==conversationId||guard.sourceVersion!==current.version||guard.recipient!==current.contactId||
      guard.scope.wabaId!==scope.wabaId||guard.scope.phoneNumberId!==scope.phoneNumberId)return;
    const matching=gate.parseWebhook(original,signature).filter(event=>event.inboundWamid===message.id);
    if(matching.length!==1)return;
    await gate.recordDecision(tx,guard,matching[0]);
  };
}
