import "server-only";
import {createHmac} from "node:crypto";
import {APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY,FINANCIAL_REUSE_ACT,FINANCIAL_REUSE_VERSION} from "./crm-financial-consent";
import {financialRecipientDigest,type ResolvedFinancialAuthority} from "./crm-financial-authority";
import type {VerifiedFinancialHolderDataLink} from "./crm-financial-holder-data-link-http";
import type {HolderDataLinkSource} from "./crm-financial-holder-data-link-binding";
import {PILOT_ACTOR_KEY} from "./crm-pilot-auth";
import {isMetaRecipient} from "./crm-meta-identity";
import type {CrmDb} from "./crm-storage";

const wamid=/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;

/** A record-only permit never substitutes for the actual dispatched and clicked native reuse act. */
export async function verifyPersistedHolderDataLinkConsent(tx:CrmDb,request:VerifiedFinancialHolderDataLink,
  resolved:ResolvedFinancialAuthority,recipientKey:string,consentReferenceKey:string,now:Date):Promise<HolderDataLinkSource|null>{
  const {body,authority}=request,{snapshot,guard,inboundId}=resolved,{recipient,scope}=guard;
  if(!isMetaRecipient(recipient)||snapshot.caseRef!==body.caseRef||snapshot.conversationId!==body.conversationId||
    snapshot.scopeRef!==body.scopeRef||snapshot.actorRef!==body.actorRef||snapshot.recipientDigest!==body.recipientDigest||
    snapshot.actDigest!==APPROVED_FINANCIAL_REUSE_DIGEST||snapshot.operation.kind!=="consent"||snapshot.revision!==1||
    guard.sourceVersion!==body.sourceVersion||inboundId!==authority.inboundId||
    financialRecipientDigest(Buffer.from(recipientKey,"hex"),body.conversationId,scope.wabaId,scope.phoneNumberId,recipient)!==body.recipientDigest||
    Date.parse(guard.windowExpiresAt)<=now.getTime()+120000)return null;
  const keyed=(domain:string,...parts:string[])=>createHmac("sha256",Buffer.from(consentReferenceKey,"hex"))
    .update(JSON.stringify([domain,...parts]),"utf8").digest("hex");
  const [row]=await tx.$queryRawUnsafe<{inboundWamid:string;contextWamid:string;grantWamidDigest:string;dispatchWamidDigest:string;decisionContextDigest:string}[]>(`SELECT i.wamid AS "inboundWamid",outbound.wamid AS "contextWamid",
      d."inboundWamidDigest" AS "grantWamidDigest",dispatch."originalWamidDigest" AS "dispatchWamidDigest",d."contextWamidDigest" AS "decisionContextDigest"
    FROM public."CrmFinancialConsentChallenge" c
    JOIN public."CrmFinancialConsentDecision" d ON d."consentRef"=c."consentRef"
    JOIN public."CrmFinancialConsentDispatch" dispatch ON dispatch."consentRef"=c."consentRef"
    JOIN public."CrmFinancialConsentTransport" t ON t."caseRef"=c."caseRef" AND t."consentRef"=c."consentRef" AND t.kind='financial-consent'
    JOIN public."CrmReply" r ON r.id=t."replyId"
    JOIN public."CrmMessage" outbound ON outbound.id=r."messageId"
    JOIN public."CrmMessage" i ON i.id=$1::uuid AND i."conversationId"=c."conversationId" AND i.direction='inbound' AND i.scope=outbound.scope
    WHERE c."caseRef"=$2 AND c."consentRef"=$3 AND c."conversationId"=$4::uuid AND c."caseVersion"=$5
      AND c."sourceVersion"=$6 AND c."actDigest"=$7 AND c."consentVersion"=$8 AND c.act=$9 AND c."policyText"=$10
      AND c."actorDigest"=$11 AND c."scopeDigest"=$12 AND c."recipientDigest"=$13
      AND d."eventRef"=$14 AND d."authorizationDigest"=$15 AND d.decision='granted' AND d."buttonDigest"=c."yesButtonDigest"
      AND d."occurredAt"<=$16::timestamptz AND d."recordedAt"<=$16::timestamptz AND d."occurredAt"<c."expiresAt"
      AND c."expiresAt">$22::timestamptz
      AND d."occurredAt">=date_trunc('second',dispatch."acceptedAt")
      AND i.wamid IS NOT NULL AND i."replyToWamid"=outbound.wamid AND i.text='SÍ AUTORIZO' AND i.attachment IS NULL
      AND i."sentAt"=d."occurredAt" AND i."readSequence">outbound."readSequence"
      AND r."conversationId"=c."conversationId" AND r."actorKey"=$17 AND r."contactId"=$18
      AND r."wabaId"=$19 AND r."phoneNumberId"=$20 AND outbound.scope=$21
      AND t."sourceVersion"=c."sourceVersion" AND t."payloadDigest"=c."payloadDigest" AND t."displayText"=c."policyText"
      AND r.text=c."policyText" AND outbound.text=c."policyText" AND outbound.direction='outbound' AND r.wamid=outbound.wamid
      AND r."sendStartedAt" IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r."acceptedAt"=dispatch."acceptedAt"
      AND r."sendStartedAt"<=dispatch."acceptedAt" AND outbound."sentAt"=r."sendStartedAt" AND r.status IN ('accepted','sent','delivered','read')
      AND outbound."deliveryStatus" IN ('accepted','sent','delivered','read')`,
    inboundId,body.caseRef,body.consentRef,body.conversationId,snapshot.authorityVersion,snapshot.sourceVersion,
    APPROVED_FINANCIAL_REUSE_DIGEST,FINANCIAL_REUSE_VERSION,FINANCIAL_REUSE_ACT,APPROVED_FINANCIAL_REUSE_POLICY,
    keyed("actor",snapshot.actorRef),keyed("scope",scope.wabaId,scope.phoneNumberId),keyed("recipient",scope.wabaId,scope.phoneNumberId,recipient),
    body.consentEventRef,body.authorizationDigest,authority.issuedAt,PILOT_ACTOR_KEY,recipient,scope.wabaId,scope.phoneNumberId,scope.wabaId+":"+scope.phoneNumberId,now);
  if(!row||!wamid.test(row.inboundWamid)||!wamid.test(row.contextWamid)||row.inboundWamid===row.contextWamid||
    row.grantWamidDigest!==keyed("wamid",scope.wabaId,scope.phoneNumberId,row.inboundWamid)||
    row.dispatchWamidDigest!==keyed("wamid",scope.wabaId,scope.phoneNumberId,row.contextWamid)||row.decisionContextDigest!==row.dispatchWamidDigest)return null;
  return {recipient,inboundWamid:row.inboundWamid};
}
