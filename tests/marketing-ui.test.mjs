// Isolated rendering and HTTP fixtures. Never imported by production code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
const require=createRequire(import.meta.url),React=require("react"),jsx=require("react/jsx-runtime"),{renderToStaticMarkup}=require("react-dom/server");
const root=new URL("../",import.meta.url),ui="app/dashboard/marketing-ia/";
function compile(path,imports,globals={},append="") {
  const source=readFileSync(new URL(path,root),"utf8")+append;
  const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  const testModule={exports:{}};
  new Function("require","module","exports",...Object.keys(globals),output)(name=>{
    if(name.endsWith(".module.css"))return{__esModule:true,default:new Proxy({},{get:(_target,key)=>String(key)})};
    if(!(name in imports))throw new Error(`Unexpected isolated UI dependency ${name}`);
    return imports[name];
  },testModule,testModule.exports,...Object.values(globals));
  return testModule.exports;
}
const constants=compile("lib/marketing-types.ts",{}),noop={__esModule:true,default:()=>null};
const range={since:"2026-11-01",until:"2026-11-28"};
function fixture() {
  return{actor:{name:"Operador de prueba aislada"},capabilities:{canDraft:true,canSync:true,canManageRules:true,canAnalyze:true,canManageAccess:true},schemaReady:true,range:{...range},dailyLimitCop:50000,integration:{status:"not_configured",configured:false,stateChangeConfigured:false,accountId:null,message:"Configuración pendiente · prueba aislada",lastSyncedAt:null,aiConfigured:false},snapshot:null,drafts:[],rules:{...constants.MARKETING_DEFAULT_RULES},simulation:null,analyses:[],audit:[],grants:[],commercial:{attributedConversations:null}};
}
function insight(patch={}) {return{level:"account",objectId:"account-fixture",name:null,campaignId:null,adsetId:null,adId:null,...range,currency:"COP",breakdowns:{},spendCop:null,impressions:200,reach:120,clicks:null,frequency:null,cpcCop:null,cpmCop:null,cppCop:null,ctr:null,conversationsStarted:10,newMessagingContacts:null,costPerConversationCop:null,attributionSetting:null,...patch};}
function snapshot() {return{account:{id:"account-fixture",accountId:"account-fixture",businessId:"business-fixture",name:"Cuenta de prueba aislada",currency:"COP",timezoneName:"America/Bogota",accountStatus:1},objects:[],insights:[insight(),insight({level:"campaign",objectId:"campaign-fixture",reach:999999})],syncedAt:"2026-11-28T15:00:00Z",range:{...range}};}
const accountId = "1908500000012345", activeCampaignId = "120250000001234567";
function catalogCampaign(patch = {}) {
  return { id: activeCampaignId, name: "Campaña activa de prueba", level: "campaign", status: "ACTIVE", effectiveStatus: "ACTIVE",
    objective: "OUTCOME_ENGAGEMENT", dailyBudgetCop: 0, lifetimeBudgetCop: null, ...patch };
}
function catalogOverview(objects = [catalogCampaign()], queriedRange = range, { syncedAt = "2026-11-28T15:00:00Z" } = {}) {
  const overview = fixture();
  overview.range = { ...queriedRange };
  overview.integration = { ...overview.integration, configured: true, stateChangeConfigured: true, status: "ready", accountId, lastSyncedAt: syncedAt };
  const saved = snapshot();
  overview.snapshot = { ...saved, objects, range: { ...queriedRange }, syncedAt,
    account: { ...saved.account, id: `act_${accountId}`, accountId } };
  return overview;
}
const later = () => {
  let resolve;
  const value = new Promise(done => { resolve = done; });
  return { value, resolve };
};
function pollClock() {
  const timers = new Map();
  return {
    timers,
    globals: {
      setTimeout(callback,delay){const id=Symbol("Meta poll");timers.set(id,{callback,delay});return id;},
      clearTimeout(id){timers.delete(id);},
    },
    async next(p,delay){
      p.tree();
      const cleanup=p.effects.at(-1)();
      assert.equal(timers.size,1);
      const [timer]=timers.values();
      assert.equal(timer.delay,delay);
      await timer.callback();
      await p.flush();
      cleanup();
    },
  };
}
const content=node=>Array.isArray(node)?node.map(content).join(""):node&&typeof node==="object"?content(node.props?.children):typeof node==="string"||typeof node==="number"?String(node):"";
const visit=(node,predicate)=>Array.isArray(node)?node.flatMap(child=>visit(child,predicate)):!node||typeof node!=="object"?[]:[...(predicate(node)?[node]:[]),...visit(node.props?.children,predicate)];
function control(p, selector, label) {
  const node = p.nodes(selector)[0];
  assert.ok(node, label);
  return node.props;
}
const button = (p, label) => control(p, node => node.type === "button" && label.test(node.props["aria-label"] || content(node.props.children).trim()), String(label));
const catalogProps = p => control(p, node => node.type?.name === "Campaigns", "Expected the campaigns view");
const levelSelector = p => control(p, node => node.type === "select" && visit(node.props.children, option => option.type === "option" && option.props.value === "adset").length > 0, "Expected the hierarchy selector");
const campaignChange = (expectedStatus = "ACTIVE", status = "PAUSED") => ({ accountId, campaignId: activeCampaignId, expectedStatus, status, name: "Campaña activa de prueba" });
const confirmedCampaign = (status, patch = {}) => ({ confirmed: true, accountId, campaign: catalogCampaign({ status, effectiveStatus: status }), ...patch });
function probe(file,props,{seeds={},respond=()=>null,exportName="default",globals={}}={}) {
  const states=new Map(Object.entries(seeds).map(([key,value])=>[Number(key),value])),refs=[],effects=[],calls=[];
  let si=0,ri=0,ei=0;
  const hooks={...React,useState(initial){const id=si++;if(!states.has(id))states.set(id,typeof initial==="function"?initial():initial);return[states.get(id),next=>states.set(id,typeof next==="function"?next(states.get(id)):next)];},useRef(initial){return refs[ri++]??(refs[ri-1]={current:initial});},useEffect(callback){effects[ei++]=callback;},useCallback(callback){return callback;}};
  const imports={react:hooks,"react/jsx-runtime":jsx,"@/lib/marketing-types":constants,"@/app/dashboard/_components/dashboard-icon":noop,"@/app/dashboard/_components/operations-dashboard":{DashboardSidebar:()=>React.createElement("aside")},"./campaign-draft-form":noop,"./access-panel":noop,"next/image":{__esModule:true,default:props=>{const image={...props};delete image.unoptimized;return React.createElement("img",image);}}};
  const component=compile(ui+file,imports,{...globals,fetch:async(url,init={})=>{const request={url,...init};calls.push(request);const result=await respond(request,calls.length);return result instanceof Response?result:Response.json(result);}},file==="workspace.tsx"?"\nexport { Dashboard, Agent, Campaigns };":"")[exportName];
  const tree=()=>{si=0;ri=0;ei=0;effects.length=0;return component(props);};
  const p={states,refs,effects,calls,tree,nodes:predicate=>visit(tree(),predicate),html:()=>renderToStaticMarkup(tree()),async flush(){for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));},async click(label){const button=p.nodes(node=>node.type==="button"&&content(node.props.children)===label)[0];assert.ok(button&&!button.props.disabled,`Available button: ${label}`);await button.props.onClick();await p.flush();}};
  return p;
}

test("dashboard keeps Meta totals, missing values and CRM attribution distinct",()=>{
  const overview=fixture();overview.snapshot=snapshot();overview.integration.status="ready";overview.commercial.attributedConversations=0;
  const html=probe("workspace.tsx",{overview},{exportName:"Dashboard"}).html();
  assert.match(html,/<span>Alcance<\/span><strong>120<\/strong>/);
  assert.doesNotMatch(html,/999[.,]999/);
  assert.match(html,/<span>Inversión publicitaria<\/span><strong>Sin datos<\/strong>/);
  assert.match(html,/<dt>Conversaciones atribuidas<\/dt><dd>0<\/dd>/);
  assert.match(html,/CRM CONECTAMOS/);assert.match(html,/Meta Marketing API/);
  assert.match(html,/format=xlsx/);assert.match(html,/format=pdf/);
  overview.snapshot.range.since="2026-10-01";
  const stale=probe("workspace.tsx",{overview},{exportName:"Dashboard"}).html();
  assert.match(stale,/<span>Alcance<\/span><strong>Sin datos<\/strong>/);assert.doesNotMatch(stale,/format=xlsx/);
});

test("campaign actions require the matching Meta status and a central admin, with confirmation before requesting a change", () => {
  const pausedId = "120250000007777778";
  const overview=catalogOverview([
    catalogCampaign(),
    catalogCampaign({id:"120250000007777777",name:"Campaña archivada",status:"ARCHIVED",effectiveStatus:"ARCHIVED"}),
    catalogCampaign({id:pausedId,name:"Campaña pausada",status:"PAUSED",effectiveStatus:"PAUSED"}),
    catalogCampaign({id:"120250000007777779",name:"Campaña sin entrega por pausa",effectiveStatus:"PAUSED"}),
    catalogCampaign({id:"120250000009999999",name:"Conjunto de prueba",level:"adset"}),
  ]);
  const requested = [];
  const p=probe("workspace.tsx",{overview,locked:false,edit(){},sync(){},changeState:change=>requested.push(change)},{exportName:"Campaigns"});
  const actionButtons=()=>p.nodes(node=>node.type==="button"&&/^(Pausar|Reactivar) campaña$/.test(content(node.props.children)));
  const dialog=()=>control(p,node=>node.type==="dialog","Expected campaign confirmation dialog");
  assert.equal(actionButtons().length,0);
  for (const label of [/^Acciones de Campaña archivada$/, /^Acciones de Campaña sin entrega por pausa$/]) {
    button(p, label).onClick();
    assert.equal(actionButtons().length,0);
  }
  button(p, /^Acciones de Campaña activa de prueba$/).onClick();
  assert.deepEqual(actionButtons().map(content), ["Pausar campaña"]);
  const {href,target,rel}=control(p,node=>node.type==="a"&&content(node)==="Abrir en Meta","Expected the existing Meta link"), url=new URL(href);
  assert.equal(url.origin,"https://adsmanager.facebook.com");
  assert.equal(url.pathname,"/adsmanager/manage/campaigns");
  assert.deepEqual(Object.fromEntries(url.searchParams),{act:accountId,selected_campaign_ids:activeCampaignId});
  assert.equal(target,"_blank");
  assert.equal(rel,"noopener noreferrer");
  button(p, /^Pausar campaña$/).onClick();
  assert.match(content(dialog().children), /Campaña activa de prueba/);
  assert.equal(requested.length,0);
  assert.equal(button(p,/^Acciones de Campaña activa de prueba$/)["aria-expanded"],false);
  button(p, /^Cancelar$/).onClick();
  assert.equal(p.nodes(node=>node.type==="dialog").length,0);
  assert.equal(requested.length,0);
  button(p, /^Acciones de Campaña activa de prueba$/).onClick();
  button(p, /^Pausar campaña$/).onClick();
  button(p, /^Pausar campaña$/).onClick();
  assert.deepEqual(requested,[campaignChange()]);

  button(p, /^Acciones de Campaña pausada$/).onClick();
  assert.deepEqual(actionButtons().map(content), ["Reactivar campaña"]);
  button(p, /^Reactivar campaña$/).onClick();
  assert.match(content(dialog().children), /Campaña pausada.*presupuesto/);
  button(p, /^Reactivar campaña$/).onClick();
  assert.deepEqual(requested[1],{...campaignChange("PAUSED","ACTIVE"),campaignId:pausedId,name:"Campaña pausada"});

  levelSelector(p).onChange({target:{value:"adset"}});
  assert.equal(p.nodes(node=>node.type==="button"&&node.props["aria-label"]==="Acciones de Conjunto de prueba").length,0);
  levelSelector(p).onChange({target:{value:"campaign"}});
  overview.integration.stateChangeConfigured=false;
  button(p, /^Acciones de Campaña activa de prueba$/).onClick();
  assert.equal(actionButtons().length,0);
  assert.match(p.html(),/credencial de Meta con permiso para administrar campañas/);
  overview.integration.stateChangeConfigured=true;
  overview.capabilities.canManageAccess=false;
  assert.equal(actionButtons().length,0);
  assert.equal(p.nodes(node=>node.type==="button"&&node.props["aria-label"]==="Acciones de Campaña activa de prueba").length,0);
  overview.capabilities.canManageAccess=true;
  overview.integration.accountId="1908500000010000";
  assert.equal(p.nodes(node=>node.type==="button"&&node.props["aria-label"]==="Acciones de Campaña activa de prueba").length,0);
  assert.equal(p.calls.length,0);
});

test("pause keeps rows unchanged in flight and a reactivation preserves budgets and other campaigns", async () => {
  const neighbour = catalogCampaign({id:"120250000001234568",name:"Otra campaña",status:"PAUSED",effectiveStatus:"PAUSED"});
  const initial = catalogOverview([catalogCampaign(),neighbour]);
  const pause = later(), activate = later();
  const p = probe("workspace.tsx",{initial},{seeds:{1:"campaigns"},respond:(_request,index)=>index===1?pause.value:activate.value});
  const props = {...catalogProps(p)}, catalogue = probe("workspace.tsx",props,{exportName:"Campaigns"});
  const submit = action => {
    button(catalogue,/^Acciones de Campaña activa de prueba$/).onClick();
    button(catalogue,action).onClick();
    button(catalogue,action).onClick();
  };
  submit(/^Pausar campaña$/);
  await p.flush();
  const {name:_name,...request} = campaignChange();
  const {requestId,...sent} = JSON.parse(p.calls[0].body);
  assert.deepEqual(sent, request);
  assert.match(requestId,/^[a-f\d-]{36}$/i);
  assert.equal(p.calls[0].method,"POST");
  assert.equal(p.calls[0].url,"/api/marketing-ia/campaign-state");
  assert.equal(p.calls[0].credentials,"same-origin");
  Object.assign(props,catalogProps(p));
  assert.match(catalogue.html(),/Comprobando el estado en Meta/);
  assert.equal(props.overview.snapshot.objects[0].status,"ACTIVE");
  pause.resolve(confirmedCampaign("PAUSED"));
  await p.flush();
  Object.assign(props,catalogProps(p));
  assert.match(p.html(), /Meta confirmó la pausa.*En pausa/);
  assert.deepEqual(props.overview.snapshot.objects,[catalogCampaign({status:"PAUSED",effectiveStatus:"PAUSED"}),neighbour]);
  assert.equal(props.overview.integration.lastSyncedAt,initial.integration.lastSyncedAt);
  assert.equal(props.overview.snapshot.syncedAt,initial.snapshot.syncedAt);

  submit(/^Reactivar campaña$/);
  await p.flush();
  const reactivation=JSON.parse(p.calls[1].body);
  assert.equal(reactivation.expectedStatus,"PAUSED");
  assert.equal(reactivation.status,"ACTIVE");
  assert.equal(reactivation.campaignId,activeCampaignId);
  assert.notEqual(reactivation.requestId,requestId);
  activate.resolve(confirmedCampaign("ACTIVE"));
  await p.flush();
  Object.assign(props,catalogProps(p));
  assert.match(p.html(), /Meta confirmó la reactivación.*Activa/);
  assert.deepEqual(props.overview.snapshot.objects,[catalogCampaign(),neighbour]);
  assert.equal(p.states.get(1),"campaigns");
  assert.equal(p.calls.length,2);
});

test("an unconfirmed write schedules bounded GET checks and leaves manual verification available", async () => {
  const initial = catalogOverview(), clock = pollClock();
  const readback = later();
  const p = probe("workspace.tsx",{initial},{seeds:{1:"campaigns"},globals:clock.globals,respond:(_request,index)=>{
    if(index===1)return Response.json({confirmed:false,accountId,campaignId:activeCampaignId},{status:202});
    if(index<=4)return confirmedCampaign("ACTIVE");
    return readback.value;
  }});
  const change = campaignChange();
  await catalogProps(p).changeState(change);
  const props = {...catalogProps(p)}, catalogue = probe("workspace.tsx",props,{exportName:"Campaigns"});
  assert.equal(props.overview.snapshot.objects[0].status,"ACTIVE");
  assert.match(catalogue.html(),/pendiente de confirmación en Meta/);
  assert.doesNotMatch(p.html(),/Meta confirmó/);
  button(catalogue,/^Acciones de Campaña activa de prueba$/).onClick();
  assert.equal(button(catalogue,/^Pausar campaña$/).disabled,true);
  assert.equal(props.readingLocked,false);
  for(const delay of [4000,8000,16000])await clock.next(p,delay);
  Object.assign(props,catalogProps(p));
  assert.equal(props.overview.snapshot.objects[0].status,"ACTIVE");
  assert.match(catalogue.html(),/pendiente de confirmación en Meta/);
  p.tree();
  assert.equal(p.effects.at(-1)(),undefined);
  assert.equal(clock.timers.size,0);
  assert.equal(button(catalogue,/^Cerrar seguimiento$/).disabled,false);
  button(catalogue,/^Verificar estado en Meta$/).onClick();
  await p.flush();
  assert.equal(p.calls.length,5);
  for(const read of p.calls.slice(1)) {
    const url=new URL(read.url,"https://marketing.test");
    assert.equal(url.pathname,"/api/marketing-ia/campaign-state");
    assert.deepEqual(Object.fromEntries(url.searchParams),{campaignId:activeCampaignId,accountId});
    assert.equal(read.method||"GET","GET");
    assert.equal(read.cache,"no-store");
    assert.equal(read.body,undefined);
  }
  readback.resolve(confirmedCampaign("PAUSED"));
  await p.flush();
  Object.assign(props,catalogProps(p));
  assert.match(p.html(), /Meta confirmó la pausa.*En pausa/);
  assert.match(catalogue.html(), /En pausa/);
  assert.doesNotMatch(catalogue.html(),/pendiente de confirmación en Meta/);
});

test("late Meta delivery confirmation updates the campaign automatically without repeating a mutation", async () => {
  const initial=catalogOverview([catalogCampaign({status:"PAUSED",effectiveStatus:"PAUSED"})]), clock=pollClock();
  const p=probe("workspace.tsx",{initial},{seeds:{1:"campaigns"},globals:clock.globals,respond:(_request,index)=>{
    if(index<=2)return confirmedCampaign("ACTIVE",{campaign:catalogCampaign({status:"ACTIVE",effectiveStatus:"PAUSED"})});
    return confirmedCampaign("ACTIVE");
  }});
  await catalogProps(p).changeState(campaignChange("PAUSED","ACTIVE"));
  await clock.next(p,4000);
  assert.equal(catalogProps(p).overview.snapshot.objects[0].effectiveStatus,"PAUSED");
  assert.doesNotMatch(p.html(),/Meta confirmó la reactivación/);
  await clock.next(p,8000);
  const props=catalogProps(p);
  assert.equal(props.overview.snapshot.objects[0].effectiveStatus,"ACTIVE");
  assert.deepEqual(props.pendingCampaigns,{});
  assert.match(p.html(),/Meta confirmó la reactivación.*Activa/);
  assert.deepEqual(p.calls.map(call=>call.method||"GET"),["POST","GET","GET"]);
});

test("responses from another Meta account or campaign cannot change the visible state", async () => {
  for (const reply of [
    confirmedCampaign("PAUSED",{accountId:"1908500000019999"}),
    confirmedCampaign("PAUSED",{campaign:{id:"120250000001234568",status:"PAUSED",effectiveStatus:"PAUSED"}}),
    confirmedCampaign("PAUSED",{confirmed:false}),
  ]) {
    const initial=catalogOverview();
    const p=probe("workspace.tsx",{initial},{seeds:{1:"campaigns"},respond:()=>reply});
    await catalogProps(p).changeState(campaignChange());
    const props=catalogProps(p);
    assert.equal(props.overview.snapshot.objects[0].status,"ACTIVE");
    assert.ok(props.pendingCampaigns[activeCampaignId]);
    assert.doesNotMatch(p.html(),/Meta confirmó/);
  }
});

test("a definitive Meta rejection leaves the badge intact, while a verified conflict uses the latest Meta state", async () => {
  const initial=catalogOverview();
  const p=probe("workspace.tsx",{initial},{seeds:{1:"campaigns"},respond:(_request,index)=>index===1
    ?Response.json({definitive:true,error:"Meta rechazó el acceso a esta campaña."},{status:502})
    :Response.json(confirmedCampaign("ARCHIVED",{definitive:true,error:"La campaña cambió en Meta."}),{status:409})});
  await catalogProps(p).changeState(campaignChange());
  assert.equal(catalogProps(p).overview.snapshot.objects[0].status,"ACTIVE");
  assert.deepEqual(catalogProps(p).pendingCampaigns,{});
  assert.match(p.html(),/Meta rechazó el acceso/);
  await catalogProps(p).changeState(campaignChange());
  assert.equal(catalogProps(p).overview.snapshot.objects[0].status,"ARCHIVED");
  assert.deepEqual(catalogProps(p).pendingCampaigns,{});
  assert.match(p.html(),/La campaña cambió en Meta/);
  assert.doesNotMatch(p.html(),/Meta confirmó/);
});

test("the Meta catalogue is paginated at the chosen level and renders paused state, objectives and real zero budgets distinctly", () => {
  const objects = Array.from({ length: 21 }, (_, index) => catalogCampaign({
    id: String(BigInt(activeCampaignId) + BigInt(index)),
    name: `Registro de prueba ${String(index + 1).padStart(2, "0")}`,
  }));
  objects.push(catalogCampaign({ id: "120250000009999999", name: "Conjunto pausado de prueba", level: "adset", objective: "OUTCOME_SALES", status: "PAUSED", effectiveStatus: "PAUSED" }));
  const overview = catalogOverview(objects);
  const p = probe("workspace.tsx", { overview, locked: false, edit() {}, sync() {} }, { exportName: "Campaigns" });
  const tableRows = () => p.nodes(node => node.type === "tbody").flatMap(node => visit(node.props.children, row => row.type === "tr"));
  assert.equal(tableRows().length, 20);
  assert.match(content(tableRows()[0]), /Registro de prueba 01/);
  const values = visit(tableRows()[0].props.children, cell => cell.type === "td").map(content);
  assert.ok(values.some(value => /Activa/.test(value)));
  assert.ok(values.some(value => /Interacción/.test(value)));
  assert.ok(values.some(value => /^(?:\$\s*0|0\s*COP)(?:\s*COP)?$/.test(value.trim())));
  assert.ok(values.some(value => value.includes("Sin datos")));
  const following = button(p, /^(?:Página siguiente|Siguiente)$/i);
  assert.notEqual(following.disabled, true);
  following.onClick();
  assert.deepEqual(tableRows().map(content).filter(value => value.includes("Registro de prueba")).length, 1);
  assert.match(content(tableRows()[0]), /Registro de prueba 21/);
  const chooseLevel = value => levelSelector(p).onChange({ target: { value } });
  chooseLevel("adset");
  assert.equal(tableRows().length, 1);
  assert.match(content(tableRows()[0]), /Conjunto pausado de prueba.*En pausa.*Ventas/);
  chooseLevel("campaign");
  assert.equal(tableRows().length, 20);
  assert.match(content(tableRows()[0]), /Registro de prueba 01/);
});

test("the create action is outside the navigation and saved drafts stay collapsed with their permitted edit actions", () => {
  const draft = { ...constants.IPHONE_TOLIMA_DRAFT, name: "Borrador local de prueba", id: "draft-fixture", status: "draft", mediaId: null, version: 1, createdAt: "2026-11-28T15:00:00Z", updatedAt: "2026-11-28T15:00:00Z" };
  const overview = catalogOverview();
  overview.drafts = [draft];
  const p = probe("workspace.tsx", { initial: overview }, { seeds: { 1: "campaigns" } });
  const nav = control(p, node => node.type === "nav" && node.props["aria-label"] === "Secciones de MARKETING IA", "Expected the marketing sections");
  assert.deepEqual(visit(nav.children, node => node.type === "button").map(content), ["Dashboard", "Campañas", "Automatizaciones", "Agente IA", "Integraciones"]);
  const create = button(p, /Crear campaña/i);
  assert.notEqual(create.disabled, true);
  create.onClick();
  const editor = control(p, node => typeof node.props?.save === "function", "Expected the real draft editor path");
  assert.equal(editor.draft, null);
  const edited = [];
  const catalogue = probe("workspace.tsx", { overview, locked: false, edit: value => edited.push(value), sync() {} }, { exportName: "Campaigns" });
  const drafts = control(catalogue, node => node.type === "details" && /Borradores de CONECTAMOS/i.test(content(node.props.children)), "Expected collapsed local drafts");
  assert.notEqual(drafts.open, true);
  button(catalogue, /Editar/i).onClick();
  assert.deepEqual(edited, [draft]);
  overview.capabilities.canDraft = false;
  const restricted = probe("workspace.tsx", { initial: overview }, { seeds: { 1: "campaigns" } });
  assert.equal(restricted.nodes(node => node.type === "button" && /Crear campaña/i.test(content(node.props.children))).length, 0);
  assert.equal(catalogue.nodes(node => node.type === "button" && /Editar/i.test(content(node.props.children))).length, 0);
});

test("consulting another range keeps the last confirmed dates and catalogue visible until the GET and preserves the selected level", async () => {
  const oldAdSet = catalogCampaign({ id: "120250000009999999", name: "Conjunto del periodo anterior", level: "adset" });
  const nextAdSet = { ...oldAdSet, name: "Conjunto del periodo confirmado" };
  const nextRange = { since: "2026-11-12", until: "2026-11-20" };
  const initial = catalogOverview([catalogCampaign(), oldAdSet]);
  const verified = catalogOverview([catalogCampaign(), nextAdSet], nextRange);
  const pending = later();
  const p = probe("workspace.tsx", { initial }, { seeds: { 1: "campaigns" }, respond: () => pending.value });
  const props = { ...catalogProps(p) }, campaign = probe("workspace.tsx", props, { exportName: "Campaigns" });
  levelSelector(campaign).onChange({ target: { value: "adset" } });
  const dates = campaign.nodes(node => node.type === "input" && node.props.type === "date");
  assert.equal(dates.length, 2);
  dates[0].props.onChange({ target: { value: nextRange.since } });
  dates[1].props.onChange({ target: { value: nextRange.until } });
  assert.deepEqual(p.states.get(0).range, range);
  Object.assign(props, catalogProps(p));
  const form = control(campaign, node => node.type === "form" && visit(node.props.children, field => field.type === "input" && field.props.type === "date").length === 2, "Expected the range form");
  assert.ok(visit(form.children, field => field.type === "select" && field.props.value === "adset").length);
  form.onSubmit({ preventDefault() {} });
  await p.flush();
  assert.equal(p.calls.length, 1);
  const request = new URL(p.calls[0].url, "https://marketing.test");
  assert.equal(p.calls[0].method || "GET", "GET");
  assert.equal(request.pathname, "/api/marketing-ia");
  assert.deepEqual(Object.fromEntries(request.searchParams), nextRange);
  Object.assign(props, catalogProps(p));
  assert.equal(props.loading, true);
  assert.deepEqual(props.overview.range, range);
  assert.match(campaign.html(), /Conjunto del periodo anterior/);
  assert.doesNotMatch(campaign.html(), /Conjunto del periodo confirmado/);
  pending.resolve(verified);
  await p.flush();
  Object.assign(props, catalogProps(p));
  assert.equal(props.loading, false);
  assert.deepEqual(props.overview.range, nextRange);
  assert.equal(levelSelector(campaign).value, "adset");
  assert.match(campaign.html(), /Conjunto del periodo confirmado/);
  assert.doesNotMatch(campaign.html(), /Conjunto del periodo anterior/);
  assert.match(campaign.html(), /Hora de Colombia · COP/);
  campaign.nodes(node => node.type === "input" && node.props.type === "date")[0].props.onChange({ target: { value: "2026-11-15" } });
  Object.assign(props, catalogProps(p));
  control(campaign, node => node.type === "form", "Expected the range form").onSubmit({ preventDefault() {} });
  await p.flush();
  assert.equal(p.calls.length, 2);
  assert.deepEqual(p.states.get(0).range, nextRange);
  assert.match(p.html(), /role="alert"/);
});

test("a Meta sync shows pending status, preserves the last confirmed snapshot on failure and updates badges only after a confirmed retry", async () => {
  const initial = catalogOverview();
  const recent = catalogOverview([catalogCampaign({ status: "PAUSED", effectiveStatus: "PAUSED" })], range, { syncedAt: "2026-11-29T15:00:00Z" });
  const first = later(), retry = later();
  const p = probe("workspace.tsx", { initial }, { seeds: { 1: "campaigns" }, respond: (_request, index) => index === 1 ? first.value : retry.value });
  catalogProps(p).sync();
  await p.flush();
  assert.equal(p.calls[0].method, "POST");
  assert.equal(p.calls[0].url, "/api/marketing-ia");
  const request = JSON.parse(p.calls[0].body);
  assert.equal(request.action, "sync");
  assert.deepEqual(request.range, range);
  assert.match(request.requestId, /^[a-f\d-]{36}$/i);
  assert.equal(catalogProps(p).syncing, true);
  assert.equal(p.states.get(0).integration.lastSyncedAt, initial.integration.lastSyncedAt);
  first.resolve(Response.json({ error: "La sincronización excedió el tiempo" }, { status: 502 }));
  await p.flush();
  assert.match(p.html(), /pendiente de confirmación/i);
  assert.match(p.html(), /excedió el tiempo/i);
  assert.equal(p.states.get(0).snapshot.objects[0].effectiveStatus, "ACTIVE");
  assert.equal(p.states.get(0).integration.lastSyncedAt, initial.integration.lastSyncedAt);
  await p.click("Reintentar la misma operación");
  assert.equal(p.calls[1].body, p.calls[0].body);
  retry.resolve({ ok: true, overview: recent });
  await p.flush();
  assert.equal(catalogProps(p).syncing, false);
  assert.equal(p.states.get(0).integration.lastSyncedAt, recent.integration.lastSyncedAt);
  assert.match(p.html(), /En pausa/);
  assert.ok(p.html().includes(`dateTime="${recent.integration.lastSyncedAt}"`));
  assert.doesNotMatch(p.html(), /Pausar en Meta/);
  const restricted = catalogOverview();
  restricted.capabilities.canSync = false;
  const catalogue = probe("workspace.tsx", { overview: restricted, locked: false, edit() {}, sync() {} }, { exportName: "Campaigns" });
  assert.equal(catalogue.nodes(node => node.type === "button" && /Sincronizar.*Meta/i.test(content(node.props.children))).length, 0);
});

test("sync acknowledgements must verify the requested range and advertising account", async () => {
  const otherRange = { since: "2026-11-10", until: "2026-11-12" };
  for (const change of [
    overview => { overview.snapshot.range = otherRange; },
    overview => { overview.range = overview.snapshot.range = otherRange; },
    overview => { overview.snapshot.account.accountId = "1908500000010000"; },
  ]) {
    const initial = catalogOverview();
    const unrelated = catalogOverview(undefined, range, { syncedAt: "2026-11-29T15:00:00Z" });
    change(unrelated);
    const p = probe("workspace.tsx", { initial }, { seeds: { 1: "campaigns" }, respond: () => ({ ok: true, overview: unrelated }) });
    await catalogProps(p).sync();
    assert.equal(p.states.get(7), true);
    assert.equal(p.states.get(0), initial);
    assert.match(p.html(), /pendiente de confirmación/i);
    assert.doesNotMatch(p.html(), /Sincronización de Meta completada/);
  }
});

for(const failure of ["network","invalid-ack"])test(`draft ${failure} preserves exact UUID/payload and waits for real acknowledgement`,async()=>{
  const initial=fixture(),confirmed=fixture();confirmed.drafts=[{...constants.IPHONE_TOLIMA_DRAFT,id:"draft-fixture",status:"draft",mediaId:null,version:1,createdAt:"2026-11-28T15:00:00Z",updatedAt:"2026-11-28T15:00:00Z"}];
  const p=probe("workspace.tsx",{initial},{seeds:{1:"create"},respond:(_request,index)=>{if(index===1){if(failure==="network")throw new TypeError("Interrupted fixture connection");return new Response("not JSON",{status:200});}return{ok:true,overview:confirmed};}});
  const editor=p.nodes(node=>typeof node.props?.save==="function")[0];
  assert.equal(await editor.props.save({...constants.IPHONE_TOLIMA_DRAFT},null,null),false);
  assert.equal(p.states.get(0).drafts.length,0);assert.equal(p.states.get(7),true);assert.equal(p.states.get(6),"");
  await p.click("Reintentar la misma operación");
  assert.equal(p.calls.length,2);assert.equal(p.calls[0].body,p.calls[1].body);
  const sent=JSON.parse(p.calls[0].body);assert.equal(sent.action,"draft");assert.deepEqual(sent.input,constants.IPHONE_TOLIMA_DRAFT);assert.deepEqual(sent.range,range);assert.equal(sent.mediaId,null);assert.match(sent.requestId,/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i);
  assert.equal(p.states.get(7),false);assert.equal(p.states.get(0).drafts.length,1);assert.equal(p.states.get(1),"campaigns");
});

test("revoked access clears the protected workspace and capability gates access management",async()=>{
  const initial=fixture();
  const p=probe("workspace.tsx",{initial},{seeds:{1:"integrations"},respond:()=>Response.json({error:"Acceso retirado"},{status:403})});
  assert.equal(p.nodes(node=>Array.isArray(node.props?.grants)).length,1);
  await p.click("Actualizar");
  assert.equal(p.states.get(0),null);assert.doesNotMatch(p.html(),/Operador de prueba aislada|Accesos autorizados/);assert.match(p.html(),/Acceso retirado/);
  initial.capabilities.canManageAccess=false;
  const restricted=probe("workspace.tsx",{initial},{seeds:{1:"integrations"}});
  assert.equal(restricted.nodes(node=>Array.isArray(node.props?.grants)).length,0);
});

test("draft editor submits the prepared proposal and uploads a real private image before saving",async()=>{
  const saves=[],mediaId="11111111-1111-4111-8111-111111111111";
  const p=probe("campaign-draft-form.tsx",{draft:null,disabled:false,busy:false,dailyLimitCop:50000,save:async(...args)=>{saves.push(args);return true;},uploaded(){}},{respond:()=>({ok:true,mediaId})});
  const file=new File(["isolated image bytes"],"propuesta.webp",{type:"image/webp"});
  p.nodes(node=>node.type==="input"&&node.props.type==="file")[0].props.onChange({target:{files:[file],value:"selected"}});await p.flush();
  assert.equal(p.calls.length,1);assert.equal(p.calls[0].url,"/api/marketing-ia/media");assert.equal(p.calls[0].body.get("image").name,file.name);assert.ok(p.calls[0].body.get("requestId"));
  await p.nodes(node=>node.type==="form")[0].props.onSubmit({preventDefault(){}});
  assert.deepEqual(saves,[[constants.IPHONE_TOLIMA_DRAFT,mediaId,null]]);assert.match(p.html(),/no crea ni activa anuncios en Meta/);
});

test("access search selects real account/profile and sends exact granular permissions",async()=>{
  const actions=[],p=probe("access-panel.tsx",{grants:[],disabled:false,denied(){},save:async(...args)=>{actions.push(args);return true;}},{respond:()=>({accounts:[{userId:4,name:"Cuenta · prueba",profiles:[{profileId:null,name:"Sesión directa"},{profileId:22,name:"Perfil · prueba"}]}]})});
  p.nodes(node=>node.type==="input"&&node.props.type==="search")[0].props.onChange({target:{value:"pr"}});p.tree();const cleanup=p.effects[0]();await new Promise(resolve=>setTimeout(resolve,270));await p.flush();cleanup();
  assert.equal(p.calls.length,1);assert.equal(p.calls[0].url,"/api/marketing-ia/access?q=pr");
  p.nodes(node=>node.type==="select")[0].props.onChange({target:{value:"4"}});
  p.nodes(node=>node.type==="select")[1].props.onChange({target:{value:"22"}});
  const checks=p.nodes(node=>node.type==="input"&&node.props.type==="checkbox");checks[1].props.onChange({target:{checked:true}});
  await p.nodes(node=>node.type==="form")[0].props.onSubmit({preventDefault(){}});
  assert.deepEqual(actions,[[{userId:4,profileId:22,name:"Perfil · prueba"},{canDraft:false,canSync:true,canManageRules:false,canAnalyze:false}]]);
});

test("agent cannot submit until permission, service and exact-period data are present",()=>{
  const overview=fixture();overview.integration.aiConfigured=true;
  const disabled=()=>probe("workspace.tsx",{overview,locked:false,analyze(){}},{exportName:"Agent"}).nodes(node=>node.type==="textarea")[0].props.disabled;
  assert.equal(disabled(),true);overview.snapshot=snapshot();assert.equal(disabled(),false);
  overview.capabilities.canAnalyze=false;assert.equal(disabled(),true);
});
