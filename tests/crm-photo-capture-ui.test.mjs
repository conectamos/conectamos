import assert from "node:assert/strict";
import test from "node:test";
import { photoCaptureProbe, photoPageProbe } from "./helpers/crm-ui-harness.mjs";

const photo=()=>new File([new Uint8Array([255,216,255,217])],"foto-unitaria.jpg",{type:"image/jpeg"});

test("captura móvil pública elimina el secreto de la URL, no inicia red ni cámara y admite cámara trasera o galería por acción del usuario",async()=>{
  const page=photoPageProbe();assert.deepEqual(page.metadata.robots,{index:false,follow:false});assert.equal(page.metadata.referrer,"no-referrer");assert.match(page.html,/CONECTAMOS/);assert.match(page.html,/El asesor revisa el borrador/);
  const p=photoCaptureProbe();await p.init();assert.deepEqual(p.scrub,["/crm-captura"]);assert.equal(p.location.hash,"");assert.deepEqual(p.calls,[]);assert.doesNotMatch(p.html(),new RegExp("A".repeat(43)));
  const inputs=p.nodes(node=>node.type==="input");assert.equal(inputs[0].props.capture,"environment");assert.equal(inputs[1].props.capture,undefined);assert.equal(inputs[0].props.accept,"image/jpeg,image/png");
  for(const hash of ["","#short",`#${"A".repeat(44)}`,`#${"+".repeat(43)}`]){const invalid=photoCaptureProbe({hash});await invalid.init();assert.match(invalid.html(),/Necesitas un enlace válido/);assert.equal(invalid.nodes(node=>node.type==="input").length,0);assert.deepEqual(invalid.calls,[]);}
});
test("elegir foto inicia la carga automática con Bearer sin cookies y confirma el borrador sin otro botón de envío",async()=>{
  let finish;const ack=new Promise(resolve=>{finish=resolve;}),p=photoCaptureProbe({respond:()=>ack});await p.init();await p.choose(photo());assert.equal(p.calls.length,1);assert.doesNotMatch(p.html(),/Enviar foto al CRM/);
  const preview=p.previewLifecycle();assert.match(preview.image.src,/^blob:photo-unit-/);preview.cleanup();assert.equal(preview.image.src,"");assert.equal(p.urls[1].revoked,p.urls[0].created);
  const request=p.calls[0];assert.equal(request.url,"/api/crm/photo-capture/upload");assert.equal(request.method,"POST");assert.equal(request.credentials,"omit");assert.equal(request.referrerPolicy,"no-referrer");assert.equal(request.cache,"no-store");assert.equal(request.headers.Authorization,`Bearer ${"A".repeat(43)}`);assert.equal(Object.keys(request.headers).length,1);
  assert.deepEqual([...request.body.keys()].sort(),["file","requestId"]);assert.match(request.body.get("requestId"),/^[a-f\d-]{36}$/i);assert.deepEqual(new Uint8Array(await request.body.get("file").arrayBuffer()),new Uint8Array(await photo().arrayBuffer()));
  finish({ok:true,count:1});await p.flush();assert.match(p.html(),/Foto añadida al borrador/);assert.match(p.html(),/1 de 6/);assert.equal(p.nodes(node=>node.type==="form").length,0);
});
test("carga ambigua conserva exactamente UUID y foto, bloquea dobles clics y sólo cambia de foto tras confirmación",async()=>{
  let finish,calls=0;const ack=new Promise(resolve=>{finish=resolve;}),p=photoCaptureProbe({respond:()=>++calls===1?ack:{ok:true,count:2}});await p.init();const choose=p.nodes(node=>node.type==="input")[0].props.onChange,selected=photo();
  choose({target:{files:[selected],value:"selected"}});choose({target:{files:[photo()],value:"selected"}});await p.flush();assert.equal(p.calls.length,1);assert.equal(p.nodes(node=>node.type==="input")[0].props.disabled,true);assert.doesNotMatch(p.html(),/Foto añadida al borrador/);
  finish(null);await p.flush();assert.match(p.html(),/no confirmó la carga/);assert.equal(p.states.get(4),null);const first=p.calls[0].body;await p.click("Reintentar misma foto");
  assert.equal(p.calls[1].body.get("requestId"),first.get("requestId"));assert.deepEqual(await p.calls[1].body.get("file").arrayBuffer(),await first.get("file").arrayBuffer());assert.match(p.html(),/2 de 6/);
});
test("validación de formato y tamaño no carga datos, y revocación, expiración o destino cerrado limpian la foto y solicitan nuevo QR",async()=>{
  const p=photoCaptureProbe();await p.init();await p.choose(new File(["no-photo"],"foto.heic",{type:"image/heic"}));assert.match(p.html(),/Elige una foto JPG o PNG/);assert.deepEqual(p.calls,[]);
  await p.choose(new File([new Uint8Array(5*1024*1024+1)],"grande.png",{type:"image/png"}));assert.match(p.html(),/entre 1 byte y 5 MB/);assert.deepEqual(p.calls,[]);
  for(const [status,code] of [[401,null],[403,null],[410,null],[409,"CAPTURE_CHAT_CLOSED"],[409,"CAPTURE_GROUP_CLOSED"],[409,"CAPTURE_REQUEST_CONFLICT"]]){
    const q=photoCaptureProbe({respond:()=>Response.json({error:"Enlace no disponible",code},{status})});await q.init();await q.choose(photo());assert.match(q.html(),/nuevo QR/);assert.equal(q.nodes(node=>node.type==="form").length,0);assert.equal(q.nodes(node=>node.type==="input").length,0);assert.equal(q.states.get(2),null);
  }
  const full=photoCaptureProbe({respond:()=>Response.json({code:"CAPTURE_LIMIT_REACHED"},{status:409})});await full.init();await full.choose(photo());assert.match(full.html(),/6 de 6/);assert.match(full.html(),/máximo de fotos/);assert.equal(full.nodes(node=>node.type==="input").length,0);
  for(const status of [400,413]){const rejected=photoCaptureProbe({respond:()=>Response.json({error:"La foto no cumple los requisitos"},{status})});await rejected.init();await rejected.choose(photo());assert.equal(rejected.states.get(2),null);await rejected.click("Quitar foto");assert.equal(rejected.nodes(node=>node.type==="form").length,0);}
});
