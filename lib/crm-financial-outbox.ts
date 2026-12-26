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
export function createDurableFinancialOutbox(database:CrmDatabase,authorize:FinancialReservationAuthority,now=()=>new Date()):FinancialOutboxAuthority{
  if(typeof authorize!=="function")throw Error("Autoridad financiera no disponible.");
  const scope=getMetaAttentionScope();
  if(!scope)throw Error("Canal financiero no disponible.");
  const store=createCrmStore(database,{now,scope,pilotOnly:true});
  function lease(reservation:Readonly<FinancialTransportReservation>){
    if(!reservation.leaseToken)throw Error("Reserva financiera sin lease.");
    return reservation.leaseToken;
  }
  return Object.freeze({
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
    reconcileReturn:(binding:Readonly<FinancialTransportBinding>)=>store.reconcileFinancialReturn(binding,authorize),
  });
}
