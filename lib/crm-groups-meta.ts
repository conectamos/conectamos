import "server-only";
import { createHash } from "node:crypto";
import { AttentionMetaError, validateMetaAttentionMedia } from "./crm-meta";
import { isMetaBusinessUserId, isMetaPhoneRecipient } from "./crm-meta-identity";
import { isCrmGroupId } from "./crm-groups-types";
import type { CrmGroupEvents, CrmGroupScope, CrmGroupSendResult, CrmGroupAttachmentInput } from "./crm-groups-types";

// Official contracts (no provider bridge or credentials from the direct line):
// https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/groups-messaging
// https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/reference
// https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/webhooks
// https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status
type Env = Record<string, string | undefined>;
type Dict = Record<string, unknown>;
export type CrmGroupsConfig = { scope: CrmGroupScope; accessToken: string | null; graphApiVersion: string | null; sendEnabled: boolean };
export type CrmGroupSendOptions = { fetch?: typeof fetch; beforePost?: () => Promise<void>; timeoutMs?: number };
const GRAPH = "https://graph.facebook.com";
const ID = /^\d{5,30}$/;
const WAMID = /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const MAX_WEBHOOK = 1024 * 1024, MAX_RESPONSE = 256 * 1024;
const dict = (value: unknown): Dict => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const str = (value: unknown) => typeof value === "string" ? value : "";
const token = (value: unknown): value is string => typeof value === "string" && value.length >= 8 && value.length <= 8192 && !/[\s\u0000-\u001f\u007f]/.test(value);
function lineName(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 160) return null;
  const name = value.normalize("NFC").replace(/\p{White_Space}+/gu," ").replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,"").trim();
  return name || null;
}
function validScope(scope: CrmGroupScope) {
  return Boolean(scope && ID.test(scope.wabaId) && ID.test(scope.phoneNumberId) && isCrmGroupId(scope.groupId) && lineName(scope.name));
}
/** Four independent scope settings enable inbound routing. Outbound credentials
 * are optional for reception and never fall back to CRM_WHATSAPP_ACCESS_TOKEN. */
export function readCrmGroupsConfig(env: Env = process.env): CrmGroupsConfig | null {
  const scope = { wabaId: env.CRM_WHATSAPP_GROUPS_WABA_ID?.trim() || "", phoneNumberId: env.CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID?.trim() || "",
    groupId: env.CRM_WHATSAPP_GROUPS_GROUP_ID?.trim() || "", name: lineName(env.CRM_WHATSAPP_GROUPS_NAME) || "" };
  if (!validScope(scope) || scope.wabaId === env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() || scope.phoneNumberId === env.CRM_WHATSAPP_PHONE_NUMBER_ID?.trim()) return null;
  const accessToken = token(env.CRM_WHATSAPP_GROUPS_ACCESS_TOKEN) && env.CRM_WHATSAPP_GROUPS_ACCESS_TOKEN !== env.CRM_WHATSAPP_ACCESS_TOKEN ? env.CRM_WHATSAPP_GROUPS_ACCESS_TOKEN : null;
  const graphApiVersion = /^v\d{2}\.0$/.test(env.CRM_WHATSAPP_GRAPH_API_VERSION || "") ? env.CRM_WHATSAPP_GRAPH_API_VERSION! : null;
  return { scope, accessToken, graphApiVersion, sendEnabled: env.CRM_WHATSAPP_GROUPS_SEND_ENABLED === "true" && Boolean(accessToken && graphApiVersion) };
}
function timestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== "string" || !/^\d{10}$/.test(value)) return null;
  const time = Number(value) * 1000;
  return time >= Date.UTC(2020,0,1) && time <= Date.now() + 300000 ? new Date(time).toISOString() : null;
}
function content(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() && value.length <= max && !CONTROL.test(value) ? value : null;
}
function identity(message: Dict, contacts: unknown[]): { participantId: string; author: string } | null {
  const phone = isMetaPhoneRecipient(message.from) ? message.from : null, user = isMetaBusinessUserId(message.from_user_id) ? message.from_user_id : null;
  if (message.from !== undefined && !phone || message.from_user_id !== undefined && !user || !phone && !user) return null;
  const matching = contacts.map(dict).filter(row => phone && row.wa_id === phone || user && row.user_id === user);
  const phones = new Set(phone ? [phone] : []), users = new Set(user ? [user] : []);
  for (const row of matching) {
    if (row.wa_id !== undefined) { if (!isMetaPhoneRecipient(row.wa_id)) return null; phones.add(row.wa_id); }
    if (row.user_id !== undefined) { if (!isMetaBusinessUserId(row.user_id)) return null; users.add(row.user_id); }
  }
  if (phones.size > 1 || users.size > 1) return null;
  const profileValue = (key: string) => {
    const names = new Set(matching.map(row => lineName(dict(row.profile)[key])).filter((name): name is string => Boolean(name)));
    return names.size === 1 ? [...names][0] : null;
  };
  let author = profileValue("name") || profileValue("username") || "Autor no disponible";
  if ([...phones,...users].some(id => author.includes(id))) author = "Autor no disponible";
  // This identifier is server-only. The public Groups DTO exposes author only.
  return { participantId: user || [...users][0] || phone!, author };
}
const unsupported: Record<string,string> = { image:"Imagen recibida", audio:"Audio recibido", video:"Video recibido", document:"Documento recibido", sticker:"Sticker recibido", unsupported:"Contenido no compatible recibido" };
function messageText(message: Dict): string | null {
  if (message.type === "text") return content(dict(message.text).body,16000);
  const type = str(message.type);
  if (!Object.hasOwn(unsupported,type)) return null; // Reactions, system events and unknown types are outside this text pilot.
  const caption = content(dict(message[type]).caption,1024);
  return `${caption ? `${caption}\n\n` : ""}[${unsupported[type]}; archivo no disponible en este piloto de grupos.]`;
}
/** HMAC must be verified by the shared callback BEFORE this parser is called.
 * Membership/participant events never create CRM users or grant permissions. */
export function parseCrmGroupWebhook(raw: Uint8Array, scope: CrmGroupScope): CrmGroupEvents {
  if (!validScope(scope) || !(raw instanceof Uint8Array) || raw.byteLength > MAX_WEBHOOK) throw new AttentionMetaError("INVALID_GROUP_WEBHOOK","Webhook de grupos inválido.",400);
  let body: Dict;
  try { body = dict(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw))); }
  catch { throw new AttentionMetaError("INVALID_GROUP_WEBHOOK","Webhook de grupos inválido.",400); }
  const events: CrmGroupEvents = { scope: {...scope}, messages:[], statuses:[], availability:[] }, seen = new Set<string>();
  if (body.object !== "whatsapp_business_account") return events;
  for (const entry of list(body.entry).map(dict)) {
    if (entry.id !== scope.wabaId) continue;
    for (const change of list(entry.changes).map(dict)) {
      const value = dict(change.value);
      if (value.messaging_product !== "whatsapp" || dict(value.metadata).phone_number_id !== scope.phoneNumberId) continue;
      if (change.field === "messages") {
        for (const message of list(value.messages).map(dict)) {
          if (message.group_id !== scope.groupId || !WAMID.test(str(message.id))) continue;
          const sentAt = timestamp(message.timestamp), sender = identity(message,list(value.contacts)), text = messageText(message);
          const key = `message:${str(message.id)}`;
          if (!sentAt || !sender || !text || seen.has(key)) continue;
          seen.add(key); events.messages.push({wamid:str(message.id),...sender,text,sentAt});
        }
        for (const status of list(value.statuses).map(dict)) {
          if (status.recipient_type !== "group" || status.recipient_id !== scope.groupId || status.group_id !== undefined && status.group_id !== scope.groupId ||
            !WAMID.test(str(status.id)) || !["sent","delivered","read","failed"].includes(str(status.status))) continue;
          // A failure for one participant does not prove the entire group send
          // failed. The aggregate pilot must not offer a resend for that case.
          if (status.status === "failed" && ["recipient_participant_id","recipient_participant_user_id","recipient_participant_parent_user_id"].some(key=>status[key]!==undefined)) continue;
          const sentAt = timestamp(status.timestamp), reference = UUID.test(str(status.biz_opaque_callback_data)) ? str(status.biz_opaque_callback_data).toLowerCase() : null;
          const key = `status:${str(status.id)}:${str(status.status)}:${sentAt}:${reference}`;
          if (!sentAt || seen.has(key)) continue;
          seen.add(key); events.statuses.push({wamid:str(status.id),status:status.status as CrmGroupEvents["statuses"][number]["status"],sentAt,reference});
        }
      } else if (["group_lifecycle_update","group_status_update"].includes(str(change.field))) {
        for (const group of list(value.groups).map(dict)) {
          if (group.group_id !== scope.groupId || group.errors !== undefined && (!Array.isArray(group.errors) || group.errors.length)) continue;
          const statuses: Record<string,CrmGroupEvents["availability"][number]["status"]> = change.field === "group_status_update"
            ? {group_suspend:"suspended",group_suspend_cleared:"active"} : {group_create:"active",group_delete:"deleted"};
          const status = Object.hasOwn(statuses,str(group.type)) ? statuses[str(group.type)] : null, sentAt = timestamp(group.timestamp);
          if (status && sentAt) events.availability.push({status,sentAt});
        }
      }
    }
  }
  return events;
}
async function responseJson(response: Response, signal: AbortSignal): Promise<Dict> {
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE)) { void response.body?.cancel().catch(()=>undefined); throw new Error("Invalid response size"); }
  const reader = response.body?.getReader(); if (!reader) throw new Error("Missing response");
  const cancel = () => { void reader.cancel().catch(()=>undefined); };
  signal.addEventListener("abort",cancel,{once:true}); let size = 0; const parts: Uint8Array[] = [];
  try {
    for (;;) {
      if (signal.aborted) throw new Error("Request expired");
      const part = await reader.read(); if (signal.aborted) throw new Error("Request expired"); if (part.done) break;
      size += part.value.byteLength; if (size > MAX_RESPONSE) { await reader.cancel(); throw new Error("Invalid response size"); } parts.push(part.value);
    }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts,size)));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid response"); return parsed as Dict;
  } finally { signal.removeEventListener("abort",cancel); reader.releaseLock(); }
}
/** One explicit attempt only. A timeout/malformed ACK after POST is uncertain;
 * the durable outbox reconciles it with scoped statuses, never an automatic retry. */
function createGroupTransport(config: CrmGroupsConfig, options: CrmGroupSendOptions) {
  if (!config || !validScope(config.scope) || config.sendEnabled !== true || !token(config.accessToken) || !/^v\d{2}\.0$/.test(config.graphApiVersion || "")) return null;
  const scope = {...config.scope}, accessToken = config.accessToken, version = config.graphApiVersion!;
  const transport = options.fetch || fetch, timeoutMs = Math.max(1,Math.min(30000,options.timeoutMs || 12000)), expires = Date.now()+timeoutMs;
  async function request(path:string,query:Record<string,string>={},body?:Dict|FormData) {
    const remaining = expires-Date.now(); if (remaining <= 0) throw new Error("Request expired");
    const controller = new AbortController(), url = new URL(`${GRAPH}/${version}/${path}`);
    for (const [key,value] of Object.entries(query)) url.searchParams.set(key,value);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_,reject)=>{ timer=setTimeout(()=>{controller.abort();reject(new Error("Request expired"));},remaining); });
    const work = (async()=>{const response=await transport(url,{method:body?"POST":"GET",headers:{Authorization:`Bearer ${accessToken}`,...(body&&!(body instanceof FormData)?{"Content-Type":"application/json"}:{})},
      ...(body?{body:body instanceof FormData?body:JSON.stringify(body)}:{}),signal:controller.signal,redirect:"error",cache:"no-store",credentials:"omit"});
      if(controller.signal.aborted){void response.body?.cancel().catch(()=>undefined);throw new Error("Request expired");}
      return {response,json:await responseJson(response,controller.signal)};})();
    try { return await Promise.race([work,deadline]); } finally { if(timer)clearTimeout(timer); }
  }
  async function graph(path:string,query:Record<string,string>={}) {const result=await request(path,query);if(!result.response.ok||result.json.error)throw new Error("Preflight failed");return result.json;}
  async function contains(path:string,field:"phone"|"group",target:string) {
    let after="";const seen=new Set<string>();
    for(let page=0;page<10;page++){
      const result=await graph(path,{limit:"100",...(field==="phone"?{fields:"id"}:{}),...(after?{after}:{})});
      const data=field==="phone"?result.data:Array.isArray(result.data)?result.data:dict(result.data).groups;
      if(!Array.isArray(data))throw new Error("Invalid preflight");
      if(data.some(row=>dict(row).id===target))return true;
      const paging=dict(result.paging),next=str(dict(paging.cursors).after);
      if(!paging.next)return false;
      if(!next||next.length>2048||/[\s\u0000-\u001f\u007f]/.test(next)||seen.has(next))throw new Error("Invalid pagination");
      seen.add(next);after=next;
    }
    return false;
  }
  async function verify() {
    const phone=await graph(scope.phoneNumberId,{fields:"id,status"});
    if(phone.id!==scope.phoneNumberId||phone.status!=="CONNECTED")throw new Error("Phone not verified");
    if(!await contains(`${scope.wabaId}/phone_numbers`,"phone",scope.phoneNumberId)||!await contains(`${scope.phoneNumberId}/groups`,"group",scope.groupId))throw new Error("Group not verified");
    const group=await graph(encodeURIComponent(scope.groupId),{fields:"id,suspended,total_participant_count"}),participants=group.total_participant_count;
    if(group.messaging_product!=="whatsapp"||group.id!==scope.groupId||group.suspended!==false||
      !(typeof participants==="number"||typeof participants==="string"&&/^\d+$/.test(participants))||!Number.isSafeInteger(Number(participants))||Number(participants)<1)throw new Error("Group unavailable");
  }
  const current=()=>Date.now()<expires&&validScope(config.scope)&&config.sendEnabled===true&&config.accessToken===accessToken&&config.graphApiVersion===version&&
    Object.entries(scope).every(([key,value])=>config.scope[key as keyof CrmGroupScope]===value);
  return {scope,request,graph,verify,current};
}
type GroupMedia = Omit<CrmGroupAttachmentInput,'bytes'|'fileName'> & {mediaId:string};
function mediaHash(value:unknown):string|null{
  if(typeof value!=='string')return null;if(/^[a-f\d]{64}$/i.test(value))return value.toLowerCase();
  return /^[A-Za-z0-9+/]{43}=$/.test(value)?Buffer.from(value,'base64').toString('hex'):null;
}
async function sendPayload(config:CrmGroupsConfig,message:{id:string;text:string},options:CrmGroupSendOptions,media?:GroupMedia):Promise<CrmGroupSendResult>{
  const channel=createGroupTransport(config,options);if(!channel)return {status:'failed'};
  const {scope}=channel;
  try{
    await channel.verify();
    if(media){
      const metadata=await channel.graph(media.mediaId,{phone_number_id:scope.phoneNumberId});
      if(metadata.id!==media.mediaId||str(metadata.mime_type).split(';')[0].trim().toLowerCase()!==media.mimeType||Number(metadata.file_size)!==media.size||mediaHash(metadata.sha256)!==media.sha256) return {status:'failed'};
    }
  }catch{return {status:'failed'};}
  // Caller authorization failures remain caller errors, not ambiguous network sends.
  if(options.beforePost)await options.beforePost();
  if(!channel.current())return {status:'failed'};
  try {
    const payload:Dict=media?{type:media.kind,[media.kind]:{id:media.mediaId,...(media.kind==='image'&&message.text?{caption:message.text}:{})}}:{type:'text',text:{body:message.text,preview_url:false}};
    const {response,json}=await channel.request(`${scope.phoneNumberId}/messages`,{}, {messaging_product:"whatsapp",recipient_type:"group",to:scope.groupId,...payload,biz_opaque_callback_data:message.id});
    if(!response.ok){const error=dict(json.error);return {status:response.status>=400&&response.status<500&&Number.isSafeInteger(error.code)?"failed":"uncertain"};}
    const messages=list(json.messages),receipt=dict(messages[0]);
    if(json.error||json.messaging_product!=="whatsapp"||messages.length!==1||!WAMID.test(str(receipt.id)))return {status:"uncertain"};
    if([json,receipt].some(record=>record.recipient_type!==undefined&&record.recipient_type!=="group"))return {status:"uncertain"};
    for(const record of [json,receipt])for(const key of ["recipient_id","group_id"])if(record[key]!==undefined&&record[key]!==scope.groupId)return {status:"uncertain"};
    return {status:"accepted",wamid:str(receipt.id)};
  } catch { return {status:"uncertain"}; }
}
export async function sendCrmGroupText(config:CrmGroupsConfig,message:{id:string;text:string},options:CrmGroupSendOptions={}):Promise<CrmGroupSendResult>{
  if(!message||!UUID.test(message.id)||!content(message.text,4096))return {status:'failed'};
  return sendPayload(config,message,options);
}
export async function sendCrmGroupMedia(config:CrmGroupsConfig,message:{id:string;text:string;media:GroupMedia},options:CrmGroupSendOptions={}):Promise<CrmGroupSendResult>{
  const media=message?.media;
  const mimes=media?.kind==='image'?['image/png','image/jpeg']:['audio/aac','audio/mp4','audio/mpeg','audio/amr','audio/ogg'];
  if(!message||typeof message.text!=='string'||!UUID.test(message.id)||!media||!ID.test(media.mediaId)||!['image','audio'].includes(media.kind)||!mimes.includes(media.mimeType)||!Number.isSafeInteger(media.size)||media.size<1||media.size>(media.kind==='image'?5:16)*1024*1024||!/^[a-f\d]{64}$/.test(media.sha256)||
    media.kind==='audio'&&Boolean(message.text)||media.kind==='image'&&Boolean(message.text)&&!content(message.text,1024))return {status:'failed'};
  return sendPayload(config,message,options,media);
}
export async function uploadCrmGroupMedia(config:CrmGroupsConfig,input:CrmGroupAttachmentInput,options:CrmGroupSendOptions={}):Promise<{mediaId:string}>{
  const checked=validateMetaAttentionMedia({bytes:input.bytes,mimeType:input.mimeType,kind:input.kind,...(input.fileName?{fileName:input.fileName}:{})});
  if(!['image','audio'].includes(checked.kind))throw new AttentionMetaError('UNSUPPORTED_GROUP_MEDIA','El grupo sólo admite imágenes JPEG/PNG y audio.',415);
  if(input.size!==input.bytes.byteLength||input.sha256!==createHash('sha256').update(input.bytes).digest('hex'))throw new AttentionMetaError('INVALID_MEDIA_HASH','Los datos del archivo no coinciden.',400);
  const channel=createGroupTransport(config,options);if(!channel)throw new AttentionMetaError('GROUP_SEND_DISABLED','El canal de grupos no está habilitado.',503);
  try{await channel.verify();}catch{throw new AttentionMetaError('GROUP_SCOPE_UNAVAILABLE','No fue posible verificar la línea y el grupo.',503);}
  if(options.beforePost)await options.beforePost();
  if(!channel.current())throw new AttentionMetaError('GROUP_SCOPE_CHANGED','El canal de grupos cambió.',503);
  const form=new FormData();form.set('messaging_product','whatsapp');form.set('type',checked.mimeType);
  const extensions:Record<string,string>={'image/png':'png','image/jpeg':'jpg','audio/aac':'aac','audio/mp4':'m4a','audio/mpeg':'mp3','audio/amr':'amr','audio/ogg':'ogg'};
  form.set('file',new Blob([Buffer.from(input.bytes)],{type:checked.mimeType}),input.fileName||`archivo.${extensions[checked.mimeType]}`);
  try{
    const {response,json}=await channel.request(`${channel.scope.phoneNumberId}/media`,{},form);
    if(!response.ok||json.error||!ID.test(str(json.id)))throw new Error('Upload not confirmed');return {mediaId:str(json.id)};
  }catch{throw new AttentionMetaError('GROUP_UPLOAD_UNCONFIRMED','No se confirmó la carga del archivo. El mensaje no fue enviado.',502);}
}
