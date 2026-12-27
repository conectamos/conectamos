import "server-only";
import {createHash,createHmac} from "node:crypto";
import type {CrmDb} from "./crm-storage";
import type {MetaSendInput} from "./crm-meta";
import type {VerifiedFinancialHolderDataLink,FinancialHolderDataLinkAccepted} from "./crm-financial-holder-data-link-http";

export const HOLDER_DATA_LINK_AUTHOR="Nicolás · Financiación MOVIL AI";
export const HOLDER_DATA_LINK_MARKER="Hola, soy Nicolás, asesor de financiación de CONECTAMOS. Para continuar con tu solicitud, completa tus datos en este formulario seguro de FINSER PAY. No haremos otra consulta a DataCrédito.";
export const HOLDER_DATA_LINK_DISPLAY=HOLDER_DATA_LINK_MARKER+"\n[Enlace protegido de datos]";
export const HOLDER_DATA_LINK_FINGERPRINT="financial:holder-data-link:";

export type HolderDataLinkBinding=Readonly<{
  caseRef:string;conversationId:string;inboundId:string;sourceVersion:number;requestId:string;fingerprint:string;
}>;
export type HolderDataLinkSource={recipient:string;inboundWamid:string};
export type HolderDataLinkAuthorize=(tx:CrmDb,binding:HolderDataLinkBinding)=>Promise<HolderDataLinkSource|null>;
export type HolderDataLinkReservation={attempt:MetaSendInput;leaseToken:string;binding:HolderDataLinkBinding};
export type HolderDataLinkReserveResult={receipt:FinancialHolderDataLinkAccepted}|{reservation:HolderDataLinkReservation};

function holderCaseRequestId(caseRef:string){
  // One request ID per case, independently of the sender's requestRef and key rotation.
  const raw=createHash("sha256").update("conectamos-holder-data-link-single-case-v1\0"+caseRef,"utf8").digest("hex");
  return [raw.slice(0,8),raw.slice(8,12),"4"+raw.slice(13,16),"8"+raw.slice(17,20),raw.slice(20,32)].join("-");
}
export function holderDataLinkBinding(request:VerifiedFinancialHolderDataLink,referenceKey:string):HolderDataLinkBinding{
  const requestId=holderCaseRequestId(request.body.caseRef);
  const fingerprint=HOLDER_DATA_LINK_FINGERPRINT+createHmac("sha256",Buffer.from(referenceKey,"hex"))
    .update(JSON.stringify(["conectamos-holder-data-link-payload-v1",request.requestDigest]),"utf8").digest("hex");
  return Object.freeze({caseRef:request.body.caseRef,conversationId:request.body.conversationId,
    inboundId:request.authority.inboundId,sourceVersion:request.body.sourceVersion,requestId,fingerprint});
}

export function holderDataLinkReceiptRef(replyId:string){
  return "MFIN-E-"+createHash("sha256").update("conectamos-holder-data-link-receipt-v1\0"+replyId,"utf8").digest("hex").slice(0,32);
}

export function holderDataLinkFingerprintValid(binding:HolderDataLinkBinding){
  return /^MFIN-[a-f0-9]{32}$/.test(binding.caseRef)&&binding.requestId===holderCaseRequestId(binding.caseRef)&&
    /^financial:holder-data-link:[a-f0-9]{64}$/.test(binding.fingerprint);
}
