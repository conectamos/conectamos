import type { MarketingDecision, MarketingDraftInput, MarketingRules } from "./marketing-types";
import type { MarketingMetaInsight } from "./marketing-meta";

export class MarketingDomainError extends Error {
  constructor(message:string,public status=400,public code="INVALID_MARKETING_INPUT"){super(message);this.name="MarketingDomainError";}
}
const dayMs=86400000;
const bogotaDay=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Bogota",year:"numeric",month:"2-digit",day:"2-digit"});
function line(value:unknown,max:number,multiline=false,optional=false):string {
  if(typeof value!=="string")throw new MarketingDomainError("Completa los campos del borrador con texto válido.");
  const result=value.normalize("NFC").replace(/\r\n?/g,"\n").trim();
  if(!optional&&!result||result.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(result)||!multiline&&/[\n\t]/.test(result))throw new MarketingDomainError(`Revisa el texto del borrador; admite hasta ${max} caracteres en este campo.`);
  return result;
}
/** Local draft only: no Meta IDs, publication state, credentials, targeting
 * attributes or budget increases can be injected through this schema. */
export function parseMarketingDraft(input:unknown,maxBudgetCop=50000):MarketingDraftInput {
  if(!input||typeof input!=="object"||Array.isArray(input))throw new MarketingDomainError("Borrador publicitario inválido.");
  const row=input as Record<string,unknown>,keys=["name","mainText","headline","description","whatsappMessage","dailyBudgetCop","days","city","department"];
  if(Object.keys(row).length!==keys.length||Object.keys(row).some(key=>!keys.includes(key)))throw new MarketingDomainError("El borrador contiene campos que no están habilitados.");
  if(!Number.isSafeInteger(maxBudgetCop)||maxBudgetCop<1||typeof row.dailyBudgetCop!=="number"||!Number.isSafeInteger(row.dailyBudgetCop)||row.dailyBudgetCop<1||row.dailyBudgetCop>maxBudgetCop)throw new MarketingDomainError("El presupuesto diario debe ser un valor entero en COP dentro del máximo autorizado.",400,"MARKETING_BUDGET_LIMIT");
  if(typeof row.days!=="number"||!Number.isSafeInteger(row.days)||row.days<1||row.days>90)throw new MarketingDomainError("La duración del borrador debe estar entre 1 y 90 días.");
  return {name:line(row.name,200),mainText:line(row.mainText,4000,true),headline:line(row.headline,160),description:line(row.description,500,true,true),
    whatsappMessage:line(row.whatsappMessage,1024,true),dailyBudgetCop:row.dailyBudgetCop,days:row.days,city:line(row.city,100),department:line(row.department,100)};
}
function policy(rules:MarketingRules) {
  if(!rules||!Number.isSafeInteger(rules.windowDays)||rules.windowDays<1||rules.windowDays>90||!Number.isSafeInteger(rules.minConversations)||rules.minConversations<1||rules.minConversations>1000000||
    !Number.isSafeInteger(rules.maxDataAgeMinutes)||rules.maxDataAgeMinutes<1||rules.maxDataAgeMinutes>1440||
    ![rules.minSpendCop,rules.maxCostPerConversationCop].every(value=>typeof value==="number"&&Number.isFinite(value)&&value>0&&value<=1_000_000_000_000))throw new MarketingDomainError("Las reglas de evaluación no son válidas.");
  return rules;
}
function civil(value:string):number|null {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const result=Date.parse(`${value}T00:00:00Z`);return Number.isFinite(result)&&new Date(result).toISOString().slice(0,10)===value?result:null;
}
const amount=(value:number|null)=>typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=1_000_000_000_000?value:null;
/** A deterministic preview never executes Meta changes. Only exact, fresh,
 * non-overlapping ad windows are eligible; campaign/account reach is not summed. */
export function previewMarketingRules(insights:MarketingMetaInsight[],rules:MarketingRules,syncedAt:string,now:Date):MarketingDecision[] {
  const selected=policy(rules),at=now.getTime(),sync=Date.parse(syncedAt),fresh=Number.isFinite(at)&&Number.isFinite(sync)&&sync<=at+300000&&sync>=at-selected.maxDataAgeMinutes*60000;
  const today=Number.isFinite(at)?civil(bogotaDay.format(now))??0:0,groups=new Map<string,MarketingMetaInsight[]>();
  for(const row of insights){if(row.level!=="ad"||!row.adId)continue;const list=groups.get(row.adId)||[];list.push(row);groups.set(row.adId,list);}
  return [...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([adId,raw])=>{
    const name=raw.find(row=>row.name?.trim())?.name||adId;
    const decision=(outcome:MarketingDecision["outcome"],reason:string,spendCop:number|null=null,conversations:number|null=null,costPerConversationCop:number|null=null):MarketingDecision=>({adId,name,outcome,reason,spendCop,conversations,costPerConversationCop});
    if(!fresh)return decision("stale","Los datos no tienen una sincronización reciente verificable. No se propone una pausa.");
    const base=raw.filter(row=>row.currency==="COP"&&Object.keys(row.breakdowns).length===0);
    if(!base.length)return decision("insufficient","Se requiere un informe en COP sin desgloses para evitar duplicar resultados.");
    if(new Set(base.map(row=>row.attributionSetting)).size>1)return decision("review","Las filas usan criterios de atribución distintos y no se combinan para decidir.");
    const unique=new Map<string,MarketingMetaInsight>();
    for(const row of base){const key=`${row.since}:${row.until}`,prior=unique.get(key);if(prior&&JSON.stringify(prior)!==JSON.stringify(row))return decision("review","Hay resultados incompatibles para el mismo periodo. Revisa la sincronización.");unique.set(key,row);}
    const rows=[...unique.values()].sort((a,b)=>a.since.localeCompare(b.since));let first:number|null=null,last:number|null=null,spend=0,conversations=0;
    for(const row of rows){
      const start=civil(row.since),stop=civil(row.until),s=amount(row.spendCop),c=amount(row.conversationsStarted);
      if(start===null||stop===null||stop<start||s===null||c===null)return decision("insufficient","Faltan fechas, gasto o conversaciones iniciadas verificables. Un dato ausente no equivale a cero.");
      if(last!==null&&start<=last)return decision("review","Los periodos se superponen. No se suman ni se propone una pausa.");
      if(last!==null&&start!==last+dayMs)return decision("insufficient","La ventana tiene días sin información; vuelve a sincronizar antes de evaluar.");
      if(first===null)first=start;last=stop;spend+=s;conversations+=c;
    }
    if(first===null||last===null||(last-first)/dayMs+1!==selected.windowDays||last<today-dayMs||last>today||!Number.isSafeInteger(Math.round(spend*100))||conversations>1_000_000_000_000)return decision("insufficient",`La evaluación requiere ${selected.windowDays} días continuos recientes y datos completos.`);
    spend=Math.round((spend+Number.EPSILON)*100)/100;
    const cost=conversations>0?spend/conversations:null;
    if(spend<selected.minSpendCop)return decision("insufficient","El gasto todavía no alcanza la muestra mínima autorizada.",spend,conversations,cost);
    if(conversations===0)return decision("would_pause","El gasto mínimo y la ventana se cumplen, pero Meta informó cero conversaciones iniciadas. La pausa es sólo una propuesta.",spend,conversations,null);
    if(conversations<selected.minConversations)return decision("insufficient","Hay conversaciones, pero todavía no se alcanza la muestra mínima para decidir.",spend,conversations,cost);
    const average=spend/conversations;
    if(average>selected.maxCostPerConversationCop)return decision("would_pause","El costo por conversación supera el máximo durante la ventana evaluada. La pausa es sólo una propuesta.",spend,conversations,cost);
    if(average>1500)return decision("review",average>2000?"El costo requiere optimización, aunque no supera el máximo de pausa configurado.":"El costo requiere revisión; se conserva el anuncio sin proponer una pausa.",spend,conversations,cost);
    return decision("within_limit",average<800?"El costo por conversación está en el rango excelente de referencia.":"El costo por conversación está en el rango aceptable de referencia.",spend,conversations,cost);
  });
}
