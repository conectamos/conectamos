import "server-only";
import { createHmac } from "node:crypto";
import { FINANCIAL_LINK_MARKER } from "./crm-financial-entrypoints";
import { validateFinancialCaptureLink } from "./crm-financial-consent-link";
import { FINANCIAL_CONTINUATION_MARKER,financialContinuationDigest,validateFinancialContinuationLink } from "./crm-financial-continuation";

// A protected capability must never become ordinary CRM chat history, even if echoed early.
const protectedUrl=/https:\/\/[a-zA-Z0-9.-]+\/precalificacion\/movil-ai#[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;
const protectedContinuationUrl=/https:\/\/[a-zA-Z0-9.-]+\/precalificacion\/movil-ai\/continuar#[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;
const protectedHolderUrl=/https:\/\/finserpay\.com\/precalificacion\/movil-ai\/datos#[A-Za-z0-9_-]+/gi;
export const redactFinancialCaptureText=(text:string)=>text.replace(protectedUrl,"[Enlace de captura protegido]").replace(protectedContinuationUrl,"[Enlace de continuación protegido]").replace(protectedHolderUrl,"[Enlace protegido de datos]");

/** Even without a live holder service or matching reservation, never persist an early echo. */
export function financialHolderDataLinkEcho(text:string|undefined):boolean{
  return Boolean(text&&text.replace(protectedHolderUrl,"[Enlace protegido de datos]")!==text);
}

export function financialLinkEcho(text:string|undefined):string|null{
  if(!text||!text.startsWith(FINANCIAL_LINK_MARKER+"\n"))return null;
  const url=text.slice(FINANCIAL_LINK_MARKER.length+1);
  return redactFinancialCaptureText(url)==="[Enlace de captura protegido]"?url:null;
}
export function financialContinuationEcho(text:string|undefined):string|null{
  if(!text||!text.startsWith(FINANCIAL_CONTINUATION_MARKER+"\n"))return null;
  const url=text.slice(FINANCIAL_CONTINUATION_MARKER.length+1);
  return redactFinancialCaptureText(url)==="[Enlace de continuación protegido]"?url:null;
}

export type FinancialLinkDigestResolver=(link:string)=>string|null;

export function createFinancialLinkDigestResolver(origin:string,referenceKey:string):FinancialLinkDigestResolver{
  if(!/^[a-f0-9]{64}$/.test(referenceKey))throw Error("Configuración de eco financiero inválida.");
  const key=Buffer.from(referenceKey,"hex");
  return link=>validateFinancialCaptureLink(origin,link)?createHmac("sha256",key)
    .update(JSON.stringify(["financial-capture-link-v1",link]),"utf8").digest("hex"):null;
}
export function createFinancialContinuationDigestResolver(origin:string,referenceKey:string):FinancialLinkDigestResolver{
  if(!/^[a-f0-9]{64}$/.test(referenceKey))throw Error("Configuración de eco de continuación inválida.");
  return link=>validateFinancialContinuationLink(origin,link)?financialContinuationDigest(referenceKey,link):null;
}
