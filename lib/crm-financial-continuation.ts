import "server-only";
import { createHmac,randomBytes } from "node:crypto";
import type { CrmDb } from "./crm-storage";

export const FINANCIAL_CONTINUATION_PATH="/precalificacion/movil-ai/continuar";
export const FINANCIAL_CONTINUATION_MARKER="Completa los datos pendientes de tu solicitud en el formulario protegido de FINSER PAY:";
export const FINANCIAL_CONTINUATION_DISPLAY=FINANCIAL_CONTINUATION_MARKER+"\n[Enlace de continuación protegido]";
const denied=()=>Error("Continuación financiera no autorizada.");
const ref=(kind:string)=>new RegExp("^MFIN-"+(kind?kind+"-":"")+"[a-f0-9]{32}$");
const hex=/^[a-f0-9]{64}$/;
const timestamp=(value:string)=>typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value?Date.parse(value):NaN;

export type FinancialContinuationMessage={caseRef:string;consentRef:string;continuationRef:string;draftRef:string;link:string;expiresAt:string};
export type FinancialContinuationPermit={operation:"financial-continuation-link";continuationRef:string;draftRef:string;actDigest:string;authorizationDigest:string;
  source:"capture-flow"|"institutional-existing";draftBindingDigest:string;holderBindingDigest:string;assessmentBindingDigest:string};
export type FinancialContinuationEvidence=FinancialContinuationPermit&{deliveryRef:string;expiresAt:string};
type Options=Omit<FinancialContinuationPermit,"operation">&{enabled:boolean;origin:string;referenceKey:string;caseRef:string;consentRef:string;
  authorize:()=>Promise<FinancialContinuationPermit|null>;now?:()=>number};

function pinned(origin:string):boolean{
  try{const parsed=new URL(origin);return parsed.protocol==="https:"&&parsed.origin===origin&&!parsed.username&&!parsed.password&&!parsed.port&&!!parsed.hostname;}
  catch{return false;}
}
export function validateFinancialContinuationLink(origin:string,link:unknown):link is string{
  if(!pinned(origin)||typeof link!=="string")return false;
  const prefix=origin+FINANCIAL_CONTINUATION_PATH+"#";
  if(!link.startsWith(prefix))return false;
  const fragment=link.slice(prefix.length);
  if(!/^[A-Za-z0-9_-]{43}$/.test(fragment))return false;
  const raw=Buffer.from(fragment,"base64url");
  if(raw.length!==32||raw.toString("base64url")!==fragment)return false;
  try{const target=new URL(link);return target.origin===origin&&target.pathname===FINANCIAL_CONTINUATION_PATH&&
    !target.search&&!target.username&&!target.password&&!target.port&&target.hash==="#"+fragment;}
  catch{return false;}
}
export function financialContinuationDigest(referenceKey:string,link:string):string{
  if(!hex.test(referenceKey))throw denied();
  return createHmac("sha256",Buffer.from(referenceKey,"hex")).update(JSON.stringify(["financial-continuation-link-v1",link]),"utf8").digest("hex");
}
export function sameContinuationPermit(expected:FinancialContinuationPermit,value:FinancialContinuationPermit|null|undefined):boolean{
  return !!value&&value.operation==="financial-continuation-link"&&value.continuationRef===expected.continuationRef&&
    value.draftRef===expected.draftRef&&value.actDigest===expected.actDigest&&value.authorizationDigest===expected.authorizationDigest&&
    value.source===expected.source&&value.draftBindingDigest===expected.draftBindingDigest&&value.holderBindingDigest===expected.holderBindingDigest&&
    value.assessmentBindingDigest===expected.assessmentBindingDigest;
}

/** The initial capture gate is separate. This gate permits only one protected continuation of the approved existing draft. */
export function createFinancialContinuationGuard(options:Options){
  if(!pinned(options.origin)||!hex.test(options.referenceKey)||!ref("").test(options.caseRef)||!ref("C").test(options.consentRef)||
    !ref("N").test(options.continuationRef)||!ref("B").test(options.draftRef)||!hex.test(options.actDigest)||
    !hex.test(options.authorizationDigest)||options.actDigest===options.authorizationDigest||typeof options.authorize!=="function"||
    !["capture-flow","institutional-existing"].includes(options.source)||![options.draftBindingDigest,options.holderBindingDigest,options.assessmentBindingDigest].every(value=>hex.test(value)))throw denied();
  const {origin,referenceKey,caseRef,consentRef,enabled,authorize}=options,clock=options.now??Date.now;
  const permit:FinancialContinuationPermit=Object.freeze({operation:"financial-continuation-link",continuationRef:options.continuationRef,
    draftRef:options.draftRef,actDigest:options.actDigest,authorizationDigest:options.authorizationDigest,source:options.source,
    draftBindingDigest:options.draftBindingDigest,holderBindingDigest:options.holderBindingDigest,assessmentBindingDigest:options.assessmentBindingDigest});
  async function permitted(){try{return sameContinuationPermit(permit,await authorize());}catch{return false;}}
  async function reserveAndPass(db:CrmDb,message:FinancialContinuationMessage,pass:(link:string,evidence:FinancialContinuationEvidence)=>Promise<void>){
    const fields=["caseRef","consentRef","continuationRef","draftRef","link","expiresAt"];
    let now=clock();
    if(!enabled||!message||typeof message!=="object"||Array.isArray(message)||Object.keys(message).length!==fields.length||
      fields.some(key=>!Object.hasOwn(message,key))||message.caseRef!==caseRef||message.consentRef!==consentRef||
      message.continuationRef!==permit.continuationRef||message.draftRef!==permit.draftRef||!validateFinancialContinuationLink(origin,message.link)||
      !Number.isFinite(now)||!Number.isFinite(timestamp(message.expiresAt))||timestamp(message.expiresAt)<=now||typeof pass!=="function")throw denied();
    if(!await permitted())return null;
    now=clock();if(!Number.isFinite(now)||timestamp(message.expiresAt)<=now)throw denied();
    const {link,expiresAt}=message,deliveryRef="MFIN-D-"+randomBytes(16).toString("hex"),linkDigest=financialContinuationDigest(referenceKey,link);
    const reserved=await db.$queryRawUnsafe<{deliveryRef:string}[]>(`INSERT INTO public."CrmFinancialConsentContinuationDelivery"
      ("caseRef","consentRef","continuationRef","draftRef","deliveryRef","actDigest","authorizationDigest","linkDigest","reservedAt","expiresAt",
      source,"draftBindingDigest","holderBindingDigest","assessmentBindingDigest")
      SELECT c."caseRef",c."consentRef",$3,$4,$5,c."actDigest",d."authorizationDigest",$8,$9::timestamptz,$10::timestamptz,$11,$12,$13,$14
      FROM public."CrmFinancialConsentChallenge" c JOIN public."CrmFinancialConsentDecision" d ON d."consentRef"=c."consentRef"
      WHERE c."caseRef"=$1 AND c."consentRef"=$2 AND c."actDigest"=$6 AND d."authorizationDigest"=$7 AND d.decision='granted'
        AND (c."consentVersion"='risk-finser-v1' OR (c."consentVersion"='reuse-finser-v1' AND $11='institutional-existing'))
        AND d."recordedAt"<=$9::timestamptz AND c."expiresAt">$9::timestamptz AND c."expiresAt">=$10::timestamptz
        AND EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" t JOIN public."CrmReply" r ON r.id=t."replyId"
          WHERE t."caseRef"=c."caseRef" AND t."consentRef"=c."consentRef" AND t.kind='financial-consent'
            AND r."conversationId"=c."conversationId" AND r.wamid IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r.status IN ('accepted','sent','delivered','read'))
        AND ($11='institutional-existing' OR ($11='capture-flow' AND EXISTS(SELECT 1 FROM public."CrmFinancialConsentTransport" t JOIN public."CrmReply" r ON r.id=t."replyId"
          WHERE t."caseRef"=c."caseRef" AND t."consentRef"=c."consentRef" AND t.kind='financial-capture-link'
            AND r."conversationId"=c."conversationId" AND r.wamid IS NOT NULL AND r."acceptedAt" IS NOT NULL AND r.status IN ('accepted','sent','delivered','read'))))
      ON CONFLICT DO NOTHING RETURNING "deliveryRef"`,caseRef,consentRef,permit.continuationRef,permit.draftRef,deliveryRef,permit.actDigest,
      permit.authorizationDigest,linkDigest,new Date(now).toISOString(),expiresAt,permit.source,permit.draftBindingDigest,permit.holderBindingDigest,permit.assessmentBindingDigest);
    if(reserved.length!==1)return null;
    if(!await permitted()||!Number.isFinite(clock())||clock()>=timestamp(expiresAt))throw denied();
    const evidence=Object.freeze({...permit,deliveryRef,expiresAt});
    try{await pass(link,evidence);}catch{throw Error("Continuación reservada sin confirmación. Requiere conciliación sin reenvío automático.");}
    return {caseRef,consentRef,continuationRef:permit.continuationRef,draftRef:permit.draftRef,deliveryRef,expiresAt,status:"reserved" as const};
  }
  return Object.freeze({reserveAndPass});
}
