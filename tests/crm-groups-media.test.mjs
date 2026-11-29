import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createJiti} from 'jiti';
import {fixture,adapter,root,admin,advisor,other} from './crm-test-helpers.mjs';
import {modules} from './invoice-payments-test-helpers.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createCrmGroupsStore}=await jiti.import('../lib/crm-groups-storage.ts');
const {createCrmGroupsMessaging}=await jiti.import('../lib/crm-groups-messaging.ts');
const scope={wabaId:'88000000000001',phoneNumberId:'99000000000001',groupId:'media_fixture=/+',name:'Grupo aislado multimedia'};
const config={scope,sendEnabled:true,accessToken:'offline-token',graphApiVersion:'v27.0'};
const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082','hex');
const mp3=Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00audio-fixture');
const attachment=(bytes=png,kind='image',mimeType='image/png',fileName='imagen.png')=>({bytes,kind,mimeType,fileName,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
const audio=()=>attachment(mp3,'audio','audio/mpeg','audio.mp3');
async function setup(t,overrides={}){
  const f=await fixture(t);await f.connect();const store=createCrmGroupsStore(adapter(f.db),f.now),calls=[];
  await store.ingest({scope,messages:[{wamid:'wamid.media_in',author:'Participante',participantId:'CO.TEST123456789',text:'Hola',sentAt:f.now().toISOString()}],statuses:[],availability:[]});
  const provider={
    async upload(config,file,options){await options.beforePost();calls.push(['upload',file.kind,Buffer.from(file.bytes)]);return {mediaId:'55000000000001'};},
    async sendText(config,message,options){await options.beforePost();calls.push(['text',message]);return {status:'accepted',wamid:`wamid.header_${calls.length}`};},
    async sendMedia(config,message,options){await options.beforePost();calls.push(['media',message]);return {status:'accepted',wamid:`wamid.media_${calls.length}`};},...overrides};
  return {...f,groups:store,calls,provider,messaging:createCrmGroupsMessaging(store,provider)};
}

test('group image persists exact bytes and signed caption before I/O; UUID replay freezes author without uploading twice',async t=>{
  const f=await setup(t),requestId=randomUUID(),input={requestId,text:'Foto de prueba',attachment:attachment()};
  const result=await f.messaging.send(advisor,config,input),message=result.message;
  assert.equal(message.text,'Asesor A:\nFoto de prueba');assert.equal(message.deliveryStatus,'accepted');assert.equal(result.canResume,false);
  assert.deepEqual(f.calls.map(c=>c[0]),['upload','media']);assert.equal(f.calls[1][1].text,message.text);
  const row=await f.groups.outbound(advisor,scope,message.id);assert.deepEqual(Buffer.from(row.attachmentBytes),png);assert.equal(row.uploadedMediaId,'55000000000001');
  assert.deepEqual((await f.messaging.send({...advisor,name:'Nuevo nombre'},config,input)).message,message);
  assert.equal(f.calls.length,2);assert.equal(JSON.stringify(message).includes('sha256'),false);assert.match(message.attachment.url,/groupId=media_fixture%3D%2F%2B$/);
  await assert.rejects(f.messaging.send(advisor,config,{...input,text:'Otra foto'}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.deepEqual(Buffer.from((await f.groups.media(admin,scope,message.id)).bytes),png);
  await assert.rejects(f.groups.media(admin,{...scope,groupId:'other_group'},message.id),{status:404});
});

test('group audio creates a durable two-way signature dependency and only uploads/sends after the author header is accepted',async t=>{
  const f=await setup(t),requestId=randomUUID(),result=await f.messaging.send(advisor,config,{requestId,text:'',attachment:audio()});
  assert.deepEqual(f.calls.map(c=>c[0]),['text','upload','media']);assert.equal(f.calls[0][1].text,'Asesor A:');assert.equal(f.calls[2][1].text,'');
  const parent=await f.groups.outbound(advisor,scope,result.message.id),header=await f.groups.outbound(advisor,scope,parent.signatureMessageId);
  assert.equal(header.auxiliaryFor,parent.id);assert.equal(header.author,parent.author);assert.equal(header.deliveryStatus,'accepted');assert.equal(parent.deliveryStatus,'accepted');
  assert.equal((await f.groups.inbox(advisor,scope,true)).messages.filter(m=>m.direction==='outbound').length,2);
  await assert.rejects(f.groups.beforeSend(advisor,scope,parent.id),{code:'SEND_ALREADY_STARTED'});
  await assert.rejects(f.groups.startSend(advisor,scope,randomUUID(),'texto libre',true,audio()),{status:400});
});

test('lost audio header ACK never posts media or repeats the header; scoped delivery unlocks explicit resume from durable bytes',async t=>{
  let headers=0;const f=await setup(t,{async sendText(config,message,options){await options.beforePost();headers++;return {status:'uncertain'};}}),requestId=randomUUID();
  let result=await f.messaging.send(advisor,config,{requestId,text:'',attachment:audio()});
  assert.equal(result.message.deliveryStatus,'queued');assert.equal(result.canResume,false);assert.equal(result.canCancel,false);assert.equal(f.calls.length,0);
  const parent=await f.groups.outbound(advisor,scope,result.message.id);
  await f.messaging.resume(advisor,config,requestId);assert.equal(headers,1);assert.equal(f.calls.length,0);
  await f.groups.ingest({scope,messages:[],availability:[],statuses:[{wamid:'wamid.lost_header',status:'delivered',sentAt:f.now().toISOString(),reference:parent.signatureMessageId}]});
  result=await f.groups.state(advisor,scope,requestId,true);assert.equal(result.canResume,true);
  result=await f.messaging.resume({...advisor,name:'Renamed actor'},config,requestId);
  assert.equal(result.message.author,'Asesor A');assert.equal(result.message.deliveryStatus,'accepted');assert.equal(headers,1);assert.deepEqual(f.calls.map(c=>c[0]),['upload','media']);
  await f.messaging.resume(advisor,config,requestId);assert.equal(f.calls.length,2);
});

test('pre-POST upload failure is resumable without reselecting bytes, and posted media uncertainty is never retried',async t=>{
  let uploads=0,sends=0;const f=await setup(t,{
    async upload(config,file,options){await options.beforePost();if(++uploads===1)throw Error('private provider fixture');return {mediaId:'55000000000001'};},
    async sendMedia(config,message,options){await options.beforePost();sends++;return {status:'uncertain'};},
  }),requestId=randomUUID();
  let result=await f.messaging.send(advisor,config,{requestId,text:'Foto',attachment:attachment()});assert.equal(result.message.deliveryStatus,'failed');assert.equal(result.canResume,true);assert.equal(result.canCancel,true);
  result=await f.messaging.resume(advisor,config,requestId);assert.equal(uploads,2);assert.equal(sends,1);assert.equal(result.message.deliveryStatus,'uncertain');assert.equal(result.canResume,false);assert.equal(result.canCancel,false);
  await f.messaging.resume(advisor,config,requestId);assert.equal(sends,1);
});

test('cancellation atomically stops queued audio and header, and missing-attempt tombstones block late requests',async t=>{
  const f=await setup(t),requestId=randomUUID(),attempt=await f.groups.startSend(advisor,scope,requestId,'',true,audio());
  const parent=await f.groups.outbound(advisor,scope,attempt.message.id),cancelled=await f.groups.cancel(advisor,scope,requestId);
  assert.equal(cancelled.cancelled,true);assert.equal(cancelled.canResume,false);assert.equal((await f.groups.outbound(advisor,scope,parent.signatureMessageId)).deliveryStatus,'failed');
  await assert.rejects(f.groups.beforeSend(advisor,scope,parent.signatureMessageId),{status:409});
  await assert.rejects(f.messaging.send(advisor,config,{requestId,text:'',attachment:audio()}),{code:'SEND_CANCELLED'});
  const missing=randomUUID();assert.equal((await f.groups.cancel(advisor,scope,missing)).message,null);
  await assert.rejects(f.groups.startSend(advisor,scope,missing,'Llegada tardía',true),{code:'SEND_CANCELLED'});
  assert.equal(f.calls.length,0);
});

test('revoked membership after audio identification blocks the media upload; the signed historical author is retained',async t=>{
  const f=await setup(t,{async sendText(config,message,options){await options.beforePost();await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:false});return {status:'accepted',wamid:'wamid.author_before_revoke'};}}),requestId=randomUUID();
  await assert.rejects(f.messaging.send(advisor,config,{requestId,text:'',attachment:audio()}),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  assert.equal(f.calls.length,0);const rows=(await f.db.query('SELECT author,"deliveryStatus","postStartedAt" FROM "CrmGroupMessage" WHERE direction=\'outbound\'')).rows;
  assert.equal(rows.length,2);assert.ok(rows.every(row=>row.author==='Asesor A'));assert.equal(rows.filter(row=>row.postStartedAt).length,1);
});

test('image caption limit includes the signature, binary corruption fails closed, and private media requires current CRM membership',async t=>{
  const f=await setup(t);
  await assert.rejects(f.groups.startSend(advisor,scope,randomUUID(),'x'.repeat(1024),true,attachment()),{code:'SIGNED_TEXT_TOO_LONG'});
  const attempt=await f.groups.startSend(advisor,scope,randomUUID(),'Foto',true,attachment());
  await f.db.query('UPDATE "CrmGroupMessage" SET "attachmentBytes"=$2 WHERE id=$1',[attempt.message.id,Buffer.from('corrupted')]);
  await assert.rejects(f.groups.media(admin,scope,attempt.message.id));
  await assert.rejects(f.groups.media(other,scope,attempt.message.id),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
});

test('group multipart rejects actor/media overrides and actual PDF bytes; audio requires an empty caption',async()=>{
  const {readCrmGroupIntent}=modules({}, {mocks:{'server-only':{}}}).load('lib/crm-groups-http.ts');
  const request=(file=attachment(),extra=false,text='Foto')=>{const form=new FormData();form.set('groupId',scope.groupId);form.set('requestId',randomUUID());form.set('text',text);form.set('file',new Blob([file.bytes],{type:file.mimeType}),file.fileName);if(extra)form.set('author','Forged');return new Request('https://conectamos.test',{method:'POST',body:form});};
  const parsed=await readCrmGroupIntent(request());assert.equal(parsed.attachment.sha256,attachment().sha256);assert.equal(parsed.groupId,scope.groupId);
  await assert.rejects(readCrmGroupIntent(request(attachment(),true)),{status:400});
  await assert.rejects(readCrmGroupIntent(request(attachment(Buffer.from('%PDF-1.7\nfixture\n%%EOF'),'document','application/pdf','file.pdf'))),{status:415});
  await assert.rejects(readCrmGroupIntent(request(audio(),false,'texto')),{status:400});
  assert.equal((await readCrmGroupIntent(request(audio(),false,''))).attachment.kind,'audio');
});

function httpHarness({session={id:2,perfilId:10,perfilTipo:'VENDEDOR',perfilNombre:advisor.name,rolNombre:'ADMIN',sedeId:1,sessionKey:advisor.sessionKey},denied=false,before=true,after=true}={}){
  const state={conversions:0,reads:0,mediaReads:0},audioMock={};
  const store={
    async authorize(){if(denied)throw new (harness.load('lib/crm-core.ts').CrmError)('Acceso revocado.',403,'FORBIDDEN');},
    async inbox(){state.reads++;return {group:{canAudio:state.reads===1?before:after,reason:'Ventana cerrada.'}};},
    async media(){state.mediaReads++;return {bytes:png,mimeType:'image/png',fileName:'imagen ñ.png'};},
  },meta={readCrmGroupsConfig:()=>config};
  const harness=modules({}, {session,mocks:{'server-only':{},'@/lib/crm-groups-storage':{crmGroupsStore:store},'./crm-groups-storage':{crmGroupsStore:store},'@/lib/crm-groups-meta':meta,'./crm-groups-meta':meta,'@/lib/crm-audio':audioMock}});
  Object.assign(audioMock,harness.load('lib/crm-audio.ts'),{async convertCrmRecording(){state.conversions++;return Buffer.from('OggS000000000000OpusHead0000000000');}});
  const recording=harness.load('app/api/crm/groups/audio/route.ts'),media=harness.load('app/api/crm/groups/messages/[id]/media/route.ts');
  return {state,recording,media};
}

test('group recording HTTP checks origin, session, flag and scope, then revalidates after conversion before returning private Opus',async t=>{
  const old=process.env.CRM_AUDIO_ENABLED;t.after(()=>{if(old===undefined)delete process.env.CRM_AUDIO_ENABLED;else process.env.CRM_AUDIO_ENABLED=old;});process.env.CRM_AUDIO_ENABLED='true';
  const request=(groupId=scope.groupId,origin='https://conectamos.test')=>{const form=new FormData();form.set('groupId',groupId);form.set('file',new Blob([Uint8Array.from([0x1a,0x45,0xdf,0xa3,...Array(20).fill(0)])],{type:'audio/webm'}),'grabacion.webm');return new Request('https://conectamos.test/api/crm/groups/audio',{method:'POST',headers:{origin},body:form});};
  for(const [options,groupId,origin,status] of [[{session:null},undefined,undefined,401],[{denied:true},undefined,undefined,403],[{before:false},undefined,undefined,409],[{},'other_group',undefined,409],[{},undefined,'https://foreign.invalid',403]]){
    const h=httpHarness(options),response=await h.recording.POST(request(groupId,origin));assert.equal(response.status,status);assert.equal(h.state.conversions,0);
  }
  const h=httpHarness(),response=await h.recording.POST(request());assert.equal(response.status,200);assert.equal(h.state.conversions,1);assert.equal(h.state.reads,2);assert.equal(response.headers.get('content-type'),'audio/ogg');assert.match(response.headers.get('cache-control'),/private, no-store/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');
  const revoked=httpHarness({after:false}),blocked=await revoked.recording.POST(request());assert.equal(blocked.status,409);assert.equal(revoked.state.conversions,1);assert.notEqual(blocked.headers.get('content-type'),'audio/ogg');
  process.env.CRM_AUDIO_ENABLED='false';const off=httpHarness();assert.equal((await off.recording.POST(request())).status,503);assert.equal(off.state.reads,0);assert.equal(off.state.conversions,0);
});

test('group private media HTTP enforces current access and exact scope, returns bounded byte ranges and never exposes credentials',async()=>{
  const id=randomUUID(),context={params:Promise.resolve({id})},request=(range=null,groupId=scope.groupId)=>new Request(`https://conectamos.test/api/crm/groups/messages/${id}/media?${new URLSearchParams({groupId})}`,{headers:range?{range}:{}});
  const h=httpHarness(),full=await h.media.GET(request(),context);assert.equal(full.status,200);assert.deepEqual(Buffer.from(await full.arrayBuffer()),png);assert.match(full.headers.get('cache-control'),/private, no-store/);assert.equal(full.headers.get('x-content-type-options'),'nosniff');assert.equal(full.headers.get('accept-ranges'),'bytes');assert.match(full.headers.get('content-disposition'),/imagen%20%C3%B1.png/);
  const part=await h.media.GET(request('bytes=0-7'),context);assert.equal(part.status,206);assert.equal(part.headers.get('content-range'),`bytes 0-7/${png.length}`);assert.deepEqual(Buffer.from(await part.arrayBuffer()),png.subarray(0,8));
  const suffix=await h.media.GET(request('bytes=-4'),context);assert.equal(suffix.status,206);assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),png.subarray(-4));
  for(const range of ['bytes=5-2','bytes=999999-','bytes=0-1,3-5','bytes=-0','bytes=Infinity-'])assert.equal((await h.media.GET(request(range),context)).status,416);
  for(const [options,status] of [[{session:null},401],[{denied:true},403]]){const denied=httpHarness(options),response=await denied.media.GET(request(),context);assert.equal(response.status,status);assert.equal(denied.state.mediaReads,0);assert.equal((await response.text()).includes('offline-token'),false);}
  const wrong=httpHarness();assert.equal((await wrong.media.GET(request(null,'foreign_group'),context)).status,409);assert.equal(wrong.state.mediaReads,0);
});
