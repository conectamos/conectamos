// Offline visual QA only. Synthetic fixtures never enter the live application.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, renderWorkspace, qaCss } from "../tests/helpers/crm-ui-harness.mjs";
const output=join(ROOT,"output/crm-qa");mkdirSync(output,{recursive:true});
const css=qaCss();
for(const name of ["advisor-chat","advisor-empty","advisor-contact","advisor-expired","advisor-uncertain","admin-chat","admin-team"]){
  writeFileSync(join(output,`${name}.html`),`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>QA CRM · ${name}</title><style>html,body{margin:0;font:14px Arial,Helvetica,sans-serif}*{box-sizing:border-box}h1,h2,h3,p{margin:0}button,input,textarea,select{font:inherit}button,a{-webkit-tap-highlight-color:transparent}button{cursor:pointer}svg{flex-shrink:0}a{color:inherit;text-decoration:none}.h-full{height:100%}.w-full{width:100%}.h-9{height:36px}.w-9{width:36px}.h-5{height:20px}.w-5{width:20px}${css}</style></head><body><div style="padding:10px;background:#fffbeb;color:#92400e;text-align:center;font-size:12px">QA aislada · datos sintéticos de pruebas · no es el producto conectado</div>${renderWorkspace(name)}</body></html>`);
}
console.log(`QA CRM escrita en ${output}`);
