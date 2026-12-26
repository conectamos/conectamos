import "server-only";
import type { CrmDb } from "./crm-storage";
import type { FinancialTransportBinding } from "./crm-financial-entrypoints";
import { FINANCIAL_LINK_DISPLAY } from "./crm-financial-entrypoints";
import { FINANCIAL_CONTINUATION_DISPLAY,sameContinuationPermit,type FinancialContinuationPermit } from "./crm-financial-continuation";
import { createHash,randomBytes } from "node:crypto";
import { assertNativeReuseMaySend,assertPilotMaySend } from "./crm-pilot-inbound";
import { PILOT_ACTOR_KEY,readPilotConfig } from "./crm-pilot-auth";

type BoundReply={id:string;messageId:string;requestId:string;inboundId:string;text:string;sourceVersion:number};
const invalid=()=>new Error("Reserva dedicada de piloto sin vinculación verificable.");
type FinancialPermit={inboundId:string;continuationPermit?:FinancialContinuationPermit};
export type FinancialReservationAuthority=(tx:CrmDb,binding:Readonly<FinancialTransportBinding>,phase:"reserve"|"posting"|"reconcile")=>Promise<FinancialPermit|null>;
export function authorizedFinancialBinding(binding:Readonly<FinancialTransportBinding>,permit:FinancialPermit|null):permit is FinancialPermit{
  if(!permit)return false;
  return binding.kind!=="financial-continuation-link"||!!binding.continuationEvidence&&sameContinuationPermit(binding.continuationEvidence,permit.continuationPermit);
}
const ref=(kind:string)=>new RegExp("^MFIN-"+kind+"-[a-f0-9]{32}$");
export function assertFinancialDisplay(binding:Readonly<FinancialTransportBinding>){
  const text=binding.displayText;
  if(typeof text!=="string"||!text.length||text.length>1024||text!==text.trim()||text!==text.normalize("NFC")||
    /[\u0000-\u0009\u000b-\u001f\u007f]/.test(text)||/https?:\/\/|www\./i.test(text)||!/^[a-f0-9]{64}$/.test(binding.payloadDigest))throw invalid();
  if(binding.kind==="financial-consent"&&!binding.returnEvidence&&!binding.linkDeliveryRef&&!binding.continuationEvidence)return;
  if(binding.kind==="financial-capture-link"&&text===FINANCIAL_LINK_DISPLAY&&ref("D").test(binding.linkDeliveryRef??"")&&!binding.returnEvidence&&!binding.continuationEvidence)return;
  const continuation=binding.continuationEvidence;
  if(binding.kind==="financial-continuation-link"&&text===FINANCIAL_CONTINUATION_DISPLAY&&!binding.linkDeliveryRef&&!binding.returnEvidence&&continuation&&
    continuation.operation==="financial-continuation-link"&&ref("N").test(continuation.continuationRef)&&ref("B").test(continuation.draftRef)&&
    ref("D").test(continuation.deliveryRef)&&["capture-flow","institutional-existing"].includes(continuation.source)&&
    [continuation.actDigest,continuation.authorizationDigest,continuation.draftBindingDigest,continuation.holderBindingDigest,continuation.assessmentBindingDigest].every(value=>/^[a-f0-9]{64}$/.test(value)))return;
  const r=binding.returnEvidence;
  if(binding.kind==="financial-return"&&!binding.linkDeliveryRef&&!binding.continuationEvidence&&r&&text.length<=420&&r.caseRef===binding.caseRef&&r.consentRef===binding.consentRef&&
    r.bodyDigest===binding.payloadDigest&&createHash("sha256").update(text,"utf8").digest("hex")===binding.payloadDigest&&
    ref("R").test(r.resultRef)&&ref("U").test(r.resumeRef)&&ref("V").test(r.scopeRef)&&!/[0-9]{8,}/.test(text)&&
    !/c[eé]dula|contrase[nñ]a|codigo de seguridad|datos bancarios/i.test(text))return;
  throw invalid();
}

/** Verify the immutable consent/link/result evidence before writing the shared outbox row. */
export async function assertFinancialSource(tx:CrmDb,binding:Readonly<FinancialTransportBinding>,now:Date){
  assertFinancialDisplay(binding);
  const [row]=await tx.$queryRawUnsafe<{valid:boolean}[]>(`SELECT true AS valid FROM public."CrmFinancialConsentChallenge" c
    LEFT JOIN public."CrmFinancialConsentDecision" d ON d."consentRef"=c."consentRef"
    LEFT JOIN public."CrmFinancialConsentLinkDelivery" l ON l."consentRef"=c."consentRef" AND l."caseRef"=c."caseRef"
    LEFT JOIN public."CrmFinancialConsentContinuationDelivery" x ON x."consentRef"=c."consentRef" AND x."caseRef"=c."caseRef" AND x."continuationRef"=$13
    WHERE c."caseRef"=$1 AND c."consentRef"=$2 AND c."conversationId"=$3::uuid AND c."expiresAt">$4::timestamptz AND
    (($5='financial-consent' AND c."sourceVersion"=$6 AND c."payloadDigest"=$7 AND c."policyText"=$8)
    OR ($5='financial-capture-link' AND c."consentVersion"='risk-finser-v1' AND d.decision='granted' AND l."deliveryRef"=$9 AND l."linkDigest"=$7 AND l."expiresAt">$4::timestamptz)
    OR ($5='financial-continuation-link' AND d.decision='granted' AND x."deliveryRef"=$14 AND x."draftRef"=$15
      AND x."linkDigest"=$7 AND x."actDigest"=c."actDigest" AND x."authorizationDigest"=d."authorizationDigest"
      AND x."actDigest"=$16 AND x."authorizationDigest"=$17 AND x.source=$18 AND x."draftBindingDigest"=$19 AND x."holderBindingDigest"=$20
      AND x."assessmentBindingDigest"=$21 AND x."expiresAt"=$22::timestamptz AND x."expiresAt">$4::timestamptz
      AND (c."consentVersion"='risk-finser-v1' OR (c."consentVersion"='reuse-finser-v1' AND x.source='institutional-existing'))
      AND EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" t JOIN public."CrmReply" r ON r.id=t."replyId" WHERE t."caseRef"=c."caseRef"
        AND t."consentRef"=c."consentRef" AND t.kind='financial-consent' AND r."conversationId"=c."conversationId" AND r.wamid IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r.status IN ('accepted','sent','delivered','read'))
      AND (x.source='institutional-existing' OR (x.source='capture-flow' AND EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" t JOIN public."CrmReply" r ON r.id=t."replyId"
        WHERE t."caseRef"=c."caseRef" AND t."consentRef"=c."consentRef" AND t.kind='financial-capture-link' AND r."conversationId"=c."conversationId" AND r.wamid IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r.status IN ('accepted','sent','delivered','read')))))
    OR ($5='financial-return' AND d.decision='granted' AND c."actDigest"=$10 AND d."authorizationDigest"=$11
      AND $12::timestamptz>$4::timestamptz AND EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" prior
        JOIN public."CrmReply" reply ON reply.id=prior."replyId"
        LEFT JOIN public."CrmFinancialConsentContinuationDelivery" continuation ON continuation."continuationRef"=prior."continuationRef" AND continuation."deliveryRef"=prior."continuationDeliveryRef"
        WHERE prior."caseRef"=c."caseRef" AND prior."consentRef"=c."consentRef" AND reply."conversationId"=c."conversationId"
        AND ((c."consentVersion"='risk-finser-v1' AND prior.kind='financial-capture-link' AND prior."linkDeliveryRef"=l."deliveryRef")
          OR (prior.kind='financial-continuation-link' AND continuation."caseRef"=c."caseRef" AND continuation."consentRef"=c."consentRef" AND continuation."actDigest"=c."actDigest" AND continuation."authorizationDigest"=d."authorizationDigest"
            AND (c."consentVersion"='risk-finser-v1' OR (c."consentVersion"='reuse-finser-v1' AND continuation.source='institutional-existing'))))
        AND reply.status IN ('accepted','sent','delivered','read') AND reply.wamid IS NOT NULL)))`,
    binding.caseRef,binding.consentRef,binding.conversationId,now,binding.kind,binding.sourceVersion,binding.payloadDigest,binding.displayText,
    binding.linkDeliveryRef??null,binding.returnEvidence?.actDigest??null,binding.returnEvidence?.authorizationDigest??null,binding.returnEvidence?.expiresAt??null,
    binding.continuationEvidence?.continuationRef??null,binding.continuationEvidence?.deliveryRef??null,binding.continuationEvidence?.draftRef??null,
    binding.continuationEvidence?.actDigest??null,binding.continuationEvidence?.authorizationDigest??null,binding.continuationEvidence?.source??null,
    binding.continuationEvidence?.draftBindingDigest??null,binding.continuationEvidence?.holderBindingDigest??null,binding.continuationEvidence?.assessmentBindingDigest??null,binding.continuationEvidence?.expiresAt??null);
  if(!row)throw invalid();
}

export async function insertFinancialBinding(tx:CrmDb,binding:Readonly<FinancialTransportBinding>,replyId:string,inboundId:string,now:Date){
  const receiptRef="MFIN-E-"+randomBytes(16).toString("hex"),messageRef="MFIN-M-"+randomBytes(16).toString("hex");
  await tx.$queryRawUnsafe(`INSERT INTO public."CrmFinancialConsentTransport"("caseRef","consentRef",kind,"replyId","inboundId","payloadDigest","sourceVersion","linkDeliveryRef","displayText","returnEvidence","resultRef","resumeRef","receiptRef","messageRef","createdAt","continuationRef","continuationDeliveryRef","continuationEvidence")
    VALUES($1,$2,$3,$4::uuid,$5::uuid,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15::timestamptz,$16,$17,$18::jsonb) RETURNING "replyId"`,
    binding.caseRef,binding.consentRef,binding.kind,replyId,inboundId,binding.payloadDigest,binding.sourceVersion,binding.linkDeliveryRef??null,binding.displayText,
    binding.returnEvidence?JSON.stringify(binding.returnEvidence):null,binding.returnEvidence?.resultRef??null,binding.returnEvidence?.resumeRef??null,receiptRef,messageRef,now,
    binding.continuationEvidence?.continuationRef??null,binding.continuationEvidence?.deliveryRef??null,binding.continuationEvidence?JSON.stringify(binding.continuationEvidence):null);
  return {receiptRef,messageRef};
}

/**
 * Invoke inside the future financial extension to CRM beforeSend, with the normal
 * conversation lock and lease, before either sending marker is committed.
 * The existing pilot guard takes the same quota lock/counts CrmReply for both lanes.
 * This helper does not mark a row as sending or authorize a financial case itself.
 */
export async function assertFinancialOutboxBinding(tx:CrmDb,binding:Readonly<FinancialTransportBinding>,
  replyId:string,leaseToken:string,authorize:FinancialReservationAuthority,now=new Date(),nativeReuseOnly=false):Promise<void>{
  const config=readPilotConfig(now);
  if(!config.ids.includes(binding.conversationId)||config.paused.includes(binding.conversationId))throw invalid();
  const [row]=await tx.$queryRawUnsafe<BoundReply[]>(`SELECT r.id,r."messageId",r."requestId",r.text,b."inboundId",b."sourceVersion"
    FROM public."CrmFinancialConsentTransport" b
    JOIN public."CrmReply" r ON r.id=b."replyId"
    JOIN public."CrmConversation" c ON c.id=r."conversationId"
    JOIN public."CrmMessage" m ON m.id=b."inboundId" AND m."conversationId"=c.id AND m.direction='inbound' AND r."replyToWamid"=m.wamid
    JOIN public."CrmFinancialConsentChallenge" challenge ON challenge."caseRef"=b."caseRef" AND challenge."consentRef"=b."consentRef" AND challenge."conversationId"=c.id
    LEFT JOIN public."CrmFinancialConsentLinkDelivery" link ON link."deliveryRef"=b."linkDeliveryRef" AND link."caseRef"=b."caseRef" AND link."consentRef"=b."consentRef"
    WHERE b."caseRef"=$1 AND b."consentRef"=$2 AND b.kind=$3 AND c.id=$4::uuid AND b."sourceVersion"=$5 AND c.version=$5
      AND r."conversationVersion"=$5 AND r."contactId"=$6 AND b."payloadDigest"=$7 AND b."linkDeliveryRef" IS NOT DISTINCT FROM $8::text
      AND r.id=$9::uuid AND r."leaseToken"=$10::uuid AND r."leaseUntil">$11::timestamptz AND r."actorKey"=$12
      AND r.status='queued' AND r."sendStartedAt" IS NULL AND r.fingerprint LIKE 'financial:%' AND c."deletedAt" IS NULL AND c.status<>'closed'
      AND r.attachment IS NULL AND r.template IS NULL
      AND r."phoneNumberId"=c."phoneNumberId" AND r."wabaId"=c."wabaId" AND r."contactId"=c."contactId"
      AND b."displayText"=$13 AND r.text=b."displayText" AND b."returnEvidence" IS NOT DISTINCT FROM $14::jsonb
      AND b."continuationEvidence" IS NOT DISTINCT FROM $15::jsonb
    FOR UPDATE OF c,r`,binding.caseRef,binding.consentRef,binding.kind,binding.conversationId,binding.sourceVersion,binding.recipient,
    binding.payloadDigest,binding.linkDeliveryRef??null,replyId,leaseToken,now,PILOT_ACTOR_KEY,binding.displayText,
    binding.returnEvidence?JSON.stringify(binding.returnEvidence):null,binding.continuationEvidence?JSON.stringify(binding.continuationEvidence):null);
  if(!row)throw invalid();
  await assertFinancialSource(tx,binding,now);
  const authority=typeof authorize==="function"?await authorize(tx,binding,"posting"):null;
  if(!authorizedFinancialBinding(binding,authority)||authority.inboundId!==row.inboundId)throw invalid();
  const intent={conversationId:binding.conversationId,inboundMessageId:row.inboundId,version:row.sourceVersion,requestId:row.requestId,text:row.text};
  if(nativeReuseOnly){
    if(binding.kind!=="financial-consent")throw invalid();
    await assertNativeReuseMaySend(tx,config,intent,binding,now,row.messageId,row.id);
  }else await assertPilotMaySend(tx,config,intent,now,row.messageId,row.id);
}
