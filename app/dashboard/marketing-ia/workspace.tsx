"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import DashboardIcon, { type DashboardIconName } from "@/app/dashboard/_components/dashboard-icon";
import { DashboardSidebar, type NavigationItem } from "@/app/dashboard/_components/operations-dashboard";
import { MARKETING_WHATSAPP, type MarketingDraft, type MarketingDraftInput, type MarketingOverview, type MarketingRange, type MarketingRules } from "@/lib/marketing-types";
import CampaignDraftForm from "./campaign-draft-form";
import AccessPanel from "./access-panel";
import styles from "./marketing.module.css";

type Tab = "dashboard" | "campaigns" | "create" | "rules" | "agent" | "integrations";
type Snapshot = NonNullable<MarketingOverview["snapshot"]>;
type CampaignStatus = "ACTIVE" | "PAUSED";
type CampaignChange = { campaignId:string; accountId:string; name:string; expectedStatus:CampaignStatus; status:CampaignStatus };
type PendingCampaignChange = { change:CampaignChange; checksRemaining:number };
const metaId = /^\d{5,30}$/;
const tabs:{id:Tab;label:string;icon:DashboardIconName}[] = [
  {id:"dashboard",label:"Dashboard",icon:"pie"},{id:"campaigns",label:"Campañas",icon:"catalog"},
  {id:"rules",label:"Automatizaciones",icon:"shield"},{id:"agent",label:"Agente IA",icon:"send"},{id:"integrations",label:"Integraciones",icon:"settings"},
];
const navigation:NavigationItem[] = [{href:"/dashboard",label:"Inicio",icon:"home"},{href:"/dashboard/marketing-ia",label:"Marketing IA",icon:"trend"}];
const number = (value:number|null|undefined) => typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("es-CO",{maximumFractionDigits:2}) : "Sin datos";
const money = (value:number|null|undefined) => typeof value === "number" && Number.isFinite(value) ? `${value.toLocaleString("es-CO",{maximumFractionDigits:2})} COP` : "Sin datos";
const budget = (value:number|null|undefined) => typeof value === "number" && Number.isFinite(value) ? `$${number(value)}` : "Sin datos";
const date = (value:string|null|undefined) => !value || !Number.isFinite(Date.parse(value)) ? "Sin sincronización" : new Intl.DateTimeFormat("es-CO",{timeZone:"America/Bogota",dateStyle:"medium",timeStyle:"short"}).format(new Date(value));
const sameRange = (a:MarketingRange,b:MarketingRange) => a.since === b.since && a.until === b.until;
function currentSnapshot(overview:MarketingOverview) {
  return overview.snapshot && sameRange(overview.snapshot.range,overview.range) ? overview.snapshot : null;
}
function isOverview(value:unknown):value is MarketingOverview {
  if (!value || typeof value !== "object") return false;
  const data=value as MarketingOverview;
  return typeof data.schemaReady === "boolean" && typeof data.actor?.name === "string" && typeof data.range?.since === "string" && typeof data.range.until === "string" && !!data.capabilities && !!data.integration && !!data.rules && Array.isArray(data.drafts) && Array.isArray(data.analyses) && Array.isArray(data.audit);
}
class RequestError extends Error { constructor(message:string,public status:number) {super(message);} }
async function readResponse(response:Response) {
  const result=await response.json().catch(()=>null);
  if (!response.ok) throw new RequestError(typeof result?.error === "string" ? result.error : `La operación no pudo completarse (${response.status}).`,response.status);
  return result;
}
function Empty({title,children}:{title:string;children:ReactNode}) { return <div className={styles.empty}><h3>{title}</h3><p>{children}</p></div>; }
function Metric({label,value,detail}:{label:string;value:string;detail:string}) { return <article className={styles.metric}><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>; }

type DateInputs = { range:MarketingRange; changeRange:(field:keyof MarketingRange,value:string)=>void; readingLocked:boolean };
function dateInputs({range,changeRange,readingLocked}:DateInputs) {
  return <>
    <label className={styles.field}>Desde<input type="date" value={range.since} max={range.until} required disabled={readingLocked} onChange={event=>changeRange("since",event.target.value)}/></label>
    <label className={styles.field}>Hasta<input type="date" value={range.until} min={range.since} required disabled={readingLocked} onChange={event=>changeRange("until",event.target.value)}/></label>
  </>;
}

export default function MarketingWorkspace({initial}:{initial:MarketingOverview}) {
  const [overview,setOverview]=useState<MarketingOverview|null>(initial),[tab,setTab]=useState<Tab>("dashboard");
  const [range,setRange]=useState(initial.range),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [uncertain,setUncertain]=useState(false),[editing,setEditing]=useState<MarketingDraft|null>(null);
  const [syncProblem,setSyncProblem]=useState(false);
  const [pendingCampaigns,setPendingCampaigns]=useState<Record<string,PendingCampaignChange>>({});
  const [checkingCampaign,setCheckingCampaign]=useState<CampaignChange|null>(null);
  const busyRef=useRef(false),alive=useRef(true),generation=useRef(0),reader=useRef<AbortController|null>(null);
  const attempt=useRef<{body:string;action:string;range:MarketingRange}|null>(null);
  const data=useRef(overview); data.current=overview;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;reader.current?.abort();};},[]);
  const handleAccess=useCallback((failure:unknown)=>{
    const status=failure&&typeof failure==="object"&&"status"in failure?failure.status:null;
    if (status===401||status===403) { setOverview(null);attempt.current=null;setUncertain(false);setEditing(null);return true; }
    return false;
  },[]);
  const load=useCallback(async(target:MarketingRange)=>{
    if (busyRef.current || attempt.current) return;
    const id=++generation.current; reader.current?.abort(); const controller=new AbortController(); reader.current=controller;
    setLoading(true);setError("");setNotice("");
    try {
      const result=await readResponse(await fetch(`/api/marketing-ia?${new URLSearchParams(target)}`,{credentials:"same-origin",cache:"no-store",signal:controller.signal}));
      if (!isOverview(result)||!sameRange(result.range,target)) throw new Error("El servidor no confirmó el periodo solicitado.");
      if (alive.current && id===generation.current && !controller.signal.aborted) {setOverview(result);setRange(result.range);setNotice("Consulta actualizada para el periodo solicitado.");}
    } catch(failure) {
      if (alive.current && id===generation.current && !controller.signal.aborted) {handleAccess(failure);setError(failure instanceof Error?failure.message:"No se pudo consultar el panel.");}
    } finally {if(alive.current && id===generation.current) setLoading(false);}
  },[handleAccess]);
  async function mutate(payload:Record<string,unknown>|null,success:string) {
    if (busyRef.current || !data.current) return false;
    if (payload && attempt.current) return false;
    const selectedRange=data.current.range;
    const intent=attempt.current ?? (payload ? {body:JSON.stringify({...payload,range:selectedRange,requestId:crypto.randomUUID()}),action:String(payload.action),range:selectedRange} : null);
    if (!intent) return false;
    attempt.current=intent; busyRef.current=true; generation.current++; reader.current?.abort();setLoading(false);setBusy(true);setError("");setNotice("");
    try {
      const result=await readResponse(await fetch("/api/marketing-ia",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:intent.body}));
      if(result?.ok!==true || !isOverview(result.overview)) throw new Error("El servidor no confirmó el resultado. Reintenta la misma operación para comprobarlo.");
      if(intent.action==="sync"){
        const confirmed=currentSnapshot(result.overview);
        if(!sameRange(result.overview.range,intent.range)||!confirmed||!Number.isFinite(Date.parse(confirmed.syncedAt))
            ||result.overview.integration.status!=="ready"||confirmed.account.accountId!==result.overview.integration.accountId){
          throw new Error("El servidor no confirmó una sincronización para este periodo. Reintenta la misma operación para comprobarla.");
        }
      }
      if(alive.current) {
        setOverview(result.overview);setRange(result.overview.range);setNotice(success);setUncertain(false);
        if(intent.action==="sync")setSyncProblem(false);
        if(intent.action==="draft"){setEditing(null);setTab("campaigns");}
      }
      attempt.current=null;return true;
    } catch(failure) {
      if(alive.current) {
        const revoked=handleAccess(failure);
        const definitive=failure instanceof RequestError && failure.status>=400 && failure.status<500 && ![408,429].includes(failure.status);
        if(definitive || revoked) {attempt.current=null;setUncertain(false);} else setUncertain(true);
        if(intent.action==="sync")setSyncProblem(true);
        setError(failure instanceof Error?failure.message:"No se confirmó el resultado de la operación.");
      }
      return false;
    } finally {busyRef.current=false;if(alive.current)setBusy(false);}
  }
  const readingLocked=busy||loading||uncertain;
  const locked=readingLocked||!overview?.schemaReady;
  const finishCampaignTracking=useCallback((campaignId:string)=>{
    setPendingCampaigns(previous=>{
      if(!previous[campaignId])return previous;
      const remaining={...previous};delete remaining[campaignId];return remaining;
    });
  },[]);
  const changeCampaignState=useCallback(async(change:CampaignChange,verify=false)=>{
    const current=data.current;
    if(busyRef.current||attempt.current||!current?.capabilities.canManageAccess||current.integration.accountId!==change.accountId)return;
    if(!verify&&(!current.integration.stateChangeConfigured||!currentSnapshot(current)?.objects.some(item=>
      item.level==="campaign"&&item.id===change.campaignId&&item.status===change.expectedStatus&&item.effectiveStatus===change.expectedStatus)))return;

    busyRef.current=true;generation.current++;reader.current?.abort();setLoading(false);setBusy(true);
    setCheckingCampaign(change);setError("");setNotice("");
    const finishTracking=()=>finishCampaignTracking(change.campaignId);
    function track() {
      setPendingCampaigns(previous=>({...previous,[change.campaignId]:{
        change,checksRemaining:verify?Math.max(0,(previous[change.campaignId]?.checksRemaining??0)-1):3,
      }}));
    }
    try {
      const query=new URLSearchParams({campaignId:change.campaignId,accountId:change.accountId});
      const response=verify
        ?await fetch(`/api/marketing-ia/campaign-state?${query}`,{credentials:"same-origin",cache:"no-store"})
        :await fetch("/api/marketing-ia/campaign-state",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({campaignId:change.campaignId,accountId:change.accountId,expectedStatus:change.expectedStatus,status:change.status,requestId:crypto.randomUUID()})});
      const result=await response.json().catch(()=>null);
      if(!alive.current)return;
      const campaign=result?.campaign;
      const verified=(response.ok||response.status===409)&&result?.confirmed===true&&result.accountId===change.accountId&&
        campaign?.id===change.campaignId&&typeof campaign.status==="string"&&campaign.status.length>0&&
        (campaign.effectiveStatus===null||typeof campaign.effectiveStatus==="string");
      if(verified) {
        setOverview(previous=>{
          const snapshot=previous&&currentSnapshot(previous);
          if(!previous||!snapshot||snapshot.account.accountId!==change.accountId)return previous;
          return {...previous,snapshot:{...snapshot,objects:snapshot.objects.map(item=>item.level==="campaign"&&item.id===change.campaignId
            ?{...item,status:campaign.status,effectiveStatus:campaign.effectiveStatus}:item)}};
        });
        if(!response.ok){finishTracking();setError(result.error||"La campaña cambió de estado en Meta.");return;}
        if(campaign.status===change.status&&campaign.effectiveStatus===change.expectedStatus){
          track();
        } else if(campaign.status===change.status){
          finishTracking();
          const label=metaStatuses.get(campaign.effectiveStatus||campaign.status)?.label??"Otro estado de Meta";
          setNotice(`Meta confirmó ${change.status==="PAUSED"?"la pausa":"la reactivación"} de «${change.name}». Estado de entrega ${label}.`);
        } else if(verify&&campaign.status===change.expectedStatus) {
          track();
        } else {
          finishTracking();setError("Meta devolvió un estado diferente para la campaña.");
        }
      } else if(!response.ok&&(!verify&&result?.definitive===true||response.status===401||response.status===403)) {
        finishTracking();
        if(response.status===401)handleAccess(new RequestError("Inicia sesión para continuar.",401));
        setError(typeof result?.error==="string"?result.error:"Meta rechazó la operación.");
      } else {
        track();
        if(verify)setError("No se pudo comprobar el estado en Meta. Puedes volver a consultarlo.");
      }
    } catch {
      if(alive.current){track();if(verify)setError("No se pudo comprobar el estado en Meta. Puedes volver a consultarlo.");}
    } finally {
      busyRef.current=false;
      if(alive.current){setBusy(false);setCheckingCampaign(null);}
    }
  },[finishCampaignTracking,handleAccess]);
  useEffect(()=>{
    if(readingLocked)return;
    const next=Object.values(pendingCampaigns).find(item=>item.checksRemaining>0&&item.change.accountId===overview?.integration.accountId);
    if(!next)return;
    const timer=setTimeout(()=>void changeCampaignState(next.change,true),4000*2**(3-next.checksRemaining));
    return ()=>clearTimeout(timer);
  },[changeCampaignState,overview?.integration.accountId,pendingCampaigns,readingLocked]);
  async function saveDraft(input:MarketingDraftInput,mediaId:string|null,draft:MarketingDraft|null) {
    const ok=await mutate({action:"draft",input,mediaId,...(draft?{draftId:draft.id,version:draft.version}:{})},"Borrador guardado en CONECTAMOS. No se publicó ni activó en Meta.");
    if(ok && alive.current){setEditing(null);setTab("campaigns");}return ok;
  }
  function submitRange(event:FormEvent<HTMLFormElement>) {event.preventDefault();if(!readingLocked && range.since<=range.until)void load(range);}
  function changeRange(field:keyof MarketingRange,value:string) { setRange(current=>({...current,[field]:value})); }
  function sync() { return mutate({action:"sync"},"Sincronización de Meta completada para el periodo consultado."); }
  const campaignView=tab==="campaigns";
  return <div className={styles.page} data-view={tab}>
    <DashboardSidebar activeHref="/dashboard/marketing-ia" items={navigation} coverageLabel="Marketing autorizado" panelLabel="MARKETING IA" footerMode="logout" />
    <div className={styles.workspace}><main className={styles.main}>
      <header className={styles.header}>
        <h1>Marketing IA</h1>
        <div className={styles.headerActions}>
          {!campaignView&&<button className={styles.button} disabled={!overview||readingLocked} onClick={()=>overview&&void load(overview.range)}><DashboardIcon name="refresh" />Actualizar</button>}
          {overview?.capabilities.canDraft&&tab!=="create"&&<button className={`${styles.button} ${styles.primary}`} type="button" disabled={locked} onClick={()=>{setEditing(null);setTab("create");setNotice("");}}><DashboardIcon name="plus"/>Crear campaña</button>}
        </div>
      </header>
      {error&&<div className={styles.alert} role="alert"><DashboardIcon name="warning"/><p>{error}</p></div>}
      {uncertain&&<div className={`${styles.info} ${styles.warning}`}><p>La operación sigue pendiente de confirmación. Se conservaron sus datos y su identificador.</p><button className={styles.button} disabled={busy} onClick={()=>void mutate(null,"El servidor confirmó la operación pendiente.")}>Reintentar la misma operación</button></div>}
      {notice&&<p className={styles.notice} role="status">{notice}</p>}
      {!overview?<section className={styles.panel}><Empty title="El panel ya no está disponible para esta sesión">Vuelve al inicio y accede con un usuario o perfil autorizado.</Empty></section>:<>
        {!overview.schemaReady&&<p className={`${styles.info} ${styles.warning}`}>La base de datos de MARKETING IA está pendiente de preparación. Las acciones se habilitarán cuando termine la configuración.</p>}
        <nav className={styles.tabs} aria-label="Secciones de MARKETING IA">{tabs.map(item=><button type="button" key={item.id} aria-pressed={tab===item.id||tab==="create"&&item.id==="campaigns"} onClick={()=>{setTab(item.id);setNotice("");}}><DashboardIcon name={item.icon}/>{item.label}</button>)}</nav>
        {!campaignView&&<>
          <form className={styles.filters} onSubmit={submitRange}>
            {dateInputs({range,changeRange,readingLocked})}
            <button className={styles.button} disabled={readingLocked} type="submit">{loading?"Consultando…":"Consultar periodo"}</button>
          </form>
          <div className={styles.source}><span><strong>Periodo consultado:</strong> {overview.range.since} a {overview.range.until}</span><span><strong>Zona del informe:</strong> {overview.snapshot?.account.timezoneName||"Pendiente de verificar"}</span><span><strong>Última sincronización:</strong> {date(overview.integration.lastSyncedAt)}</span><span><strong>Moneda:</strong> COP</span></div>
          {loading&&<p className={styles.loading} role="status">Consultando el periodo. Los datos visibles corresponden al periodo indicado arriba.</p>}
        </>}
        <div aria-busy={busy||loading}>
          {tab==="dashboard"&&<Dashboard overview={overview}/>}
          {campaignView&&<Campaigns overview={overview} range={range} changeRange={changeRange} submitRange={submitRange} readingLocked={readingLocked} loading={loading} locked={locked} syncing={busy&&attempt.current?.action==="sync"} syncProblem={syncProblem} edit={draft=>{setEditing(draft);setTab("create");}} sync={sync} pendingCampaigns={pendingCampaigns} checkingCampaign={checkingCampaign} changeState={changeCampaignState} finishTracking={finishCampaignTracking}/>}
          {tab==="create"&&(overview.capabilities.canDraft?<CampaignDraftForm key={editing?.id||"new"} draft={editing} disabled={locked} busy={busy} dailyLimitCop={overview.dailyLimitCop} save={saveDraft} uploaded={failure=>{if(handleAccess(failure))setError("La sesión ya no tiene acceso a esta operación.");}}/>:<section className={styles.panel}><Empty title="Creación de borradores restringida">Tu acceso actual permite consultar el módulo. Un administrador puede autorizar la preparación de campañas.</Empty></section>)}
          {tab==="rules"&&<Rules key={JSON.stringify(overview.rules)} overview={overview} locked={locked} save={rules=>mutate({action:"rules",rules},"Reglas de simulación guardadas.")} simulate={()=>void mutate({action:"simulate"},"Simulación registrada. No se ejecutaron cambios en Meta.")}/>}
          {tab==="agent"&&<Agent overview={overview} locked={locked} analyze={question=>mutate({action:"analyze",question},"Análisis guardado con el periodo consultado.")}/>}
          {tab==="integrations"&&<><Integrations overview={overview} locked={locked} sync={()=>void sync()}/>{overview.capabilities.canManageAccess&&<AccessPanel grants={overview.grants} disabled={locked} denied={handleAccess} save={(target,permissions)=>mutate({action:"access",userId:target.userId,profileId:target.profileId,permissions},permissions?"Permisos de MARKETING IA guardados.":"Acceso a MARKETING IA retirado.")}/>}</>}
        </div>
      </>}
    </main></div>
  </div>;
}

function accountInsight(snapshot:Snapshot|null,range:MarketingRange) {
  if(!snapshot || !sameRange(snapshot.range,range)) return null;
  const rows=snapshot.insights.filter(row=>row.level==="account"&&row.since===range.since&&row.until===range.until&&Object.keys(row.breakdowns).length===0);
  return rows.length===1?rows[0]:null;
}
function Dashboard({overview}:{overview:MarketingOverview}) {
  const {snapshot,integration,range}=overview,insight=accountInsight(snapshot,range);
  return <>
    <section className={styles.panel}><div className={styles.sectionHeader}><div><h2>Resultados de Meta</h2><p>Datos reportados por la plataforma para el periodo exacto consultado.</p></div><span className={styles.status} data-tone={integration.status==="ready"?"positive":"warning"}>{integration.status==="ready"?"Datos sincronizados":"Datos pendientes"}</span></div><p>{integration.message}</p>{snapshot&&sameRange(snapshot.range,range)&&<div className={styles.formActions}><a className={styles.button} href={`/api/marketing-ia/report?${new URLSearchParams({...range,format:"xlsx"})}`}><DashboardIcon name="download"/>Descargar Excel</a><a className={styles.button} href={`/api/marketing-ia/report?${new URLSearchParams({...range,format:"pdf"})}`}><DashboardIcon name="download"/>Descargar PDF</a></div>}</section>
    <section className={styles.metrics} aria-label="Indicadores reportados por Meta">
      <Metric label="Inversión publicitaria" value={money(insight?.spendCop)} detail="Gasto reportado por Meta"/>
      <Metric label="Conversaciones iniciadas" value={number(insight?.conversationsStarted)} detail="Atribución reportada por Meta"/>
      <Metric label="Costo por conversación" value={money(insight?.costPerConversationCop)} detail="Sin base suficiente: Sin datos"/>
      <Metric label="Alcance" value={number(insight?.reach)} detail="Personas alcanzadas; no se suman campañas"/>
      <Metric label="Impresiones" value={number(insight?.impressions)} detail="Exposiciones reportadas por Meta"/>
      <Metric label="CTR" value={insight?.ctr==null?"Sin datos":`${number(insight.ctr)} %`} detail="Porcentaje reportado por Meta"/>
      <Metric label="CPC" value={money(insight?.cpcCop)} detail="Costo por clic"/>
      <Metric label="CPM" value={money(insight?.cpmCop)} detail="Costo por mil impresiones"/>
    </section>
    <div className={styles.grid}><section className={styles.panel}><h2>Fuente y cobertura</h2><dl className={styles.details}><div><dt>Fuente</dt><dd>Meta Marketing API</dd></div><div><dt>Cuenta</dt><dd>{snapshot?.account.name||"Sin cuenta sincronizada"}</dd></div><div><dt>Cobertura guardada</dt><dd>{snapshot?`${snapshot.range.since} a ${snapshot.range.until}`:"Sin histórico sincronizado"}</dd></div><div><dt>Sincronizado</dt><dd>{date(snapshot?.syncedAt)}</dd></div></dl>{snapshot&&!sameRange(snapshot.range,range)&&<p className={`${styles.info} ${styles.warning}`}>El histórico guardado corresponde a otro periodo. Sincroniza el periodo consultado para obtener sus indicadores.</p>}</section>
      <section className={styles.panel}><h2>Resultados comerciales del CRM</h2><dl className={styles.details}><div><dt>Conversaciones atribuidas</dt><dd>{number(overview.commercial?.attributedConversations)}</dd></div><div><dt>Fuente</dt><dd>CRM CONECTAMOS · {range.since} a {range.until}</dd></div></dl><Empty title="Validación de ventas pendiente">Las ventas verificadas, los ingresos atribuidos y el ROAS requieren vincular cada resultado comercial con su campaña. Cambiar una etapa del CRM no acredita una venta del módulo de ventas.</Empty></section></div>
  </>;
}

const catalogueLevels = [
  {id:"campaign",label:"Campañas",column:"Campaña"},
  {id:"adset",label:"Conjuntos de anuncios",column:"Conjunto de anuncios"},
  {id:"ad",label:"Anuncios",column:"Anuncio"},
] as const;
const metaStatuses = new Map<string,{label:string;tone?:string}>([
  ["ACTIVE",{label:"Activa",tone:"positive"}],
  ["PAUSED",{label:"En pausa"}],
  ["CAMPAIGN_PAUSED",{label:"Campaña pausada",tone:"warning"}],
  ["ADSET_PAUSED",{label:"Conjunto pausado",tone:"warning"}],
  ["ARCHIVED",{label:"Archivada"}],
  ["DELETED",{label:"Eliminada"}],
  ["IN_PROCESS",{label:"En proceso",tone:"warning"}],
  ["PENDING_REVIEW",{label:"En revisión",tone:"warning"}],
  ["PENDING_BILLING_INFO",{label:"Facturación pendiente",tone:"warning"}],
  ["PREAPPROVED",{label:"Preaprobada"}],
  ["DISAPPROVED",{label:"Rechazada",tone:"danger"}],
  ["WITH_ISSUES",{label:"Con incidencias",tone:"danger"}],
]);
const metaObjectives = new Map([
  ["OUTCOME_AWARENESS","Reconocimiento"],["BRAND_AWARENESS","Reconocimiento de marca"],["REACH","Alcance"],
  ["OUTCOME_TRAFFIC","Tráfico"],["LINK_CLICKS","Tráfico"],
  ["OUTCOME_ENGAGEMENT","Interacción"],["POST_ENGAGEMENT","Interacción"],["PAGE_LIKES","Me gusta de la página"],
  ["MESSAGES","Mensajes"],["VIDEO_VIEWS","Reproducciones de video"],["EVENT_RESPONSES","Respuestas a eventos"],
  ["OUTCOME_LEADS","Clientes potenciales"],["LEAD_GENERATION","Clientes potenciales"],
  ["OUTCOME_APP_PROMOTION","Promoción de aplicaciones"],["APP_INSTALLS","Instalaciones de aplicaciones"],
  ["OUTCOME_SALES","Ventas"],["PRODUCT_CATALOG_SALES","Ventas del catálogo"],["CONVERSIONS","Conversiones"],
  ["STORE_VISITS","Visitas a tienda"],["LOCAL_AWARENESS","Reconocimiento local"],
]);
type CampaignProps = DateInputs & {
  overview:MarketingOverview;
  locked:boolean;
  loading:boolean;
  syncing:boolean;
  syncProblem:boolean;
  submitRange:(event:FormEvent<HTMLFormElement>)=>void;
  edit:(draft:MarketingDraft)=>void;
  sync:()=>void;
  pendingCampaigns:Record<string,PendingCampaignChange>;
  checkingCampaign:CampaignChange|null;
  changeState:(change:CampaignChange,verify?:boolean)=>void;
  finishTracking:(campaignId:string)=>void;
};

function Campaigns({
  overview,range=overview.range,changeRange,submitRange,readingLocked,loading,locked,syncing,syncProblem,edit,sync,
  pendingCampaigns={},checkingCampaign,changeState,finishTracking,
}:CampaignProps) {
  const [level,setLevel]=useState<(typeof catalogueLevels)[number]["id"]>("campaign"),[page,setPage]=useState(1);
  const [confirmation,setConfirmation]=useState<CampaignChange|null>(null),[openActions,setOpenActions]=useState<string|null>(null);
  const confirmationDialog=useRef<HTMLDialogElement|null>(null);
  useEffect(()=>{
    const dialog=confirmationDialog.current;
    if(!confirmation||!dialog)return;
    dialog.showModal();
    return ()=>{if(dialog.open)dialog.close();};
  },[confirmation]);
  const snapshot=currentSnapshot(overview),{integration}=overview;
  const objects=snapshot?.objects.filter(item=>item.level===level)??[],column=catalogueLevels.find(item=>item.id===level)?.column??"Nombre";
  const pageSize=20,pages=Math.max(1,Math.ceil(objects.length/pageSize)),currentPage=Math.min(page,pages);
  const accountId=snapshot?.account.accountId??"";
  const canOpenMeta=level==="campaign"&&overview.capabilities.canManageAccess&&accountId===integration.accountId&&metaId.test(accountId);
  const canSync=overview.capabilities.canSync&&integration.configured&&!locked;
  const currentSyncAt=snapshot?.syncedAt??null;
  const latestSyncAt=integration.lastSyncedAt??currentSyncAt;
  const failedSync=syncProblem||integration.status==="error";
  const synchronized=!syncing&&!failedSync&&integration.status==="ready"&&currentSyncAt&&Number.isFinite(Date.parse(currentSyncAt));
  const shownSyncAt=synchronized?currentSyncAt:latestSyncAt;
  const syncLabel=syncing?"Sincronizando…":failedSync?"Sincronización sin confirmar":synchronized?"Sincronizado":integration.configured?"Periodo sin sincronizar":"Meta sin configurar";
  const pending=Object.values(pendingCampaigns).filter(item=>item.change.accountId===integration.accountId);
  return <>
    <section className={`${styles.panel} ${styles.campaignPanel}`} aria-labelledby="marketing-campaigns-title">
      <div className={styles.sectionHeader}>
        <h2 id="marketing-campaigns-title">Campañas de Meta</h2>
        <div className={styles.catalogActions}>
          <span className={styles.catalogSyncStatus} data-tone={synchronized?"positive":failedSync?"warning":undefined} role="status">
            {synchronized&&<DashboardIcon name="check"/>}{syncLabel}
            {shownSyncAt&&<span> · {synchronized?null:"Última exitosa "}<time dateTime={shownSyncAt}>{date(shownSyncAt)}</time></span>}
          </span>
          {overview.capabilities.canSync&&<button className={styles.button} type="button" disabled={!canSync} onClick={()=>void sync()}><DashboardIcon name="refresh"/>Sincronizar Meta</button>}
        </div>
      </div>
      <form className={`${styles.filters} ${styles.campaignFilters}`} onSubmit={event=>{setPage(1);setOpenActions(null);submitRange(event);}} aria-label="Consultar periodo del catálogo">
        {dateInputs({range,changeRange,readingLocked})}
        <button className={styles.button} disabled={readingLocked} type="submit">{loading?"Consultando…":"Consultar"}</button>
        <label className={styles.field}>Nivel<select value={level} onChange={event=>{
          setLevel(event.target.value as typeof level);setPage(1);setOpenActions(null);
        }}>{catalogueLevels.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <span className={styles.campaignContext}><DashboardIcon name="clock"/>Hora de Colombia · COP</span>
      </form>
      <div className={styles.source}>
        <span><strong>Periodo consultado</strong> <time dateTime={overview.range.since}>{overview.range.since}</time> a <time dateTime={overview.range.until}>{overview.range.until}</time></span>
        {snapshot&&snapshot.account.timezoneName!=="America/Bogota"&&<span>Zona de la cuenta {snapshot.account.timezoneName}</span>}
        {loading&&<span role="status">Consultando el periodo seleccionado…</span>}
      </div>
      {canOpenMeta&&!integration.stateChangeConfigured&&<p className={`${styles.info} ${styles.warning} ${styles.reviewNotice}`}>
        La pausa y la reactivación desde Marketing IA requieren una credencial de Meta con permiso para administrar campañas.
      </p>}
      {checkingCampaign&&<p className={`${styles.loading} ${styles.reviewNotice}`} role="status">Comprobando el estado en Meta de <strong>{checkingCampaign.name}</strong>…</p>}
      {pending.map(({change,checksRemaining})=><div key={change.campaignId} className={`${styles.info} ${styles.warning} ${styles.reviewNotice}`}>
        <p role="status">El cambio de <strong>{change.name}</strong> está pendiente de confirmación en Meta.</p>
        <div className={styles.pendingActions}>
          <button className={styles.button} type="button" disabled={readingLocked} onClick={()=>void changeState(change,true)}>Verificar estado en Meta</button>
          {checksRemaining===0&&<button className={styles.button} type="button" disabled={readingLocked} onClick={()=>finishTracking(change.campaignId)}>Cerrar seguimiento</button>}
        </div>
      </div>)}
      {!objects.length?<Empty title={snapshot?"Sin registros para este nivel":"Sin datos sincronizados para el periodo"}>
        {snapshot?"Meta no devolvió registros de este nivel en el catálogo consultado.":integration.configured?"Sincroniza Meta para consultar el catálogo de este periodo.":"La integración con Meta está pendiente de configuración."}
      </Empty>:<>
        <div className={styles.tableScroll} role="region" aria-label="Catálogo de Meta" tabIndex={0}>
          <table className={`${styles.table} ${styles.campaignTable}`}>
            <thead><tr><th scope="col">{column}</th><th scope="col">Estado en Meta</th><th scope="col">Objetivo</th><th scope="col" className={styles.number}>Presupuesto diario</th><th scope="col" className={styles.number}>Presupuesto total</th><th scope="col">Acciones</th></tr></thead>
            <tbody>{objects.slice((currentPage-1)*pageSize,currentPage*pageSize).map(item=>{
              const statusCode=item.effectiveStatus||item.status||"";
              const status=metaStatuses.get(statusCode);
              const canView=canOpenMeta&&metaId.test(item.id)&&![statusCode,item.status].includes("DELETED");
              const canChange=canView&&integration.stateChangeConfigured&&item.status===item.effectiveStatus&&
                (item.status==="ACTIVE"||item.status==="PAUSED");
              const href=`https://adsmanager.facebook.com/adsmanager/manage/campaigns?${new URLSearchParams({act:accountId,selected_campaign_ids:item.id})}`;
              const menuOpen=openActions===item.id;
              const menuId=`marketing-campaign-actions-${item.id}`;
              return <tr key={item.id}>
                <td className={styles.nameCell}><strong>{item.name}</strong><small>ID {item.id}</small></td>
                <td><span className={styles.status} data-tone={status?.tone} title={!status&&statusCode?statusCode:undefined}>{status?.label||(statusCode?"Otro estado de Meta":"Sin información")}</span></td>
                <td title={item.objective??undefined}>{item.objective?metaObjectives.get(item.objective)||"Otro objetivo de Meta":"Sin datos"}</td>
                <td className={styles.number}>{budget(item.dailyBudgetCop)}</td>
                <td className={styles.number}>{budget(item.lifetimeBudgetCop)}</td>
                <td>{canView?<div className={styles.rowActions} onBlur={event=>{
                  if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))setOpenActions(null);
                }} onKeyDown={event=>{
                  if(event.key!=="Escape"||!menuOpen)return;
                  event.stopPropagation();setOpenActions(null);event.currentTarget.querySelector("button")?.focus();
                }}>
                  <button className={`${styles.button} ${styles.rowActionTrigger}`} type="button" aria-label={`Acciones de ${item.name}`} aria-expanded={menuOpen} aria-controls={menuOpen?menuId:undefined} onClick={()=>setOpenActions(menuOpen?null:item.id)}>
                    <span aria-hidden="true">•••</span>
                  </button>
                  {menuOpen&&<div id={menuId} className={styles.rowActionMenu} role="group" aria-label={`Acciones para ${item.name}`}>
                    {canChange&&<button className={styles.button} type="button" disabled={locked||!!pendingCampaigns[item.id]} onClick={()=>{
                      const expectedStatus=item.status==="ACTIVE"?"ACTIVE":"PAUSED";
                      setConfirmation({campaignId:item.id,accountId,name:item.name,expectedStatus,status:expectedStatus==="ACTIVE"?"PAUSED":"ACTIVE"});
                      setOpenActions(null);
                    }}>{item.status==="ACTIVE"?"Pausar campaña":"Reactivar campaña"}</button>}
                    <a className={styles.button} href={href} target="_blank" rel="noopener noreferrer" onClick={()=>setOpenActions(null)}>Abrir en Meta</a>
                  </div>}
                </div>:<><span aria-hidden="true">—</span><span className={styles.srOnly}>Sin acciones disponibles</span></>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className={styles.pagination}>
          <button className={styles.button} disabled={currentPage===1} onClick={()=>{setPage(currentPage-1);setOpenActions(null);}}>Anterior</button>
          <span>Página {currentPage} de {pages} · {objects.length} registros</span>
          <button className={styles.button} disabled={currentPage===pages} onClick={()=>{setPage(currentPage+1);setOpenActions(null);}}>Siguiente</button>
        </div>
      </>}
      {confirmation&&<dialog ref={confirmationDialog} className={styles.campaignDialog} aria-labelledby="marketing-state-title" aria-describedby="marketing-state-description"
        onCancel={event=>{event.preventDefault();setConfirmation(null);}}>
        <h2 id="marketing-state-title">{confirmation.status==="PAUSED"?"Pausar campaña":"Reactivar campaña"}</h2>
        <p id="marketing-state-description"><strong>{confirmation.name}</strong>. {confirmation.status==="PAUSED"
          ?"Meta dejará de publicar los anuncios de esta campaña."
          :"Meta podrá volver a publicar los anuncios con el presupuesto y la programación que ya tiene la campaña."}</p>
        <div className={styles.formActions}>
          <button className={styles.button} type="button" onClick={()=>setConfirmation(null)}>Cancelar</button>
          <button className={`${styles.button} ${styles.primary}`} type="button" disabled={locked} onClick={()=>{
            setConfirmation(null);void changeState(confirmation);
          }}>{confirmation.status==="PAUSED"?"Pausar campaña":"Reactivar campaña"}</button>
        </div>
      </dialog>}
    </section>
    <details className={`${styles.panel} ${styles.draftsPanel}`}>
      <summary className={styles.draftsSummary}><DashboardIcon name="document"/><strong>Borradores de CONECTAMOS</strong><DashboardIcon name="chevron"/></summary>
      <div className={styles.draftsBody}>
        {!overview.drafts.length?<Empty title="Todavía no hay borradores">Prepara una propuesta en Crear campaña y guárdala para revisión.</Empty>
          :<div className={styles.tableScroll} role="region" aria-label="Borradores" tabIndex={0}><table className={styles.table}>
            <thead><tr><th scope="col">Propuesta</th><th scope="col">Estado</th><th scope="col" className={styles.number}>Presupuesto diario</th><th scope="col">Duración</th><th scope="col">Actualización</th>{overview.capabilities.canDraft&&<th scope="col">Acción</th>}</tr></thead>
            <tbody>{overview.drafts.map(draft=><tr key={draft.id}>
              <td className={styles.nameCell}><strong>{draft.name}</strong><small>{draft.city}, {draft.department}</small></td>
              <td><span className={styles.status}>Borrador local</span></td><td className={styles.number}>{budget(draft.dailyBudgetCop)}</td>
              <td>{draft.days} días</td><td>{date(draft.updatedAt)}</td>
              {overview.capabilities.canDraft&&<td><button className={styles.button} type="button" disabled={locked} onClick={()=>edit(draft)}>Editar borrador</button></td>}
            </tr>)}</tbody>
          </table></div>}
      </div>
    </details>
  </>;
}

const outcomes={within_limit:"Dentro del límite",insufficient:"Evidencia insuficiente",stale:"Datos desactualizados",review:"Revisión necesaria",would_pause:"Propondría pausar"};
function Rules({overview,locked,save,simulate}:{overview:MarketingOverview;locked:boolean;save:(rules:MarketingRules)=>Promise<boolean>;simulate:()=>void}) {
  const [rules,setRules]=useState(overview.rules);
  const fields:{key:keyof MarketingRules;label:string;min:number;max:number}[]=[{key:"windowDays",label:"Ventana de evaluación · días",min:1,max:30},{key:"minSpendCop",label:"Gasto mínimo · COP",min:1,max:50_000_000},{key:"minConversations",label:"Conversaciones mínimas",min:1,max:100_000},{key:"maxCostPerConversationCop",label:"Costo máximo por conversación · COP",min:1,max:10_000_000},{key:"maxDataAgeMinutes",label:"Antigüedad máxima de datos · minutos",min:15,max:1440}];
  return <><section className={styles.panel}><div className={styles.sectionHeader}><div><h2>Reglas de optimización</h2><p>Evaluación determinista sobre los datos guardados. La simulación no pausa anuncios ni modifica presupuestos.</p></div><span className={styles.status}>Modo simulación</span></div><form onSubmit={event=>{event.preventDefault();if(!locked&&overview.capabilities.canManageRules)void save(rules);}}><div className={styles.formGrid}>{fields.map(field=><label className={styles.field} key={field.key}>{field.label}<input type="number" inputMode="numeric" min={field.min} max={field.max} step={1} value={rules[field.key]} required disabled={locked||!overview.capabilities.canManageRules} onChange={event=>setRules(value=>({...value,[field.key]:Number(event.target.value)}))}/></label>)}</div>{overview.capabilities.canManageRules&&<div className={styles.formActions}><button className={styles.button} type="submit" disabled={locked}>Guardar reglas</button><button className={`${styles.button} ${styles.graphite}`} type="button" disabled={locked||!overview.snapshot} onClick={simulate}>Simular con reglas guardadas</button></div>}</form><p className={styles.info}>Para evaluar otra configuración, guarda primero las reglas. No hay ejecución automática ni publicación habilitada en esta versión.</p></section>
    <section className={styles.panel}><h2>Última simulación registrada</h2>{!overview.simulation?<Empty title="Sin simulaciones registradas">Sincroniza datos suficientes y ejecuta una evaluación para conocer qué decisiones propondrían las reglas.</Empty>:<><p>Evaluada: {date(overview.simulation.auditedAt)}.</p>{!overview.simulation.decisions.length?<Empty title="Sin anuncios evaluables">La simulación no encontró anuncios con información aplicable.</Empty>:<div className={styles.tableScroll}><table className={styles.table}><thead><tr><th>Anuncio</th><th>Decisión simulada</th><th>Evidencia</th><th className={styles.number}>Gasto</th><th className={styles.number}>Conversaciones</th><th className={styles.number}>Costo por conversación</th></tr></thead><tbody>{overview.simulation.decisions.map(item=><tr key={item.adId}><td className={styles.nameCell}><strong>{item.name}</strong><small>{item.adId}</small></td><td><span className={styles.status} data-tone={item.outcome==="would_pause"?"warning":undefined}>{outcomes[item.outcome]}</span></td><td>{item.reason}</td><td className={styles.number}>{money(item.spendCop)}</td><td className={styles.number}>{number(item.conversations)}</td><td className={styles.number}>{money(item.costPerConversationCop)}</td></tr>)}</tbody></table></div>}</>}</section></>;
}

function Agent({overview,locked,analyze}:{overview:MarketingOverview;locked:boolean;analyze:(question:string)=>Promise<boolean>}) {
  const [question,setQuestion]=useState("");
  const applicable=!!overview.snapshot&&sameRange(overview.snapshot.range,overview.range);
  const available=overview.capabilities.canAnalyze&&overview.integration.aiConfigured&&applicable;
  async function submit(event:FormEvent<HTMLFormElement>) {event.preventDefault();if(available&&!locked&&question.trim()&&await analyze(question.trim()))setQuestion("");}
  return <section className={styles.panel}><div className={styles.sectionHeader}><div><h2>Agente de análisis</h2><p>Consulta evidencia del periodo y recibe recomendaciones. El análisis no ejecuta cambios publicitarios.</p></div><span className={styles.status}>{overview.integration.aiConfigured?"Servicio configurado":"Configuración pendiente"}</span></div>
    {!overview.integration.aiConfigured&&<p className={`${styles.info} ${styles.warning}`}>El servicio de inteligencia artificial aún no está configurado. El historial real aparecerá aquí cuando existan análisis guardados.</p>}
    {!overview.capabilities.canAnalyze&&<p className={styles.info}>Tu acceso actual no permite solicitar análisis de IA.</p>}
    {overview.integration.aiConfigured&&overview.capabilities.canAnalyze&&!applicable&&<p className={styles.info}>Sincroniza los datos del periodo consultado antes de solicitar un análisis.</p>}
    <div className={styles.chat} aria-label="Historial de análisis">{overview.analyses.map(item=><article key={item.id}><strong>Consulta · {item.range.since} a {item.range.until}</strong><p>{item.question}</p><hr/><p>{item.answer}</p><time dateTime={item.createdAt}>{date(item.createdAt)}</time></article>)}</div>
    {!overview.analyses.length&&<Empty title="Sin análisis guardados">Las respuestas se mostrarán después de una consulta real al servicio configurado.</Empty>}
    <form onSubmit={submit}><label className={styles.field}>Pregunta para el agente<textarea value={question} rows={4} maxLength={600} required disabled={!available||locked} onChange={event=>setQuestion(event.target.value)}/><small>Consulta campañas, inversión, conversaciones o rendimiento. No incluyas documentos de identidad, resultados crediticios ni datos personales sensibles.</small></label><div className={styles.formActions}><button className={`${styles.button} ${styles.primary}`} disabled={!available||locked||!question.trim()} type="submit">Solicitar análisis</button><p>El servidor aplicará los permisos y límites de consumo configurados.</p></div></form>
  </section>;
}

function Integrations({overview,locked,sync}:{overview:MarketingOverview;locked:boolean;sync:()=>void}) {
  const {integration,snapshot}=overview;
  return <><section className={styles.panel}><div className={styles.sectionHeader}><div><h2>Integraciones y configuración</h2><p>Estado comprobable de los servicios de esta instancia de CONECTAMOS.</p></div><span className={styles.status} data-tone={integration.status==="ready"?"positive":"warning"}>{integration.status==="ready"?"Sincronizada":integration.status==="error"?"Requiere revisión":"Pendiente"}</span></div><p>{integration.message}</p><dl className={styles.details}><div><dt>Meta Ads</dt><dd>{integration.configured?"Configuración presente":"Sin configurar"}</dd></div><div><dt>Cuenta publicitaria</dt><dd>{integration.accountId||"Sin cuenta configurada"}</dd></div><div><dt>Nombre verificado</dt><dd>{snapshot?.account.name||"Pendiente de sincronización"}</dd></div><div><dt>Zona horaria</dt><dd>{snapshot?.account.timezoneName||"Sin información"}</dd></div><div><dt>WhatsApp de la propuesta</dt><dd>{MARKETING_WHATSAPP}</dd></div><div><dt>Servicio de IA</dt><dd>{integration.aiConfigured?"Configuración presente":"Sin configurar"}</dd></div>{overview.capabilities.canManageAccess&&<div><dt>Pausa y reactivación</dt><dd>{integration.stateChangeConfigured?"Credencial configurada":"Credencial pendiente"}</dd></div>}</dl>{overview.capabilities.canSync&&<div className={styles.formActions}><button className={styles.button} disabled={locked||!integration.configured} onClick={sync}>Sincronizar cuenta y periodo</button></div>}<p className={styles.info}>Las credenciales se administran en el servidor. Los borradores y las simulaciones no activan campañas ni generan inversión publicitaria.</p></section>
    <section className={styles.panel}><h2>Actividad registrada</h2>{!overview.audit.length?<Empty title="Sin actividad registrada">Las operaciones se mostrarán cuando hayan sido confirmadas y guardadas por el servidor.</Empty>:<div className={styles.tableScroll}><table className={styles.table}><thead><tr><th>Fecha</th><th>Usuario</th><th>Operación</th></tr></thead><tbody>{overview.audit.map(item=><tr key={item.id}><td>{date(item.createdAt)}</td><td>{item.actor}</td><td>{item.action}</td></tr>)}</tbody></table></div>}</section></>;
}
