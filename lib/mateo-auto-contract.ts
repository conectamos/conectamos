import "server-only";
import {createHash,createHmac,timingSafeEqual} from "node:crypto";

export const MATEO_AUTO_PATH="/api/movil-ai-mateo-auto-test";
export const MATEO_AUTO_MARKER="PRUEBA MATEO AUTO V1";
export const MATEO_AUTO_DRAFT="¡Hola! Soy Mateo de CONECTAMOS. Con gusto te ayudo a revisar opciones. ¿Ya tienes en mente algún celular o me cuentas para qué lo necesitas?";
export const MATEO_AUTO_DRAFT_DIGEST=createHash("sha256").update(MATEO_AUTO_DRAFT,"utf8").digest("hex");
export const MATEO_AUTO_ACTOR="service:movil-ai-mateo-auto";
export const MATEO_AUTO_NAME="Mateo · Asistente de IA";
export type Env=Record<string,string|undefined>;
export type MateoAutoConfig={conversationId:string;inboundId:string|null;sourceVersion:number|null;recipientDigest:string|null;
  previousInboundId:string|null;recipientSuffix:string|null;key:string;
  excluded:readonly string[];start:number;expires:number;consentExpires:number;evidenceRef:string;paused:boolean};
export type MateoAutoRequest={eventId:string;conversationRef:string;inboundMessageId:string;sourceVersion:number;requestRef:string;draft:string;draftDigest:string};
export type MateoAutoRefs=Omit<MateoAutoRequest,"draft">;
export type MateoAutoReceipt=MateoAutoRefs&{status:"accepted"|"queued"|"sending"|"uncertain"|"failed";
  deliveryStatus:"accepted"|"sent"|"delivered"|"read"|"queued"|"sending"|"uncertain"|"failed";messageRef:string|null;sentAt:string|null};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hex=/^[a-f0-9]{64}$/i;
const iso=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
const day=86_400_000;
const time=(value:string|undefined)=>value&&iso.test(value)?Date.parse(value):NaN;
export const same=(a:string,b:string)=>timingSafeEqual(createHash("sha256").update(a).digest(),createHash("sha256").update(b).digest());
const invalid=(status:number)=>new MateoAutoError(status);
export class MateoAutoError extends Error{constructor(readonly status:number){super("Mateo auto test unavailable");}}

export function readMateoAutoConfig(request:Request,env:Env):MateoAutoConfig|null{
  const url=new URL(request.url),host=url.host==="conectamos.app"||request.headers.get("host")==="conectamos.app";
  if(!host||url.protocol!=="https:"&&request.headers.get("x-forwarded-proto")!=="https"||url.pathname!==MATEO_AUTO_PATH||url.search||url.hash)
    throw invalid(403);
  if(!["GET","POST"].includes(request.method))throw invalid(405);
  const token=env.MOVIL_MATEO_AUTO_TOKEN??"",key=env.MOVIL_MATEO_AUTO_REFERENCE_KEY??"",header=request.headers.get("authorization")??"";
  if(!hex.test(token)||!/^Bearer [a-f0-9]{64}$/i.test(header)||!same(token,header.slice(7)))throw invalid(401);
  const sofia=env.MOVIL_PILOT_SERVICE_TOKEN??"";
  const sameKey=(a:string,b:string)=>same(a.toLowerCase(),b.toLowerCase());
  if(!hex.test(key)||!hex.test(sofia)||sameKey(token,key)||sameKey(token,sofia)||sameKey(key,sofia)||
    [env.MOVIL_MATEO_TEST_TOKEN,env.MOVIL_MATEO_TEST_REFERENCE_KEY].some(existing=>!!existing&&(sameKey(token,existing)||sameKey(key,existing))))throw invalid(503);
  if(env.MOVIL_MATEO_AUTO_ENABLED!=="true")return null;
  if(env.MOVIL_MATEO_AUTO_CONSENT_GRANTED!=="true"||!["true","false"].includes(env.MOVIL_MATEO_AUTO_PAUSED??""))return null;
  const conversationId=(env.MOVIL_MATEO_AUTO_CONVERSATION_ID??"").toLowerCase(),inboundId=env.MOVIL_MATEO_AUTO_INBOUND_ID?.toLowerCase()||null;
  const version=env.MOVIL_MATEO_AUTO_SOURCE_VERSION||null;
  const excluded=(env.MOVIL_PILOT_CONVERSATIONS??"").split(",").map(value=>value.trim().toLowerCase());
  const recipientDigest=env.MOVIL_MATEO_AUTO_RECIPIENT_SHA256||null,previousInboundId=env.MOVIL_MATEO_AUTO_PREVIOUS_INBOUND_ID?.toLowerCase()||null,
    recipientSuffix=env.MOVIL_MATEO_AUTO_RECIPIENT_SUFFIX||null,evidenceRef=env.MOVIL_MATEO_AUTO_CONSENT_EVIDENCE_REF??"";
  const start=time(env.MOVIL_MATEO_AUTO_START_AT),expires=time(env.MOVIL_MATEO_AUTO_EXPIRES_AT),consentExpires=time(env.MOVIL_MATEO_AUTO_CONSENT_EXPIRES_AT);
  if(!uuid.test(conversationId)||(inboundId!==null&&!uuid.test(inboundId))||(version!==null&&(!/^[1-9]\d{0,8}$/.test(version)||!Number.isSafeInteger(Number(version))))||
    excluded.length!==5||new Set(excluded).size!==5||excluded.some(v=>!uuid.test(v))||excluded.includes(conversationId)||
    !(recipientDigest!==null&&/^[a-f0-9]{64}$/.test(recipientDigest)&&previousInboundId===null&&recipientSuffix===null||
      recipientDigest===null&&previousInboundId!==null&&uuid.test(previousInboundId)&&previousInboundId!==inboundId&&recipientSuffix!==null&&/^\d{4}$/.test(recipientSuffix))||
    !/^MATEO-AUTO-CONSENT-[a-f0-9]{32}$/.test(evidenceRef)||
    ![start,expires,consentExpires].every(Number.isFinite)||expires<=start||consentExpires<=start||expires-start>day)
    throw invalid(503);
  return {conversationId,inboundId,sourceVersion:version===null?null:Number(version),excluded:Object.freeze(excluded),recipientDigest,previousInboundId,recipientSuffix,evidenceRef,key,start,expires,consentExpires,
    paused:env.MOVIL_MATEO_AUTO_PAUSED==="true"};
}
export function mateoAutoActive(config:MateoAutoConfig,now:number){
  return !config.paused&&Number.isFinite(now)&&now>=config.start&&now<config.expires&&now<config.consentExpires;
}
export function sameMateoAutoConfig(left:MateoAutoConfig,right:MateoAutoConfig|null){
  return !!right&&JSON.stringify(left)===JSON.stringify(right);
}
export function mateoAutoRecipientDigest(contactId:string,key:string){
  return createHmac("sha256",key).update("conectamos-mateo-auto:recipient:"+contactId,"utf8").digest("hex");
}
function opaque(kind:"C"|"E"|"M"|"R",value:string,key:string){
  return "MATEO-AUTO-"+kind+"-"+createHmac("sha256",key).update("conectamos-mateo-auto:"+kind+":"+value.toLowerCase(),"utf8").digest("hex").slice(0,32);
}
export function mateoAutoReferences(config:MateoAutoConfig,inboundId:string,version:number):MateoAutoRefs{
  return {eventId:opaque("E",inboundId,config.key),conversationRef:opaque("C",config.conversationId,config.key),
    inboundMessageId:opaque("M",inboundId,config.key),sourceVersion:version,requestRef:opaque("R",config.conversationId+":"+inboundId,config.key),draftDigest:MATEO_AUTO_DRAFT_DIGEST};
}
export function mateoAutoMessageRef(id:string,key:string){return opaque("M",id,key);}
export function mateoAutoRequestId(conversationId:string,inboundId:string):string{
  // Internal request identity is immutable across token rotation and conversation version.
  const raw=createHash("sha256").update("conectamos-mateo-auto-request-v1:"+conversationId+":"+inboundId).digest("hex").slice(0,32).split("");
  raw[12]="4";raw[16]="8";
  const id=raw.join("");return id.slice(0,8)+"-"+id.slice(8,12)+"-"+id.slice(12,16)+"-"+id.slice(16,20)+"-"+id.slice(20);
}
export const mateoAutoFingerprint=(refs:MateoAutoRefs)=>"mateo-auto:"+createHash("sha256").update(JSON.stringify(refs)).digest("hex");
export function parseMateoAutoRequest(value:unknown):MateoAutoRequest|null{
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const keys=["eventId","conversationRef","inboundMessageId","sourceVersion","requestRef","draft","draftDigest"];
  const v=value as MateoAutoRequest;
  if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||!/^MATEO-AUTO-E-[a-f0-9]{32}$/.test(v.eventId)||
    !/^MATEO-AUTO-C-[a-f0-9]{32}$/.test(v.conversationRef)||!/^MATEO-AUTO-M-[a-f0-9]{32}$/.test(v.inboundMessageId)||
    !/^MATEO-AUTO-R-[a-f0-9]{32}$/.test(v.requestRef)||!Number.isSafeInteger(v.sourceVersion)||v.sourceVersion<1||
    v.draft!==MATEO_AUTO_DRAFT||v.draftDigest!==MATEO_AUTO_DRAFT_DIGEST)return null;
  return v;
}
export function matchesMateoAutoRequest(req:MateoAutoRequest,refs:MateoAutoRefs){
  return req.eventId===refs.eventId&&req.conversationRef===refs.conversationRef&&req.inboundMessageId===refs.inboundMessageId&&
    req.sourceVersion===refs.sourceVersion&&req.requestRef===refs.requestRef&&req.draftDigest===refs.draftDigest&&req.draft===MATEO_AUTO_DRAFT;
}
