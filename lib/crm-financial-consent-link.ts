import "server-only";
import {createHmac,randomBytes} from "node:crypto";

const PATH="/precalificacion/movil-ai";
const CASE=/^MFIN-[a-f0-9]{32}$/;
const CONSENT=/^MFIN-C-[a-f0-9]{32}$/;
const FORM=/^MFIN-F-[a-f0-9]{32}$/;
const HEX=/^[a-f0-9]{64}$/;
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const denied=()=>new Error("La entrega dedicada del enlace financiero no está autorizada o no es válida.");
type Sql={ $queryRawUnsafe<T=unknown>(sql:string,...params:unknown[]):Promise<T> };

export type FinancialCaptureLinkMessage={caseRef:string;consentRef:string;formRef:string;link:string;expiresAt:string};
export type FinancialCaptureLinkReservation={caseRef:string;consentRef:string;formRef:string;deliveryRef:string;expiresAt:string;status:"reserved"};
type GateOptions={enabled:boolean;origin:string;referenceKey:string;caseRef:string;consentRef:string;formRef:string;actDigest:string;authorizationDigest:string;authorize:()=>Promise<boolean>;now?:()=>number};

function isPinnedOrigin(origin:string):boolean {
  try {const u=new URL(origin);return u.protocol==="https:"&&origin===u.origin&&!u.username&&!u.password&&!u.port&&!!u.hostname;}
  catch{return false;}
}

/** No network requests. Accept the exact configured HTTPS route and a canonical 32-byte raw fragment only. */
export function validateFinancialCaptureLink(origin:string,link:unknown):link is string {
  if(!isPinnedOrigin(origin)||typeof link!=="string")return false;
  const prefix=origin+PATH+"#";
  if(!link.startsWith(prefix))return false;
  const fragment=link.slice(prefix.length);
  if(!TOKEN.test(fragment))return false;
  const bytes=Buffer.from(fragment,"base64url");
  if(bytes.length!==32||bytes.toString("base64url")!==fragment)return false;
  try{const u=new URL(link);return u.origin===origin&&u.pathname===PATH&&!u.search&&!u.username&&!u.password&&!u.port&&u.hash==="#"+fragment;}
  catch{return false;}
}

function time(value:unknown):number{
  if(typeof value!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))return NaN;
  const n=Date.parse(value);return Number.isFinite(n)&&new Date(n).toISOString()===value?n:NaN;
}

/** The future dedicated receiver authenticates FINSER before calling this service. There is no HTTP or WhatsApp transport here. */
export function createFinancialConsentLinkGuard(options:GateOptions){
  if(!isPinnedOrigin(options.origin)||!HEX.test(options.referenceKey)||!CASE.test(options.caseRef)||!CONSENT.test(options.consentRef)||
    !FORM.test(options.formRef)||!HEX.test(options.actDigest)||!HEX.test(options.authorizationDigest)||options.actDigest===options.authorizationDigest||typeof options.authorize!=="function")throw denied();
  const {origin,caseRef,consentRef,formRef,actDigest,authorizationDigest}=options;
  const key=Buffer.from(options.referenceKey,"hex"),enabled=options.enabled===true,clock=options.now??Date.now,authorize=options.authorize;
  async function permission():Promise<boolean>{try{return await authorize()===true;}catch{return false;}}
  /** Supply an autocommitting DB client: reservation must be durable before handing the URL to the dedicated sender. */
  async function reserveAndPass(db:Sql,message:FinancialCaptureLinkMessage,pass:(link:string,deliveryRef:string)=>Promise<void>):Promise<FinancialCaptureLinkReservation|null>{
    let now=clock();
    if(!enabled||!message||typeof message!=="object"||Array.isArray(message)||Object.keys(message).length!==5||
      !["caseRef","consentRef","formRef","link","expiresAt"].every(field=>Object.hasOwn(message,field))||message.caseRef!==caseRef||message.consentRef!==consentRef||message.formRef!==formRef||
      !validateFinancialCaptureLink(origin,message.link)||!Number.isFinite(now))throw denied();
    const expires=time(message.expiresAt),link=message.link;
    if(!Number.isFinite(expires)||expires<=now||typeof pass!=="function")throw denied();
    if(!await permission())return null;
    now=clock();if(!Number.isFinite(now)||now>=expires)throw denied();
    const deliveryRef="MFIN-D-"+randomBytes(16).toString("hex");
    const linkDigest=createHmac("sha256",key).update(JSON.stringify(["financial-capture-link-v1",link]),"utf8").digest("hex");
    // Check the actual granted receipt where it was recorded; do not trust a caller's decision flag.
    const reserved=await db.$queryRawUnsafe<{deliveryRef:string}[]>(`INSERT INTO public."CrmFinancialConsentLinkDelivery"
      ("caseRef","consentRef","formRef","deliveryRef","actDigest","authorizationDigest","linkDigest","reservedAt","expiresAt")
      SELECT c."caseRef",c."consentRef",$3,$4,c."actDigest",d."authorizationDigest",$7,$8::timestamptz,$9::timestamptz
      FROM public."CrmFinancialConsentChallenge" c JOIN public."CrmFinancialConsentDecision" d ON d."consentRef"=c."consentRef"
      WHERE c."caseRef"=$1 AND c."consentRef"=$2 AND c."actDigest"=$5 AND d."authorizationDigest"=$6 AND d.decision='granted'
        AND c."consentVersion"='risk-finser-v1' AND c.act='evaluate-financial-risk'
        AND d."recordedAt"<=$8::timestamptz AND c."expiresAt">$8::timestamptz AND c."expiresAt">=$9::timestamptz
      ON CONFLICT DO NOTHING RETURNING "deliveryRef"`,caseRef,consentRef,formRef,deliveryRef,actDigest,authorizationDigest,linkDigest,new Date(now).toISOString(),message.expiresAt);
    if(reserved.length!==1)return null;
    // No duplicate delivery even if the callback is interrupted or returns an uncertain result.
    if(!await permission())throw new Error("La entrega quedó reservada, pero la revisión vigente no habilita su envío.");
    const passAt=clock();if(!Number.isFinite(passAt)||passAt>=expires)throw denied();
    try{await pass(link,deliveryRef);}catch{throw new Error("La entrega quedó reservada sin confirmación. No se debe volver a intentar automáticamente.");}
    return {caseRef,consentRef,formRef,deliveryRef,expiresAt:message.expiresAt,status:"reserved"};
  }
  return Object.freeze({reserveAndPass});
}
