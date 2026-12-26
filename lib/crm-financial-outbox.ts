import "server-only";
import { createCrmStore,type CrmDatabase } from "./crm-storage";
import type { FinancialOutboxAuthority,FinancialTransportReservation,FinancialTransportBinding } from "./crm-financial-entrypoints";
import type { FinancialReservationAuthority } from "./crm-financial-outbox-binding";
import type { MetaSendReceipt } from "./crm-meta";
import type { FinancialConsentGuard } from "./crm-financial-consent";
import { getMetaAttentionScope } from "./crm-meta";

/** Durable dedicated adapter; the injected authority resolves only the current institutional
 * case and its exact source under the CRM transaction's conversation lock.
 * The pilot actor, quota lock, CrmReply, lease and status receipts are shared.
 */
function createDurableFinancialOutboxCore(database:CrmDatabase,authorize:FinancialReservationAuthority,now:()=>Date,nativeReuseOnly=false){
  if(typeof authorize!=="function")throw Error("Autoridad financiera no disponible.");
  const scope=getMetaAttentionScope();
  if(!scope)throw Error("Canal financiero no disponible.");
  const store=createCrmStore(database,{now,scope,pilotOnly:true,nativeReuseOnly});
  function lease(reservation:Readonly<FinancialTransportReservation>){
    if(!reservation.leaseToken)throw Error("Reserva financiera sin lease.");
    return reservation.leaseToken;
  }
  const outbox={
    mayPrepareConsent:(guard:Readonly<FinancialConsentGuard>)=>store.mayPrepareFinancialConsent(guard),
    reserveAndClaim:(binding:Readonly<FinancialTransportBinding>)=>store.reserveFinancialReply(binding,authorize),
    verifyAndMarkPosting:(reservation:Readonly<FinancialTransportReservation>,binding:Readonly<FinancialTransportBinding>)=>store.markFinancialPosting(reservation,binding,authorize),
    async accept(reservation:Readonly<FinancialTransportReservation>,receipt:MetaSendReceipt){
      if(receipt.recipient!==reservation.binding.recipient)throw Error("Confirmación financiera fuera de alcance.");
      const row=await store.acceptReply(reservation.attempt.attemptId,lease(reservation),receipt.providerMessageId);
      if(row.wamid!==receipt.providerMessageId||!row.acceptedAt||!["accepted","sent","delivered","read"].includes(row.status))
        throw Error("Confirmación financiera no disponible.");
      return {sentAt:new Date(row.acceptedAt).toISOString()};
    },
    async fail(reservation:Readonly<FinancialTransportReservation>,uncertain:boolean){
      await store.failReply(reservation.attempt.attemptId,lease(reservation),{code:uncertain?"FINANCIAL_ACK_PENDING":"FINANCIAL_BLOCKED",uncertain});
    },
  };
  return {store,outbox};
}

export function createDurableFinancialOutbox(database:CrmDatabase,authorize:FinancialReservationAuthority,now=()=>new Date()):FinancialOutboxAuthority{
  const {store,outbox}=createDurableFinancialOutboxCore(database,authorize,now);
  return Object.freeze({...outbox,reconcileReturn:(binding:Readonly<FinancialTransportBinding>)=>store.reconcileFinancialReturn(binding,authorize)});
}

/** The dedicated acquisition exposes only consent reservation/posting, no return reconciliation. */
export function createDurableNativeConsentOutbox(database:CrmDatabase,authorize:FinancialReservationAuthority,
  scope:{caseRef:string;conversationId:string;active:()=>boolean},now=()=>new Date()):FinancialOutboxAuthority{
  const allowed=(binding:Readonly<FinancialTransportBinding>)=>scope.active()&&binding.kind==="financial-consent"&&binding.caseRef===scope.caseRef&&binding.conversationId===scope.conversationId;
  const {outbox}=createDurableFinancialOutboxCore(database,(tx,binding,phase)=>allowed(binding)&&phase!=="reconcile"?authorize(tx,binding,phase):Promise.resolve(null),now,true);
  return Object.freeze({
    mayPrepareConsent:(guard:Readonly<FinancialConsentGuard>)=>scope.active()&&guard.caseRef===scope.caseRef&&guard.conversationId===scope.conversationId?outbox.mayPrepareConsent(guard):Promise.resolve(false),
    reserveAndClaim:(binding:Readonly<FinancialTransportBinding>)=>allowed(binding)?outbox.reserveAndClaim(binding):Promise.resolve(null),
    verifyAndMarkPosting:(reservation:Readonly<FinancialTransportReservation>,binding:Readonly<FinancialTransportBinding>)=>{
      if(!allowed(binding))throw Error("Reserva nativa fuera de alcance.");
      return outbox.verifyAndMarkPosting(reservation,binding);
    },
    accept:outbox.accept,fail:outbox.fail,
  });
}
