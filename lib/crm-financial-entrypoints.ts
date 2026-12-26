import "server-only";
import { createHash,createHmac } from "node:crypto";
import type { CrmDb } from "./crm-storage";
import type { MetaSendInput,MetaSendReceipt,createMetaAttentionAdapter } from "./crm-meta";
import { approvedFinancialAct,APPROVED_FINANCIAL_ACT_DIGEST,APPROVED_FINANCIAL_REUSE_DIGEST,type FinancialConsentGuard,type createFinancialConsentGate } from "./crm-financial-consent";
export {APPROVED_FINANCIAL_ACT_DIGEST,APPROVED_FINANCIAL_POLICY,APPROVED_FINANCIAL_REUSE_DIGEST,APPROVED_FINANCIAL_REUSE_POLICY} from "./crm-financial-consent";
import type { FinancialCaptureLinkMessage,createFinancialConsentLinkGuard } from "./crm-financial-consent-link";
import { validateFinancialCaptureLink } from "./crm-financial-consent-link";
import type { FinancialWebhookAuthority } from "./crm-financial-webhook";
import type { FinancialLinkDigestResolver } from "./crm-financial-link-redaction";
import { FINANCIAL_CONTINUATION_DISPLAY,FINANCIAL_CONTINUATION_MARKER,financialContinuationDigest,validateFinancialContinuationLink,
  type FinancialContinuationEvidence,type FinancialContinuationMessage,type createFinancialContinuationGuard } from "./crm-financial-continuation";
import {financialLegacyModeAllowed} from "./crm-financial-native-mode";

type ConsentGate=ReturnType<typeof createFinancialConsentGate>;
type LinkGate=ReturnType<typeof createFinancialConsentLinkGuard>;
type PreparedConsent=Awaited<ReturnType<ConsentGate["prepare"]>>;
type Adapter=Pick<ReturnType<typeof createMetaAttentionAdapter>,"sendFinancialConsent"|"sendText">;
export type FinancialReturnRequest={caseRef:string;scopeRef:string;consentRef:string;resultRef:string;resumeRef:string;
  authorityRef:string;authorityVersion:number;actVersion:number;actorRef:string;actDigest:string;authorizationDigest:string;
  body:string;bodyDigest:string;expiresAt:string};
export type FinancialReturnReceipt={caseRef:string;scopeRef:string;consentRef:string;resultRef:string;resumeRef:string;
  bodyDigest:string;receiptRef:string;status:"accepted"|"sent"|"delivered"|"read"|"uncertain"|"failed";messageRef:string|null;sentAt:string|null};
export type FinancialReturnEvidence=Omit<FinancialReturnRequest,"body">;
type Kind="financial-consent"|"financial-capture-link"|"financial-continuation-link"|"financial-return";
export type FinancialTransportBinding={kind:Kind;caseRef:string;consentRef:string;conversationId:string;sourceVersion:number;
  recipient:string;payloadDigest:string;displayText:string;linkDeliveryRef?:string;returnEvidence?:FinancialReturnEvidence;continuationEvidence?:FinancialContinuationEvidence};
type Binding=FinancialTransportBinding;
export type FinancialTransportReservation={attempt:MetaSendInput;binding:Binding;leaseToken?:string;receiptRef?:string;messageRef?:string};
type Reservation=FinancialTransportReservation;

/** Implement in the CRM outbox transaction. Reserve, bind exact payload digest, account for the
 * existing pilot cap, claim the row and revalidate the authority/lease before its single POST.
 * This contract must never persist a raw capture token or accept arbitrary text from HTTP. */
export interface FinancialOutboxAuthority {
  mayPrepareConsent?(guard:Readonly<FinancialConsentGuard>):Promise<boolean>;
  reserveAndClaim(binding:Readonly<Binding>):Promise<Reservation|null>;
  verifyAndMarkPosting(reservation:Readonly<Reservation>,binding:Readonly<Binding>):Promise<void>;
  accept(reservation:Readonly<Reservation>,receipt:MetaSendReceipt):Promise<{sentAt:string}|void>;
  fail(reservation:Readonly<Reservation>,uncertain:boolean):Promise<void>;
  reconcileReturn?(binding:Readonly<Binding>):Promise<FinancialReturnReceipt|null>;
}

const invalid=()=>new Error("No existe una reserva financiera autorizada.");
const sha=(value:unknown)=>createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
export const FINANCIAL_LINK_MARKER="Accede al formulario protegido de FINSER PAY para continuar:";
export const FINANCIAL_LINK_DISPLAY=FINANCIAL_LINK_MARKER+"\n[Enlace de captura protegido]";
const sameBinding=(a:Binding,b:Binding)=>a.kind===b.kind&&a.caseRef===b.caseRef&&a.consentRef===b.consentRef&&
  a.conversationId===b.conversationId&&a.sourceVersion===b.sourceVersion&&a.recipient===b.recipient&&
  a.payloadDigest===b.payloadDigest&&a.displayText===b.displayText&&a.linkDeliveryRef===b.linkDeliveryRef&&
  JSON.stringify(a.returnEvidence)===JSON.stringify(b.returnEvidence)&&JSON.stringify(a.continuationEvidence)===JSON.stringify(b.continuationEvidence);

function createFinancialDispatch(outbox:FinancialOutboxAuthority){
  return async function dispatch(binding:Binding,send:(attempt:MetaSendInput,beforeSend:()=>Promise<void>)=>Promise<MetaSendReceipt>){
    const expected=Object.freeze({...binding});
    const reservation=await outbox.reserveAndClaim(expected);
    if(!reservation||!sameBinding(reservation.binding,expected)||reservation.attempt.recipient!==expected.recipient)throw invalid();
    const fixed=Object.freeze({...reservation,attempt:Object.freeze({...reservation.attempt}),binding:Object.freeze({...reservation.binding})});
    let posting=false;
    try{
      const receipt=await send(fixed.attempt,async()=>{
        if(posting)throw invalid();
        await outbox.verifyAndMarkPosting(fixed,expected);posting=true;
      });
      if(!posting||receipt.recipient!==expected.recipient||!/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(receipt.providerMessageId))throw invalid();
      const accepted=await outbox.accept(fixed,receipt);
      return {receipt,reservation:fixed,sentAt:accepted?.sentAt};
    }catch{
      await outbox.fail(fixed,posting);
      throw invalid();
    }
  };
}

/** Native-only sender has no text, link, continuation or return method. */
export function createFinancialNativeConsentSender(outbox:FinancialOutboxAuthority,adapter:Pick<Adapter,"sendFinancialConsent">,now=Date.now){
  const dispatch=createFinancialDispatch(outbox);
  async function sendConsent(db:CrmDb,gate:ConsentGate,guard:FinancialConsentGuard) {
    if(outbox.mayPrepareConsent&&!await outbox.mayPrepareConsent(guard))throw invalid();
    const prepared:PreparedConsent=await gate.prepare(db,guard);
    // Freeze the payload and recompute immediately before the provider adapter uses it.
    const interactive=structuredClone(prepared.interactive);
    const binding:Binding={kind:"financial-consent",caseRef:guard.caseRef,consentRef:prepared.consentRef,
      conversationId:guard.conversationId,sourceVersion:guard.sourceVersion,recipient:guard.recipient,payloadDigest:prepared.payloadDigest,displayText:interactive.body.text};
    const result=await dispatch(binding,async(attempt,preflight)=>{
      if(sha(interactive)!==binding.payloadDigest)throw invalid();
      return adapter.sendFinancialConsent({...attempt,interactive},async()=>{
        if(sha(interactive)!==binding.payloadDigest)throw invalid();
        await preflight();
      });
    });
    if(!await gate.bindDispatch(db,guard,{consentRef:prepared.consentRef,payloadDigest:prepared.payloadDigest,
      originalWamid:result.receipt.providerMessageId,recipient:result.receipt.recipient,acceptedAt:result.sentAt??new Date(now()).toISOString()}))throw invalid();
    return {caseRef:guard.caseRef,consentRef:prepared.consentRef,actDigest:prepared.actDigest,status:"accepted" as const};
  }
  return Object.freeze({sendConsent});
}

/** Full financial sender is available only in the separately approved legacy composition. */
export function createFinancialSender(outbox:FinancialOutboxAuthority,adapter:Adapter,now=Date.now) {
  const dispatch=createFinancialDispatch(outbox),native=createFinancialNativeConsentSender(outbox,adapter,now);
  async function sendLink(db:CrmDb,gate:LinkGate,guard:FinancialConsentGuard,origin:string,referenceKey:string,message:FinancialCaptureLinkMessage) {
    if(message.caseRef!==guard.caseRef||!/^[a-f0-9]{64}$/.test(referenceKey)||!validateFinancialCaptureLink(origin,message.link))throw invalid();
    const reservation=await gate.reserveAndPass(db,message,async(link,deliveryRef)=>{
      const digest=createHmac("sha256",Buffer.from(referenceKey,"hex")).update(JSON.stringify(["financial-capture-link-v1",link]),"utf8").digest("hex");
      const binding:Binding={kind:"financial-capture-link",caseRef:guard.caseRef,consentRef:message.consentRef,conversationId:guard.conversationId,
        sourceVersion:guard.sourceVersion,recipient:guard.recipient,payloadDigest:digest,displayText:FINANCIAL_LINK_DISPLAY,linkDeliveryRef:deliveryRef};
      await dispatch(binding,async(attempt,preflight)=>{
        if(!validateFinancialCaptureLink(origin,link))throw invalid();
        return adapter.sendText({...attempt,text:FINANCIAL_LINK_MARKER+"\n"+link},preflight);
      });
    });
    return reservation?{deliveryRef:reservation.deliveryRef,deliveryStatus:"accepted" as const}:null;
  }
  async function sendReturn(guard:FinancialConsentGuard,request:FinancialReturnRequest):Promise<FinancialReturnReceipt>{
    if(request.caseRef!==guard.caseRef||Date.parse(request.expiresAt)<=now()||request.bodyDigest!==createHash("sha256").update(request.body,"utf8").digest("hex"))throw invalid();
    const {body,...returnEvidence}=request;
    const binding:Binding={kind:"financial-return",caseRef:guard.caseRef,consentRef:request.consentRef,conversationId:guard.conversationId,
      sourceVersion:guard.sourceVersion,recipient:guard.recipient,payloadDigest:request.bodyDigest,displayText:body,returnEvidence};
    const prior=await outbox.reconcileReturn?.(binding);
    if(prior)return prior;
    const result=await dispatch(binding,async(attempt,preflight)=>{
      if(Date.parse(request.expiresAt)<=now()||createHash("sha256").update(body,"utf8").digest("hex")!==binding.payloadDigest)throw invalid();
      return adapter.sendText({...attempt,text:body},preflight);
    });
    const {receiptRef,messageRef}=result.reservation,sentAt=result.sentAt;
    if(!receiptRef||!messageRef||!sentAt)throw invalid();
    const {caseRef,scopeRef,consentRef,resultRef,resumeRef,bodyDigest}=request;
    return {caseRef,scopeRef,consentRef,resultRef,resumeRef,bodyDigest,receiptRef,status:"accepted",messageRef,sentAt};
  }
  async function sendContinuation(db:CrmDb,gate:ReturnType<typeof createFinancialContinuationGuard>,guard:FinancialConsentGuard,origin:string,referenceKey:string,message:FinancialContinuationMessage){
    if(message.caseRef!==guard.caseRef||!/^[a-f0-9]{64}$/.test(referenceKey)||!validateFinancialContinuationLink(origin,message.link))throw invalid();
    const reservation=await gate.reserveAndPass(db,message,async(link,evidence)=>{
      const binding:Binding={kind:"financial-continuation-link",caseRef:guard.caseRef,consentRef:message.consentRef,conversationId:guard.conversationId,
        sourceVersion:guard.sourceVersion,recipient:guard.recipient,payloadDigest:financialContinuationDigest(referenceKey,link),
        displayText:FINANCIAL_CONTINUATION_DISPLAY,continuationEvidence:evidence};
      await dispatch(binding,async(attempt,preflight)=>{
        if(!validateFinancialContinuationLink(origin,link)||financialContinuationDigest(referenceKey,link)!==binding.payloadDigest)throw invalid();
        return adapter.sendText({...attempt,text:FINANCIAL_CONTINUATION_MARKER+"\n"+link},preflight);
      });
    });
    return reservation?{deliveryRef:reservation.deliveryRef,deliveryStatus:"accepted" as const}:null;
  }
  return Object.freeze({sendConsent:native.sendConsent,sendLink,sendReturn,sendContinuation});
}

export type FinancialLinkReceiver=(message:FinancialCaptureLinkMessage)=>Promise<{
  deliveryStatus:"accepted"|"sent"|"delivered"|"read";deliveryRef:string
}|null>;
export type NativeConsentRequest={caseRef:string;scopeRef:string;authorityRef:string;authorityVersion:number;actVersion:number;actorRef:string;actDigest:string;expiresAt:string};
export type NativeConsentIssueReceipt={caseRef:string;consentRef:string;actDigest:string;status:"accepted"};
export type ConsentPollRequest={caseRef:string;consentRef:string;scopeRef:string};
export type FinancialRuntime={
  approvedActDigest:string;
  reuseActEnabled?:boolean;
  ingestWebhook?:(raw:Uint8Array,signature:string|null)=>Promise<void>;
  webhookAuthority:FinancialWebhookAuthority;
  resolveLinkKey:(keyId:string)=>{id:string;secret:Uint8Array}|null;
  receiveLink:FinancialLinkReceiver;
  linkEchoDigest?:FinancialLinkDigestResolver;
  continuationEchoDigest?:FinancialLinkDigestResolver;
  resolveContinuationKey?:(keyId:string)=>{id:string;secret:Uint8Array}|null;
  receiveContinuation?:(message:FinancialContinuationMessage)=>Promise<{deliveryRef:string;deliveryStatus:"accepted"|"sent"|"delivered"|"read"}|null>;
  resolveReturnKey?:(keyId:string)=>{id:string;secret:Uint8Array}|null;
  signReturnKey?:()=>{id:string;secret:Uint8Array}|null;
  receiveReturn?:(request:FinancialReturnRequest)=>Promise<FinancialReturnReceipt|null>;
  resolveConsentIssueKey?:(keyId:string)=>{id:string;secret:Uint8Array}|null;
  signConsentIssueKey?:()=>{id:string;secret:Uint8Array}|null;
  issueConsent?:(request:NativeConsentRequest)=>Promise<NativeConsentIssueReceipt|null>;
  resolveConsentPollKey?:(keyId:string)=>{id:string;secret:Uint8Array}|null;
  signConsentPollKey?:()=>{id:string;secret:Uint8Array}|null;
  signConsentReceiptKey?:()=>{id:string;secret:Uint8Array}|null;
  pollConsent?:(request:ConsentPollRequest)=>Promise<import("./crm-financial-consent").FinancialConsentReceipt|null>;
};

export type FinancialNativeConsentRuntime=Pick<FinancialRuntime,"approvedActDigest"|"reuseActEnabled"|"webhookAuthority"|"resolveConsentIssueKey"|"signConsentIssueKey"|"issueConsent"|
  "resolveConsentPollKey"|"signConsentPollKey"|"signConsentReceiptKey"|"pollConsent">&{nativeReuseOnly?:true;nativeReuseCaseRef?:string};

/** Composition root: the source of transactional remissions, approval, revocation and dedicated
 * outbox bindings is deliberately required before enabling this runtime. No env flag makes one up. */
export function configuredFinancialRuntime(authority?:FinancialRuntime):FinancialRuntime|null{
  if(process.env.CRM_FINANCIAL_CAPTURE_ENABLED!=="true"||!financialLegacyModeAllowed(process.env))return null;
  if(!authority||authority.approvedActDigest!==APPROVED_FINANCIAL_ACT_DIGEST||
    !approvedFinancialAct(APPROVED_FINANCIAL_ACT_DIGEST))return null;
  const reuseActEnabled=authority.reuseActEnabled===true&&process.env.CRM_FINANCIAL_REUSE_ACT_ENABLED==="true";
  return {...authority,reuseActEnabled,webhookAuthority:async(tx,current)=>{
    const resolved=await authority.webhookAuthority(tx,current);
    return resolved&&(resolved.gate.actDigest===APPROVED_FINANCIAL_ACT_DIGEST||reuseActEnabled&&resolved.gate.actDigest===APPROVED_FINANCIAL_REUSE_DIGEST)?resolved:null;
  }};
}
