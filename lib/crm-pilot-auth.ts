import "server-only";
import { timingSafeEqual } from "node:crypto";
import { CrmError, crmText, crmUuid } from "./crm-core";
import type { CrmActor } from "./crm-types";

export const PILOT_ACTOR_KEY = "service:movil-ai-pilot";
export const PILOT_ACTOR_NAME = "Sofía · Asistente de IA";
const day = 86_400_000;
export type PilotConfig = { ids: readonly string[]; paused: readonly string[]; startsAt: string; expiresAt: string };
export type PilotIntent = { conversationId: string; inboundMessageId: string; version: number; requestId: string; text: string };
type PilotContext = { config: PilotConfig; intent: PilotIntent };
const principals = new WeakMap<CrmActor, PilotContext>();

function disabled(): never { throw new CrmError("El piloto comercial está desactivado o fuera de su vigencia.",503,"PILOT_DISABLED"); }
function idsOf(value: string | undefined): string[] {
  if(!value)return [];
  return value.split(",").map(value=>crmUuid(value.trim()));
}
export function readPilotConfig(now = new Date(), env = process.env): PilotConfig {
  if(env.MOVIL_PILOT_ENABLED!=="true")disabled();
  let ids: string[], paused: string[];
  try { ids=idsOf(env.MOVIL_PILOT_CONVERSATIONS); paused=idsOf(env.MOVIL_PILOT_PAUSED_CONVERSATIONS); }
  catch { return disabled(); }
  const start = Date.parse(env.MOVIL_PILOT_START_AT || "");
  if(ids.length!==5||new Set(ids).size!==5||new Set(paused).size!==paused.length||paused.some(id=>!ids.includes(id))||
      !Number.isFinite(start)||now.getTime()<start||now.getTime()>=start+7*day)disabled();
  return {ids:Object.freeze(ids),paused:Object.freeze(paused),startsAt:new Date(start).toISOString(),expiresAt:new Date(start+7*day).toISOString()};
}
export function authorizePilot(request: Request, now = new Date(), env = process.env): PilotConfig {
  const url=new URL(request.url),protocol=request.headers.get("x-forwarded-proto");
  if(url.hostname!=="conectamos.app" && request.headers.get("host")!=="conectamos.app" ||
    (url.protocol!=="https:"&&protocol!=="https"))throw new CrmError("Origen del piloto no autorizado.",403,"PILOT_ORIGIN");
  const expected=env.MOVIL_PILOT_SERVICE_TOKEN||"", header=request.headers.get("authorization")||"";
  if(!/^[a-f\d]{64}$/i.test(expected)||!/^Bearer [a-f\d]{64}$/i.test(header)||
    !timingSafeEqual(Buffer.from(expected,"utf8"),Buffer.from(header.slice(7),"utf8")))throw new CrmError("Acceso del piloto no autorizado.",401,"PILOT_UNAUTHENTICATED");
  return readPilotConfig(now,env);
}
export function pilotIntent(raw: Record<string,unknown>, config: PilotConfig): PilotIntent {
  if(Object.keys(raw).length!==5||Object.keys(raw).some(key=>!["conversationId","inboundMessageId","version","requestId","text"].includes(key))||
    !Number.isSafeInteger(raw.version)||Number(raw.version)<1)throw new CrmError("Respuesta del piloto inválida.");
  const conversationId=crmUuid(raw.conversationId);
  if(!config.ids.includes(conversationId)||config.paused.includes(conversationId))throw new CrmError("La conversación no está habilitada para el piloto.",403,"PILOT_SCOPE");
  const text=crmText(raw.text,1200);
  const normalized=normalizeText(text);
  if(/https?:\/\/|www\.|\d{8,}|(?:enviame|envia|comparte|proporciona|dime|indica)\s+(?:tu\s+)?(?:cedula|documento|contrase[nñ]a|pin|clave|codigo de seguridad|datos bancarios)/i.test(normalized))
    throw new CrmError("El mensaje requiere supervisión adicional.",409,"PILOT_SENSITIVE_CONTENT");
  return {conversationId,inboundMessageId:crmUuid(raw.inboundMessageId),requestId:crmUuid(raw.requestId),version:Number(raw.version),text};
}
function normalizeText(text: string) { return text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase(); }
// This expression is also used by the server-side scoped SQL (translated accents).
export const PILOT_HOLD_PATTERN="(^|[^a-z])(stop|salir|basta|rechazar|no autorizo|no me interesa|no me (escriban|escribas|contacten|contactes|llamen|llames)|no quiero (mensajes|que me escriban|que me contacten|continuar|seguir)|retiro (mi )?consentimiento|revoco (mi )?consentimiento|atencion humana|asesor humano|hablar con (una )?persona|hablar con (un )?humano)([^a-z]|$)";
export function pilotHoldText(text: string) { return new RegExp(PILOT_HOLD_PATTERN,"i").test(normalizeText(text)); }

/** Technical identity, deliberately not an authenticated human CRM identity. */
export function createPilotActor(config: PilotConfig, intent: PilotIntent): CrmActor {
  const actor=Object.freeze({userId:0,profileId:null,key:PILOT_ACTOR_KEY,name:PILOT_ACTOR_NAME,central:false,sedeId:0,sessionKey:"pilot-service"});
  principals.set(actor,{config,intent:Object.freeze({...intent})});
  return actor;
}
export function isPilotActor(actor: CrmActor) { return principals.has(actor); }
/** Revalidates the pause, immutable allowlist and validity at every transaction. */
export function requirePilotActor(actor: CrmActor, now = new Date()): PilotContext {
  const context=principals.get(actor);
  if(!context)throw new CrmError("Identidad técnica no autorizada.",403,"PILOT_SCOPE");
  const config=readPilotConfig(now);
  if(context.config.startsAt!==config.startsAt||!config.ids.includes(context.intent.conversationId)||config.paused.includes(context.intent.conversationId))
    throw new CrmError("El piloto ya no autoriza esta conversación.",403,"PILOT_SCOPE");
  return {...context,config};
}
