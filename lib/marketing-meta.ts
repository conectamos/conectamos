import "server-only";

// Primary Meta contracts:
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/insights
// https://developers.facebook.com/docs/marketing-api/reference/ads-action-stats/?locale=de_DE
// https://developers.facebook.com/docs/graph-api/results/
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/currencies
// https://developers.facebook.com/docs/graph-api/reference/adcampaigngroup/
type Env = Record<string, string | undefined>;
type Dict = Record<string, unknown>;
export type MarketingMetaLevel = "account" | "campaign" | "adset" | "ad";
export type MarketingMetaConfig = { businessId:string; adAccountId:string; accessToken:string; graphVersion:string; pageId:string|null; instagramId:string|null; verifiedAccountScope:string|null };
export type MarketingMetaAccount = { id:string; accountId:string; businessId:string; name:string; currency:"COP"; timezoneName:string; accountStatus:number|null };
export type MarketingMetaObject = { id:string; level:Exclude<MarketingMetaLevel,"account">; name:string; status:string|null; effectiveStatus:string|null;
  objective:string|null; campaignId:string|null; adsetId:string|null; dailyBudgetMinor:string|null; lifetimeBudgetMinor:string|null; dailyBudgetCop:number|null; lifetimeBudgetCop:number|null };
export type MarketingMetaInsight = { level:MarketingMetaLevel; objectId:string; name:string|null; campaignId:string|null; adsetId:string|null; adId:string|null;
  since:string; until:string; currency:"COP"; breakdowns:Record<string,string>; spendCop:number|null; impressions:number|null; reach:number|null; clicks:number|null;
  frequency:number|null; cpcCop:number|null; cpmCop:number|null; cppCop:number|null; ctr:number|null; conversationsStarted:number|null; newMessagingContacts:number|null;
  costPerConversationCop:number|null; attributionSetting:string|null };
export type MarketingMetaSnapshot = { account:MarketingMetaAccount; objects:MarketingMetaObject[]; insights:MarketingMetaInsight[]; syncedAt:string; catalogueStartedAt?:string; range:{since:string;until:string} };
export type MarketingCampaignStatus = "ACTIVE" | "PAUSED";
export type MarketingCampaignTarget = { accountId: string; campaignId: string };
export type MarketingCampaignChange = MarketingCampaignTarget & { expectedStatus: MarketingCampaignStatus; status: MarketingCampaignStatus };
export type MarketingCampaignState = { id: string; status: string; effectiveStatus: string; observedAt: string };
export type MarketingCampaignResult = { outcome: "confirmed" | "conflict"; campaign: MarketingCampaignState } | { outcome: "pending" };
export type MarketingInsightQuery = { since:string;until:string;level:MarketingMetaLevel;breakdowns?:string[];timeIncrement?:"all_days"|1 };
type Options = { env?:Env; fetch?:typeof fetch; now?:()=>number; timeoutMs?:number; maxPages?:number };
const GRAPH="https://graph.facebook.com", ID=/^\d{5,30}$/, VERSION=/^v\d{2}\.0$/, MAX_NUMBER=1_000_000_000_000;
export const MARKETING_CONVERSATION_ACTION="onsite_conversion.messaging_conversation_started_7d";
export const MARKETING_NEW_CONTACT_ACTION="onsite_conversion.messaging_first_reply";
const object=(value:unknown):Dict=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Dict:{};
const text=(value:unknown,max=512):string|null=>typeof value==="string"&&value.trim()&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value)?value:null;
const numericId=(value:unknown):value is string=>typeof value==="string"&&ID.test(value);
const validToken=(value:string)=>value.length>=8&&value.length<=8192&&!/[\s\u0000-\u001f\u007f]/.test(value);
function campaignAccessToken(env:Env) {
  const token=env.MARKETING_META_CAMPAIGN_ACCESS_TOKEN||"";
  return validToken(token)?token:null;
}
export function marketingCampaignStateConfigured(env:Env=process.env) {
  return Boolean(readMarketingMetaConfig(env)&&campaignAccessToken(env));
}
export class MarketingMetaError extends Error {
  constructor(public code:string,message:string,public status=503,public retryable=false,public retryAfterMs:number|null=null){super(message);this.name="MarketingMetaError";}
}
function invalid(message="Meta devolvió datos que no se pueden verificar."):never {throw new MarketingMetaError("META_INVALID_RESPONSE",message,502);}
/** No defaults, account enumeration, browser keys or WhatsApp credential fallback. */
export function readMarketingMetaConfig(env:Env=process.env):MarketingMetaConfig|null {
  const businessId=env.MARKETING_META_BUSINESS_ID?.trim()||"",adAccountId=(env.MARKETING_META_AD_ACCOUNT_ID?.trim()||"").replace(/^act_/,""),accessToken=env.MARKETING_META_ACCESS_TOKEN||"",graphVersion=env.MARKETING_META_GRAPH_API_VERSION||"";
  const pageId=env.MARKETING_META_PAGE_ID?.trim()||null,instagramId=env.MARKETING_META_INSTAGRAM_ID?.trim()||null;
  if(!ID.test(businessId)||!ID.test(adAccountId)||!VERSION.test(graphVersion)||!validToken(accessToken)||pageId&&!ID.test(pageId)||instagramId&&!ID.test(instagramId))return null;
  const verifiedAccountScope=env.MARKETING_META_VERIFIED_ACCOUNT_SCOPE??null;
  if(verifiedAccountScope!==null&&verifiedAccountScope!==`${businessId}:${adAccountId}`)return null;
  return {businessId,adAccountId,accessToken,graphVersion,pageId,instagramId,verifiedAccountScope};
}
export function marketingNumber(value:unknown,integer=false):number|null {
  if(typeof value!=="number"&&typeof value!=="string"||typeof value==="string"&&!/^\d+(?:\.\d{1,8})?$/.test(value))return null;
  const result=Number(value);return Number.isFinite(result)&&result>=0&&result<=MAX_NUMBER&&(!integer||Number.isSafeInteger(result))?result:null;
}
function date(value:unknown):value is string {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const at=new Date(`${value}T00:00:00Z`);return Number.isFinite(at.getTime())&&at.toISOString().slice(0,10)===value;
}
export function marketingRange(input:{since:string;until:string}) {
  if(!input||!date(input.since)||!date(input.until)||input.since>input.until||(Date.parse(input.until)-Date.parse(input.since))/86400000>92)throw new MarketingMetaError("INVALID_RANGE","Selecciona un rango válido de hasta 93 días.",400);
  return {since:input.since,until:input.until};
}
function insightQuery(input:MarketingInsightQuery) {
  const range=marketingRange(input),level=input.level,breakdowns=Array.isArray(input.breakdowns)?[...input.breakdowns].sort():[],combination=breakdowns.join(",");
  if(!["account","campaign","adset","ad"].includes(level)||input.breakdowns!==undefined&&!Array.isArray(input.breakdowns)||!["","country","region","publisher_platform","platform_position,publisher_platform"].includes(combination)||new Set(breakdowns).size!==breakdowns.length||input.timeIncrement!==undefined&&input.timeIncrement!==1&&input.timeIncrement!=="all_days")throw new MarketingMetaError("INVALID_QUERY","Nivel o desglose publicitario no habilitado.",400);
  return {...range,level,breakdowns,timeIncrement:input.timeIncrement};
}
function action(values:unknown,name:string):number|null {
  if(!Array.isArray(values))return null;
  const matches=values.map(object).filter(row=>row.action_type===name);if(!matches.length)return null;
  const numbers=matches.map(row=>marketingNumber(row.value));return numbers.every(value=>value!==null&&value===numbers[0])?numbers[0]:null;
}
const ratio=(numerator:number|null,denominator:number|null)=>numerator!==null&&denominator!==null&&denominator>0?numerator/denominator:null;
function insight(raw:unknown,config:MarketingMetaConfig,query:MarketingInsightQuery):MarketingMetaInsight {
  const row=object(raw),level=query.level;
  if(row.account_id!==config.adAccountId||row.account_currency!=="COP"||!date(row.date_start)||!date(row.date_stop)||row.date_start>row.date_stop||row.date_start<query.since||row.date_stop>query.until)invalid();
  const campaignId=numericId(row.campaign_id)?row.campaign_id:null,adsetId=numericId(row.adset_id)?row.adset_id:null,adId=numericId(row.ad_id)?row.ad_id:null;
  if(level!=="account"&&!campaignId||["adset","ad"].includes(level)&&!adsetId||level==="ad"&&!adId)invalid();
  const names={account:null,campaign:text(row.campaign_name),adset:text(row.adset_name),ad:text(row.ad_name)},ids={account:config.adAccountId,campaign:campaignId,adset:adsetId,ad:adId};
  const breakdowns:Record<string,string>={};for(const key of query.breakdowns||[]){const value=text(row[key],200);if(!value)invalid();breakdowns[key]=value;}
  const spendCop=marketingNumber(row.spend),conversationsStarted=action(row.actions,MARKETING_CONVERSATION_ACTION),reportedConversationCost=action(row.cost_per_action_type,MARKETING_CONVERSATION_ACTION);
  return {level,objectId:ids[level]!,name:names[level],campaignId,adsetId,adId,since:row.date_start as string,until:row.date_stop as string,currency:"COP",breakdowns,spendCop,
    impressions:marketingNumber(row.impressions,true),reach:marketingNumber(row.reach,true),clicks:marketingNumber(row.clicks,true),frequency:marketingNumber(row.frequency),
    cpcCop:marketingNumber(row.cpc),cpmCop:marketingNumber(row.cpm),cppCop:marketingNumber(row.cpp),ctr:marketingNumber(row.ctr),conversationsStarted,
    newMessagingContacts:action(row.actions,MARKETING_NEW_CONTACT_ACTION),costPerConversationCop:conversationsStarted===0?null:reportedConversationCost??ratio(spendCop,conversationsStarted),attributionSetting:text(row.attribution_setting,200)};
}
function catalogue(raw:unknown,config:MarketingMetaConfig,level:MarketingMetaObject["level"]):MarketingMetaObject {
  const row=object(raw);if(!numericId(row.id)||row.account_id!==config.adAccountId||!text(row.name))invalid();
  const campaignId=level==="campaign"?row.id:numericId(row.campaign_id)?row.campaign_id:null,adsetId=level==="adset"?row.id:numericId(row.adset_id)?row.adset_id:null;
  if(level!=="campaign"&&!campaignId||level==="ad"&&!adsetId)invalid();
  const budget=(value:unknown)=>typeof value==="string"&&/^\d{1,15}$/.test(value)&&marketingNumber(value,true)!==null?value:null;
  const dailyBudgetMinor=budget(row.daily_budget),lifetimeBudgetMinor=budget(row.lifetime_budget);
  // COP has offset 1 in Meta's currency table, unlike USD's offset 100.
  return {id:row.id as string,level,name:row.name as string,status:text(row.status,60),effectiveStatus:text(row.effective_status,60),objective:text(row.objective,80),campaignId,adsetId,
    dailyBudgetMinor,lifetimeBudgetMinor,dailyBudgetCop:dailyBudgetMinor===null?null:Number(dailyBudgetMinor),lifetimeBudgetCop:lifetimeBudgetMinor===null?null:Number(lifetimeBudgetMinor)};
}
async function readResponse(response:Response,signal:AbortSignal):Promise<Dict>{
  const declared=response.headers.get("content-length");if(declared&&(!/^\d+$/.test(declared)||Number(declared)>2*1024*1024)){void response.body?.cancel().catch(()=>undefined);invalid();}
  const reader=response.body?.getReader();if(!reader)invalid();let size=0;const parts:Uint8Array[]=[];
  const cancel=()=>{void reader.cancel().catch(()=>undefined);};signal.addEventListener("abort",cancel,{once:true});
  try{for(;;){if(signal.aborted)throw new MarketingMetaError("META_TIMEOUT","La consulta a Meta tardó demasiado.",503,true);const chunk=await reader.read();if(signal.aborted)throw new MarketingMetaError("META_TIMEOUT","La consulta a Meta tardó demasiado.",503,true);if(chunk.done)break;size+=chunk.value.byteLength;if(size>2*1024*1024){await reader.cancel();invalid();}parts.push(chunk.value);}
    let result:unknown;try{result=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts,size)));}catch{invalid();}
    if(!result||typeof result!=="object"||Array.isArray(result))invalid();return result as Dict;
  }finally{signal.removeEventListener("abort",cancel);reader.releaseLock();}
}
export function createMarketingMetaAdapter(options:Options={}){
  const env=options.env??process.env,transport=options.fetch??fetch,now=options.now??Date.now;
  const timeout=Math.max(10,Math.min(options.timeoutMs??20000,30000)),maxPages=Math.max(1,Math.min(options.maxPages??30,100));
  function config(){const result=readMarketingMetaConfig(env);if(!result)throw new MarketingMetaError("MARKETING_META_NOT_CONFIGURED","Falta configurar la conexión privada de Marketing con Meta.");return result;}
  function stillCurrent(selected:MarketingMetaConfig){const current=readMarketingMetaConfig(env);if(!current||Object.keys(selected).some(key=>selected[key as keyof MarketingMetaConfig]!==current[key as keyof MarketingMetaConfig]))throw new MarketingMetaError("META_SCOPE_CHANGED","La conexión cambió durante la consulta. Sincroniza nuevamente.",409);}
  async function request(selected:MarketingMetaConfig,path:string,query:Record<string,string>,expires:number,accessToken?:string,bodyParameters?:URLSearchParams):Promise<Dict>{
    const writing=Boolean(bodyParameters);
    function assertCurrent() {
      stillCurrent(selected);
      if(accessToken&&campaignAccessToken(env)!==accessToken)throw new MarketingMetaError("META_SCOPE_CHANGED","La conexión cambió durante la operación.",409);
    }
    assertCurrent();const remaining=Math.min(timeout,expires-Date.now());if(remaining<=0)throw new MarketingMetaError("META_TIMEOUT","La consulta a Meta tardó demasiado.",503,true);
    const url=new URL(`${GRAPH}/${selected.graphVersion}/${path}`);for(const [key,value]of Object.entries(query))url.searchParams.set(key,value);
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new MarketingMetaError("META_TIMEOUT","La consulta a Meta tardó demasiado.",503,true));},remaining);});
    const work=(async()=>{const response=await transport(url,{method:writing?"POST":"GET",headers:{Authorization:`Bearer ${accessToken??selected.accessToken}`},body:bodyParameters,signal:controller.signal,redirect:"error",cache:"no-store",credentials:"omit"});
      const body=await readResponse(response,controller.signal);assertCurrent();
      if(!response.ok||body.error){const error=object(body.error),code=marketingNumber(error.code,true),retryAfter=response.headers.get("retry-after"),seconds=retryAfter&&/^\d+$/.test(retryAfter)?Number(retryAfter):null;
        const limited=response.status===429||[4,17,32,613,80004].includes(code??-1),auth=[190,10,200,294].includes(code??-1)||[401,403].includes(response.status);
        const retryable=limited||response.status>=500||error.is_transient===true||writing&&response.status===408;
        if(accessToken&&auth&&!retryable)throw new MarketingMetaError("META_CAMPAIGN_PERMISSION_REQUIRED","Meta no autorizó la gestión de esta campaña. Revisa el permiso ads_management y el acceso a la cuenta publicitaria de CONECTAMOS.",502);
        if(writing)throw new MarketingMetaError("META_CAMPAIGN_WRITE_FAILED","Meta rechazó el cambio de estado de la campaña. Revisa el estado de la cuenta y de la campaña.",502,retryable);
        throw new MarketingMetaError(limited?"META_RATE_LIMIT":auth?"META_PERMISSION_REQUIRED":"META_READ_FAILED",limited?"Meta limitó temporalmente las consultas.":auth?"Revisa la credencial y los permisos de la cuenta publicitaria.":"Meta no pudo completar la consulta.",503,retryable,seconds===null?null:Math.min(seconds*1000,3600000));
      }return body;})();
    try{return await Promise.race([work,deadline]);}catch(error){if(error instanceof MarketingMetaError)throw error;throw new MarketingMetaError("META_UNAVAILABLE","No fue posible consultar Meta. Intenta nuevamente.",503,true);}finally{if(timer)clearTimeout(timer);}
  }
  const get=(selected:MarketingMetaConfig,path:string,query:Record<string,string>,expires:number)=>request(selected,path,query,expires);
  async function pages(selected:MarketingMetaConfig,path:string,query:Record<string,string>,expires:number):Promise<unknown[]>{
    const result:unknown[]=[],seen=new Set<string>();let after="";
    for(let page=0;page<maxPages;page++){
      const body=await get(selected,path,{...query,limit:"100",...(after?{after}:{})},expires);if(!Array.isArray(body.data))invalid();result.push(...body.data);if(result.length>10000)throw new MarketingMetaError("META_PAGE_LIMIT","El rango contiene demasiados datos. Consulta un periodo menor.",503);
      const paging=object(body.paging);if(paging.next===undefined||paging.next===null)return result;
      if(typeof paging.next!=="string"||paging.next.length>16384)invalid();let next:URL;try{next=new URL(paging.next);}catch{invalid();}
      if(next.origin!==GRAPH||next.username||next.password||next.hash||next.pathname!==`/${selected.graphVersion}/${path}`||next.searchParams.getAll("after").length!==1)invalid();
      const cursor=next.searchParams.get("after")!,claimed=object(paging.cursors).after;
      if(!cursor||cursor.length>4096||/[\u0000-\u0020\u007f]/.test(cursor)||claimed!==undefined&&claimed!==cursor||seen.has(cursor))invalid();
      for(const key of next.searchParams.keys())if(![...Object.keys(query),"limit","after","access_token","appsecret_proof"].includes(key))invalid();
      seen.add(cursor);after=cursor;
      // Ignore every provider-supplied URL parameter except the verified cursor.
      // Reconstruct the same endpoint and query with the private configured token.
    }
    throw new MarketingMetaError("META_PAGE_LIMIT","La consulta requiere más páginas. Usa un periodo menor.",503);
  }
  async function verify(selected:MarketingMetaConfig,expires:number,accessToken?:string):Promise<MarketingMetaAccount>{
    // This exact server-side binding is recorded only after ownership is
    // independently verified in Business Suite. It does not grant Meta access
    // or relax account, currency, timezone or response-scope validation.
    const verified=selected.verifiedAccountScope===`${selected.businessId}:${selected.adAccountId}`;
    const row=await request(selected,`act_${selected.adAccountId}`,{fields:`id,account_id,name,currency,timezone_name,account_status${verified?"":",business{id}"}`},expires,accessToken);
    const businessMatches=verified&&row.business==null||object(row.business).id===selected.businessId;
    if(row.id!==`act_${selected.adAccountId}`||row.account_id!==selected.adAccountId||!businessMatches)throw new MarketingMetaError("META_ACCOUNT_SCOPE_MISMATCH","La cuenta publicitaria no pertenece al portafolio autorizado de CONECTAMOS.",403);
    const name=text(row.name),timezoneName=text(row.timezone_name,100);if(row.currency!=="COP")throw new MarketingMetaError("META_CURRENCY_MISMATCH","La cuenta autorizada debe usar COP para aplicar estos presupuestos y reglas.",409);
    if(!name||!timezoneName)invalid();try{new Intl.DateTimeFormat("en",{timeZone:timezoneName}).format();}catch{invalid();}
    return {id:row.id as string,accountId:selected.adAccountId,businessId:selected.businessId,name,currency:"COP",timezoneName,accountStatus:marketingNumber(row.account_status,true)};
  }
  function campaignConfig(target:MarketingCampaignTarget) {
    if(!numericId(target.campaignId)||!numericId(target.accountId))throw new MarketingMetaError("INVALID_CAMPAIGN","Identificador de campaña o cuenta inválido.",400);
    const selected=config();
    if(target.accountId!==selected.adAccountId)throw new MarketingMetaError("META_CAMPAIGN_SCOPE_MISMATCH","La campaña no pertenece a la cuenta publicitaria configurada.",409);
    return selected;
  }
  async function readCampaign(selected:MarketingMetaConfig,id:string,expires:number) {
    const row=await get(selected,id,{fields:"id,account_id,objective,status,effective_status,stop_time"},expires);
    if(row.id!==id||row.account_id!==selected.adAccountId||!text(row.objective,80))throw new MarketingMetaError("META_CAMPAIGN_SCOPE_MISMATCH","No se pudo verificar esta campaña en la cuenta publicitaria de CONECTAMOS.",409);
    const status=text(row.status,60),effectiveStatus=text(row.effective_status,60);
    if(!status||!effectiveStatus)invalid();
    const campaign:MarketingCampaignState={id,status,effectiveStatus,observedAt:new Date(now()).toISOString()};
    return {campaign,stopTime:row.stop_time};
  }
  async function objects(selected:MarketingMetaConfig,level:MarketingMetaObject["level"],expires:number){
    const fields=level==="campaign"?"id,account_id,name,status,effective_status,objective,daily_budget,lifetime_budget":level==="adset"?"id,account_id,campaign_id,name,status,effective_status,daily_budget,lifetime_budget":"id,account_id,campaign_id,adset_id,name,status,effective_status";
    const rows=await pages(selected,`act_${selected.adAccountId}/${level==="campaign"?"campaigns":level==="adset"?"adsets":"ads"}`,{fields},expires),unique=new Map<string,MarketingMetaObject>();
    for(const raw of rows){const row=catalogue(raw,selected,level),previous=unique.get(row.id);if(previous&&JSON.stringify(previous)!==JSON.stringify(row))invalid();unique.set(row.id,row);}return [...unique.values()];
  }
  async function insights(selected:MarketingMetaConfig,input:MarketingInsightQuery,expires:number){
    const {level,breakdowns,...range}=insightQuery(input),combination=breakdowns.join(",");
    const fields=["account_id","account_currency","date_start","date_stop","spend","impressions","reach","clicks","frequency","cpc","cpm","cpp","ctr","actions","cost_per_action_type","attribution_setting",
      ...(level!=="account"?["campaign_id","campaign_name"]:[]),...(["adset","ad"].includes(level)?["adset_id","adset_name"]:[]),...(level==="ad"?["ad_id","ad_name"]:[])].join(",");
    const rows=await pages(selected,`act_${selected.adAccountId}/insights`,{fields,level,time_range:JSON.stringify({since:range.since,until:range.until}),time_increment:String(input.timeIncrement??"all_days"),use_unified_attribution_setting:"true",action_report_time:"conversion",...(combination?{breakdowns:combination}:{})},expires),unique=new Map<string,MarketingMetaInsight>();
    for(const raw of rows){const row=insight(raw,selected,{...input,breakdowns}),key=JSON.stringify([row.level,row.objectId,row.since,row.until,row.breakdowns]),prior=unique.get(key);if(prior&&JSON.stringify(prior)!==JSON.stringify(row))invalid();unique.set(key,row);}return [...unique.values()];
  }
  const deadline=()=>Date.now()+180000;
  return {
    async verifyAccount(){const selected=config();return verify(selected,deadline());},
    async campaignState(target:MarketingCampaignTarget) {
      const selected=campaignConfig(target),expires=Date.now()+8000;
      await verify(selected,expires);
      return (await readCampaign(selected,target.campaignId,expires)).campaign;
    },
    async changeCampaignState(input:MarketingCampaignChange):Promise<MarketingCampaignResult> {
      const selected=campaignConfig(input),accessToken=campaignAccessToken(env),expires=Date.now()+12000;
      if(!accessToken)throw new MarketingMetaError("META_CAMPAIGN_NOT_CONFIGURED","Falta configurar la credencial para gestionar campañas de CONECTAMOS.",409);
      if(!["ACTIVE","PAUSED"].includes(input.status)||!["ACTIVE","PAUSED"].includes(input.expectedStatus)||input.status===input.expectedStatus)
        throw new MarketingMetaError("INVALID_CAMPAIGN_STATUS","El cambio de estado solicitado es inválido.",400);
      const account=await verify(selected,expires,accessToken);
      const {campaign,stopTime}=await readCampaign(selected,input.campaignId,expires);
      if(["DELETED","ARCHIVED"].includes(campaign.effectiveStatus))return {outcome:"conflict",campaign};
      if(campaign.status===input.status)return {outcome:"confirmed",campaign};
      if(campaign.status!==input.expectedStatus)return {outcome:"conflict",campaign};
      if(input.status==="ACTIVE"&&(account.accountStatus!==1||stopTime!=null&&(typeof stopTime!=="string"||!Number.isFinite(Date.parse(stopTime))||Date.parse(stopTime)<=now())))
        throw new MarketingMetaError("META_CAMPAIGN_CANNOT_ACTIVATE","Revisa la vigencia de la campaña y el estado activo de la cuenta publicitaria en Meta.",409);
      const writeExpires=Math.min(expires-3000,Date.now()+5000);
      if(writeExpires<=Date.now())throw new MarketingMetaError("META_TIMEOUT","La comprobación previa en Meta tardó demasiado. Intenta nuevamente.",503,true);
      try {
        const written=await request(selected,input.campaignId,{},writeExpires,accessToken,new URLSearchParams({status:input.status}));
        if(written.success===false)throw new MarketingMetaError("META_CAMPAIGN_WRITE_FAILED","Meta rechazó el cambio de estado de la campaña.",502);
      } catch(error) {
        if(error instanceof MarketingMetaError&&!error.retryable&&["META_CAMPAIGN_PERMISSION_REQUIRED","META_CAMPAIGN_WRITE_FAILED"].includes(error.code))throw error;
        // A lost acknowledgement can still mean Meta applied the write. Only read it back.
      }
      try {
        const actual=(await readCampaign(selected,input.campaignId,expires)).campaign;
        if(actual.status===input.status)return {outcome:"confirmed",campaign:actual};
      } catch {
        // A new read is safe. Repeating an unconfirmed mutation is not.
      }
      return {outcome:"pending"};
    },
    async activeCampaignAdIds(adIds: readonly string[], requireComplete = false): Promise<Set<string>> {
      const ids = [...new Set(adIds.filter(numericId))];
      const active = new Set<string>();
      if (!ids.length) return active;

      const selected = config();
      const expires = Date.now() + 3000;
      const read = async <T>(request: () => Promise<T>): Promise<T> => {
        try {
          return await request();
        } catch (error) {
          if (!(error instanceof MarketingMetaError) || !error.retryable || error.code === "META_RATE_LIMIT" ||
              error.retryAfterMs || Date.now() >= expires) throw error;
          return request();
        }
      };

      await read(() => verify(selected, expires));
      const at = now();
      const fields = "id,account_id,campaign_id,campaign{id,account_id,effective_status,start_time,stop_time}";
      for (let offset = 0; offset < ids.length; offset += 8) {
        if (Date.now() >= expires) {
          if (requireComplete) throw new MarketingMetaError("META_TIMEOUT", "La consulta a Meta tardó demasiado.", 503, true);
          break;
        }
        const batch = ids.slice(offset, offset + 8);
        const results = await Promise.allSettled(batch.map(async id => {
          const ad = await read(() => get(selected, id, { fields }, expires));
          const campaign = object(ad.campaign);
          if (ad.id !== id || ad.account_id !== selected.adAccountId || !numericId(ad.campaign_id) ||
              campaign.id !== ad.campaign_id || campaign.account_id !== selected.adAccountId ||
              campaign.effective_status !== "ACTIVE") return false;

          const start = campaign.start_time;
          const stop = campaign.stop_time;
          return (start == null || typeof start === "string" && Date.parse(start) <= at) &&
            (stop == null || typeof stop === "string" && at < Date.parse(stop));
        }));
        results.forEach((result, index) => {
          if (result.status === "fulfilled" && result.value) active.add(batch[index]);
          if (requireComplete && result.status === "rejected" &&
              (!(result.reason instanceof MarketingMetaError) || result.reason.retryable || result.reason.code !== "META_READ_FAILED")) {
            throw result.reason;
          }
        });
      }
      stillCurrent(selected);
      return active;
    },
    async campaigns(){const selected=config(),expires=deadline();await verify(selected,expires);return objects(selected,"campaign",expires);},
    async adSets(){const selected=config(),expires=deadline();await verify(selected,expires);return objects(selected,"adset",expires);},
    async ads(){const selected=config(),expires=deadline();await verify(selected,expires);return objects(selected,"ad",expires);},
    async insights(input:MarketingInsightQuery){insightQuery(input);const selected=config(),expires=deadline();await verify(selected,expires);return insights(selected,input,expires);},
    async snapshot(input:{since:string;until:string}):Promise<MarketingMetaSnapshot>{
      const range=marketingRange(input),selected=config(),expires=deadline(),account=await verify(selected,expires),catalogueStartedAt=new Date(now()).toISOString();
      const [campaigns,adSets,ads,accountRows,campaignRows,adsetRows,adRows]=await Promise.all([objects(selected,"campaign",expires),objects(selected,"adset",expires),objects(selected,"ad",expires),
        ...(["account","campaign","adset","ad"] as const).map(level=>insights(selected,{...range,level},expires))]);
      stillCurrent(selected);return {account,objects:[...campaigns,...adSets,...ads],insights:[...accountRows,...campaignRows,...adsetRows,...adRows],syncedAt:new Date(now()).toISOString(),catalogueStartedAt,range};
    },
  };
}
