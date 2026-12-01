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
  return{actor:{name:"Operador de prueba aislada"},capabilities:{canDraft:true,canSync:true,canManageRules:true,canAnalyze:true,canManageAccess:true},schemaReady:true,range:{...range},dailyLimitCop:50000,integration:{status:"not_configured",configured:false,accountId:null,message:"Configuración pendiente · prueba aislada",lastSyncedAt:null,aiConfigured:false},snapshot:null,drafts:[],rules:{...constants.MARKETING_DEFAULT_RULES},simulation:null,analyses:[],audit:[],grants:[],commercial:{attributedConversations:null}};
}
function insight(patch={}) {return{level:"account",objectId:"account-fixture",name:null,campaignId:null,adsetId:null,adId:null,...range,currency:"COP",breakdowns:{},spendCop:null,impressions:200,reach:120,clicks:null,frequency:null,cpcCop:null,cpmCop:null,cppCop:null,ctr:null,conversationsStarted:10,newMessagingContacts:null,costPerConversationCop:null,attributionSetting:null,...patch};}
function snapshot() {return{account:{id:"account-fixture",accountId:"account-fixture",businessId:"business-fixture",name:"Cuenta de prueba aislada",currency:"COP",timezoneName:"America/Bogota",accountStatus:1},objects:[],insights:[insight(),insight({level:"campaign",objectId:"campaign-fixture",reach:999999})],syncedAt:"2026-11-28T15:00:00Z",range:{...range}};}
const content=node=>Array.isArray(node)?node.map(content).join(""):node&&typeof node==="object"?content(node.props?.children):typeof node==="string"||typeof node==="number"?String(node):"";
const visit=(node,predicate)=>Array.isArray(node)?node.flatMap(child=>visit(child,predicate)):!node||typeof node!=="object"?[]:[...(predicate(node)?[node]:[]),...visit(node.props?.children,predicate)];
function probe(file,props,{seeds={},respond=()=>null,exportName="default"}={}) {
  const states=new Map(Object.entries(seeds).map(([key,value])=>[Number(key),value])),refs=[],effects=[],calls=[];
  let si=0,ri=0,ei=0;
  const hooks={...React,useState(initial){const id=si++;if(!states.has(id))states.set(id,typeof initial==="function"?initial():initial);return[states.get(id),next=>states.set(id,typeof next==="function"?next(states.get(id)):next)];},useRef(initial){return refs[ri++]??(refs[ri-1]={current:initial});},useEffect(callback){effects[ei++]=callback;},useCallback(callback){return callback;}};
  const imports={react:hooks,"react/jsx-runtime":jsx,"@/lib/marketing-types":constants,"@/app/dashboard/_components/dashboard-icon":noop,"@/app/dashboard/_components/operations-dashboard":{DashboardSidebar:()=>React.createElement("aside")},"./campaign-draft-form":noop,"./access-panel":noop,"next/image":{__esModule:true,default:props=>{const image={...props};delete image.unoptimized;return React.createElement("img",image);}}};
  const component=compile(ui+file,imports,{fetch:async(url,init={})=>{const request={url,...init};calls.push(request);const result=await respond(request,calls.length);return result instanceof Response?result:Response.json(result);}},file==="workspace.tsx"?"\nexport { Dashboard, Agent, Campaigns };":"")[exportName];
  const tree=()=>{si=0;ri=0;ei=0;return component(props);};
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

test("Pausar en Meta opens the verified campaign for a central admin without making a write request", () => {
  const overview=fixture(), accountId="1908500000012345", campaignId="120250000001234567";
  overview.integration={...overview.integration,configured:true,status:"ready",accountId};
  overview.snapshot=snapshot();
  overview.snapshot.account={...overview.snapshot.account,id:`act_${accountId}`,accountId};
  const campaign={id:campaignId,name:"Campaña de prueba",level:"campaign",status:"ACTIVE",effectiveStatus:"ACTIVE",dailyBudgetCop:50000};
  overview.snapshot.objects=[campaign,{...campaign,id:"120250000007777777",status:"ARCHIVED"},{...campaign,id:"120250000009999999",level:"adset"}];
  const p=probe("workspace.tsx",{overview,locked:false,edit(){},sync(){}},{exportName:"Campaigns"});
  const links=()=>p.nodes(node=>node.type==="a"&&content(node.props.children)==="Pausar en Meta");
  assert.equal(links().length,1);
  const {href,target,rel}=links()[0].props, url=new URL(href);
  assert.equal(url.origin,"https://adsmanager.facebook.com");
  assert.equal(url.pathname,"/adsmanager/manage/campaigns");
  assert.deepEqual(Object.fromEntries(url.searchParams),{act:accountId,selected_campaign_ids:campaignId});
  assert.equal(target,"_blank");
  assert.equal(rel,"noopener noreferrer");
  assert.equal(p.calls.length,0);

  p.states.set(0,"adset");
  assert.equal(links().length,0);
  p.states.set(0,"campaign");
  overview.capabilities.canManageAccess=false;
  assert.equal(links().length,0);
  overview.capabilities.canManageAccess=true;
  overview.integration.accountId="1908500000010000";
  assert.equal(links().length,0);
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
