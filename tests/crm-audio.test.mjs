import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { modules } from "./invoice-payments-test-helpers.mjs";
import { crmAudioProbeWave, verifyCrmAudioRuntime } from "../scripts/verify-crm-audio.mjs";
const load = (spawn = () => { throw Error("unexpected conversion"); }) => modules({}, { mocks: { "server-only": {}, "node:child_process": { spawn } } }).load("lib/crm-audio.ts");
const request = (type, bytes, extra = false) => {
  const f = new FormData(); f.set("file", new Blob([bytes], { type }), "grabacion.webm");
  if (extra) f.set("path", "untrusted");
  return new Request("https://conectamos.test", { method: "POST", body: f });
};
test("audio valida formato real y rechaza campos ajenos antes de invocar el conversor", async () => {
  const { readCrmRecording } = load();
  const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...Array(20).fill(0)]);
  assert.deepEqual(await readCrmRecording(request("audio/webm", webm)), webm);
  await assert.rejects(readCrmRecording(request("audio/webm", webm, true)), /única grabación/);
  await assert.rejects(readCrmRecording(request("audio/webm", "<script>invalid</script>")), e => e.status === 415);
  await assert.rejects(readCrmRecording(request("text/html", webm)), e => e.status === 415);
});
test("conversión usa entrada pipe, demuxer fijo, shell deshabilitado y salida Opus validada", async () => {
  let command;
  const output = Buffer.from("OggS000000000000OpusHead0000000000");
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = { resume() {} }; child.stdin = new EventEmitter();
  child.kill = () => {}; child.stdin.end = () => queueMicrotask(() => { child.stdout.emit("data", output); child.emit("close", 0); });
  const { convertCrmRecording } = load((...args) => { command = args; return child; });
  assert.deepEqual(Buffer.from(await convertCrmRecording(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...Array(20).fill(0)]))), output);
  assert.equal(command[0], "ffmpeg"); assert.equal(command[2].shell, false); assert.equal(command[2].windowsHide, true);
  assert.equal(command[1][command[1].indexOf("-protocol_whitelist") + 1], "pipe");
  assert.equal(command[1][command[1].indexOf("-f") + 1], "matroska");
});
test("cancelación previa impide iniciar un proceso de audio", async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(load().convertCrmRecording(new Uint8Array(20), controller.signal), e => e.status === 408);
});

const webmBytes=Uint8Array.from([0x1a,0x45,0xdf,0xa3,...Array(20).fill(0)]);
const opusBytes=Buffer.from('OggS000000000000OpusHead'+'0'.repeat(80));
function childProcess({output=opusBytes,error=null,code=0,pending=false}={}){
  const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr={resume(){}};child.stdin=new EventEmitter();child.killed=[];
  child.kill=signal=>{child.killed.push(signal);};child.stdin.end=input=>{child.input=input;if(!pending)queueMicrotask(()=>{if(error)child.emit('error',error);else{if(output.length)child.stdout.emit('data',output);child.emit('close',code);}});};
  return child;
}

test('FFmpeg no disponible devuelve503, libera capacidad y nunca presenta bytes de audio como preparados',async()=>{
  const missing=childProcess({error:Object.assign(new Error('private fixture path'),{code:'ENOENT'})}),valid=childProcess();let count=0;
  const runtime=load(()=>++count===1?missing:valid);
  await assert.rejects(runtime.convertCrmRecording(webmBytes),error=>error.status===503&&!error.message.includes('private fixture'));
  assert.deepEqual(missing.killed,['SIGKILL']);
  assert.deepEqual(Buffer.from(await runtime.convertCrmRecording(webmBytes)),opusBytes);
});

test('la conversión limita procesos simultáneos, cancela el proceso y rechaza una salida no Opus',async()=>{
  const children=[childProcess({pending:true}),childProcess({pending:true}),childProcess({output:Buffer.from('no es audio')})];let index=0;
  const runtime=load(()=>children[index++]),abort=new AbortController();
  const first=runtime.convertCrmRecording(webmBytes,abort.signal),second=runtime.convertCrmRecording(webmBytes);
  await assert.rejects(runtime.convertCrmRecording(webmBytes),error=>error.status===429);
  abort.abort();await assert.rejects(first,error=>error.status===408);assert.deepEqual(children[0].killed,['SIGKILL']);
  children[1].stdout.emit('data',opusBytes);children[1].emit('close',0);assert.deepEqual(Buffer.from(await second),opusBytes);
  await assert.rejects(runtime.convertCrmRecording(webmBytes),error=>error.status===415);
});

function audioRoute({session={id:7,perfilId:11,perfilTipo:'VENDEDOR',perfilNombre:'Asesora QA',rolNombre:'ADMIN',sedeId:1,sessionKey:'audio-test-session'},reply=true,after=true,foreign=false}={}){
  const http={},state={reads:0,conversions:0};
  const harness=modules({}, {session,mocks:{'server-only':{},'@/lib/crm-http':http,'@/lib/crm-storage':{crmStore:{detail:async()=>{
    state.reads++;if(foreign)throw new (harness.load('lib/crm-core.ts').CrmError)('No disponible.',404,'NOT_FOUND');
    return {messaging:{canReply:state.reads===1?reply:after,reason:'Acceso de prueba revocado'},permissions:{manage:true,canSend:true}};
  }}},'@/lib/crm-audio':{readCrmRecording:async()=>webmBytes,convertCrmRecording:async()=>{state.conversions++;return opusBytes;}}}});
  Object.assign(http,harness.load('lib/crm-http.ts'),{crmDetailResponse:value=>value});
  const route=harness.load('app/api/crm/[id]/audio/route.ts'),context={params:Promise.resolve({id:'11111111-1111-4111-8111-111111111111'})};
  return {state,post(origin='https://conectamos.test'){return route.POST(new Request('https://conectamos.test/api/crm/11111111-1111-4111-8111-111111111111/audio',{method:'POST',headers:{origin}}),context);}};
}
test('la ruta de audio rechaza origen, sesión, flag y alcance antes de convertir',async t=>{
  const old=process.env.CRM_AUDIO_ENABLED;t.after(()=>{if(old===undefined)delete process.env.CRM_AUDIO_ENABLED;else process.env.CRM_AUDIO_ENABLED=old;});
  process.env.CRM_AUDIO_ENABLED='true';
  for(const [options,origin,status] of [[{},'https://foreign.invalid',403],[{session:null},undefined,401],[{foreign:true},undefined,404],[{reply:false},undefined,409]]){
    const p=audioRoute(options),response=await p.post(origin);assert.equal(response.status,status);assert.equal(p.state.conversions,0);
  }
  process.env.CRM_AUDIO_ENABLED='false';const disabled=audioRoute();assert.equal((await disabled.post()).status,503);assert.equal(disabled.state.reads,0);assert.equal(disabled.state.conversions,0);
});
test('la ruta revalida después de convertir y sólo devuelve OGG privado si el chat sigue autorizado',async t=>{
  const old=process.env.CRM_AUDIO_ENABLED;t.after(()=>{if(old===undefined)delete process.env.CRM_AUDIO_ENABLED;else process.env.CRM_AUDIO_ENABLED=old;});process.env.CRM_AUDIO_ENABLED='true';
  const allowed=audioRoute(),response=await allowed.post();assert.equal(response.status,200);assert.equal(allowed.state.reads,2);assert.equal(allowed.state.conversions,1);
  assert.equal(response.headers.get('content-type'),'audio/ogg');assert.match(response.headers.get('cache-control'),/private, no-store/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),opusBytes);
  const revoked=audioRoute({after:false}),blocked=await revoked.post();assert.equal(blocked.status,409);assert.equal(revoked.state.conversions,1);assert.notEqual(blocked.headers.get('content-type'),'audio/ogg');
});

test('el verificador nativo comprueba los tres contenedores con pipes y salida Opus sin datos o dependencias externos',async()=>{
  const sample=crmAudioProbeWave();assert.equal(sample.subarray(0,4).toString(),'RIFF');assert.equal(sample.length,44+48000/5*2);
  const calls=[];
  const result=await verifyCrmAudioRuntime({spawn:(command,args,options)=>{calls.push({command,args,options});return childProcess({output:args.includes('-version')?Buffer.from('ffmpeg version fixture-qa\n'):args.includes('null')?Buffer.alloc(0):opusBytes});}});
  assert.equal(result.available,true);assert.deepEqual(result.inputs,['webm','ogg','mp4']);assert.equal(result.output,'ogg/opus');assert.equal(result.externalRequests,0);
  for(const call of calls){assert.equal(call.command,'ffmpeg');assert.equal(call.options.shell,false);assert.equal(call.options.windowsHide,true);if(!call.args.includes('-version')){assert.equal(call.args[call.args.indexOf('-protocol_whitelist')+1],'pipe');assert.ok(call.args.includes('pipe:0'));assert.ok(call.args.includes('pipe:1'));}}
});
test('el verificador falla ante binario ausente, codec roto, Opus inválido o proceso sin respuesta sin ocultar el fallo',async()=>{
  for(const child of [childProcess({error:Object.assign(new Error('private stderr'),{code:'ENOENT'})}),childProcess({code:1})]){
    await assert.rejects(verifyCrmAudioRuntime({spawn:()=>child}),error=>/^FFMPEG_/.test(error.code)&&!error.message.includes('private stderr'));
  }
  const hanging=childProcess({pending:true});await assert.rejects(verifyCrmAudioRuntime({spawn:()=>hanging,timeoutMs:20}),{code:'FFMPEG_TIMEOUT'});assert.deepEqual(hanging.killed,['SIGKILL']);
  let index=0;await assert.rejects(verifyCrmAudioRuntime({spawn:()=>childProcess({output:++index===1?Buffer.from('ffmpeg version fixture-qa'):Buffer.from('invalid encoded recording')})}),{code:'FFMPEG_INVALID_OPUS'});
});
