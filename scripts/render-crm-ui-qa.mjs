// Offline visual QA only. Synthetic fixtures never enter the live application.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, renderWorkspace, qaCss } from "../tests/helpers/crm-ui-harness.mjs";
import { workspaceComposerProbe, templateComposerProbe, publicPolicyProbe, teamPanelProbe } from "../tests/helpers/crm-composer-harness.mjs";
const output=join(ROOT,"output/crm-qa");mkdirSync(output,{recursive:true});
const css=qaCss();
for(const name of ["advisor-chat","advisor-empty","advisor-contact","advisor-expired","advisor-uncertain","admin-chat","admin-team"]){
  writeFileSync(join(output,`${name}.html`),`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>QA CRM · ${name}</title><style>html,body{margin:0;font:14px Arial,Helvetica,sans-serif}*{box-sizing:border-box}h1,h2,h3,p{margin:0}button,input,textarea,select{font:inherit}button,a{-webkit-tap-highlight-color:transparent}button{cursor:pointer}svg{flex-shrink:0}a{color:inherit;text-decoration:none}.h-full{height:100%}.w-full{width:100%}.h-9{height:36px}.w-9{width:36px}.h-5{height:20px}.w-5{width:20px}${css}</style></head><body><div style="padding:10px;background:#fffbeb;color:#92400e;text-align:center;font-size:12px">QA aislada · datos sintéticos de pruebas · no es el producto conectado</div>${renderWorkspace(name)}</body></html>`);
}
console.log(`QA CRM escrita en ${output}`);
const logo = `data:image/png;base64,${readFileSync(join(ROOT,"public/branding/conectamos-logo.png")).toString("base64")}`;
const policyCss = readFileSync(join(ROOT,"app/_components/crm-public-policy.module.css"),"utf8").replace(/\.([_a-zA-Z][\w-]*)/g,(_full,key)=>`.crm_${key}`);
for(const [name,markup,styles] of [
  ["audio-identificacion-pendiente",workspaceComposerProbe().html(),css],
  ["audio-continuar-envio",workspaceComposerProbe({canResume:true,canCancel:true}).html(),css],
  ["plantilla-firma-asesor",templateComposerProbe().html().replace("<dialog ","<dialog open "),css],
  ["equipo-asignacion-manual",teamPanelProbe().html(),css],
  ["equipo-auditor",renderWorkspace("auditor-team"),css],
  ["equipo-confirmar-retiro",renderWorkspace("admin-remove-team").replace("<dialog ","<dialog open "),css],
  ["tablero-asesor",renderWorkspace("advisor-board"),css],
  ["tablero-auditor",renderWorkspace("auditor-board"),css],
  ["tablero-historial-consulta",renderWorkspace("advisor-retired-board"),css],
  ["eliminacion-confirmacion",renderWorkspace("admin-delete").replace("<dialog ","<dialog open "),css],
  ["privacidad-aprobada",publicPolicyProbe("privacidad").html,policyCss],
  ["eliminacion-aprobada",publicPolicyProbe("eliminacion-de-datos").html,policyCss],
]) {
  writeFileSync(join(output,`${name}.html`),`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QA local · ${name}</title><style>html,body{margin:0;font:14px Arial,Helvetica,sans-serif}*{box-sizing:border-box}h1,h2,h3,p{margin:0}button,input,textarea,select{font:inherit}button{cursor:pointer}svg{flex-shrink:0}a{color:inherit;text-decoration:none}.h-full{height:100%}.w-full{width:100%}${styles}</style></head><body><p style="padding:10px;background:#fffbeb;color:#92400e;text-align:center;font-size:12px">Vista local de verificación · formularios con datos de prueba · avisos con texto aprobado</p>${markup.replaceAll('src="/branding/conectamos-logo.png"',`src="${logo}"`)}</body></html>`);
}
