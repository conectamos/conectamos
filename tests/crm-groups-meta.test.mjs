import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createJiti} from 'jiti';

const root=path.resolve(import.meta.dirname,'..');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {readCrmGroupsConfig,parseCrmGroupWebhook,sendCrmGroupText,uploadCrmGroupMedia,sendCrmGroupMedia}=await jiti.import('../lib/crm-groups-meta.ts');
// Synthetic independent identifiers; every request below uses an injected fetch.
const env={CRM_WHATSAPP_GROUPS_WABA_ID:'8800000000011',CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID:'7700000000011',CRM_WHATSAPP_GROUPS_GROUP_ID:'opaque_QA:group+/==',CRM_WHATSAPP_GROUPS_NAME:'Grupo aprobado QA',
  CRM_WHATSAPP_GROUPS_ACCESS_TOKEN:'groups-fixture-private-token',CRM_WHATSAPP_GROUPS_SEND_ENABLED:'true',CRM_WHATSAPP_GRAPH_API_VERSION:'v23.0',
  CRM_WHATSAPP_BUSINESS_ACCOUNT_ID:'3300000000011',CRM_WHATSAPP_PHONE_NUMBER_ID:'2200000000011',CRM_WHATSAPP_ACCESS_TOKEN:'direct-fixture-private-token'};
const config=()=>readCrmGroupsConfig({...env}),scope=config().scope;
const attempt={id:'11111111-1111-4111-8111-111111111111',text:'Asesora QA:\nTexto autorizado para el grupo.'};
const seconds=String(Math.floor(Date.now()/1000)-30),sentAt=new Date(Number(seconds)*1000).toISOString();
const message=(extra={})=>({id:'wamid.group_inbound_qa',group_id:scope.groupId,from:'573470006001',timestamp:seconds,type:'text',text:{body:'Texto íntegro\nhttps://qa.invalid/consulta'},...extra});
const contact=(phone='573470006001',name='Participante autorizado QA',extra={})=>({wa_id:phone,profile:{name},...extra});
const change=(field='messages',value={})=>({field,value:{messaging_product:'whatsapp',metadata:{phone_number_id:scope.phoneNumberId},...value}});
const payload=(changes=[change('messages',{contacts:[contact()],messages:[message()]})],extra={})=>({object:'whatsapp_business_account',entry:[{id:scope.wabaId,changes}],...extra});
const parse=body=>parseCrmGroupWebhook(new TextEncoder().encode(JSON.stringify(body)),scope);
const receipt=(extra={})=>({messaging_product:'whatsapp',messages:[{id:'wamid.group_accepted_qa',group_id:scope.groupId}],...extra});
function provider(override=()=>undefined){
  const calls=[];
  const fetch=async(input,init={})=>{
    const url=new URL(input),call={url,init,method:init.method||'GET'};calls.push(call);
    const replaced=await override(call,calls);if(replaced!==undefined)return replaced instanceof Response?replaced:Response.json(replaced);
    if(call.method==='POST')return Response.json(receipt());
    const resource=decodeURIComponent(url.pathname.split('/').at(-1));
    if(resource===scope.phoneNumberId)return Response.json({id:scope.phoneNumberId,status:'CONNECTED'});
    if(resource==='phone_numbers')return Response.json({data:[{id:scope.phoneNumberId}]});
    if(resource==='groups')return Response.json({data:{groups:[{id:scope.groupId}]}});
    if(resource===scope.groupId)return Response.json({messaging_product:'whatsapp',id:scope.groupId,suspended:false,total_participant_count:2});
    throw new Error('Unexpected fixture URL');
  };
  return {calls,fetch,posts:()=>calls.filter(row=>row.method==='POST')};
}

const mediaBytes=Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00audio-fixture');
const mediaFile={kind:'audio',mimeType:'audio/mpeg',fileName:'prueba.mp3',bytes:mediaBytes,size:mediaBytes.length,sha256:createHash('sha256').update(mediaBytes).digest('hex')};
const mediaReceipt={id:'55000000000001',mime_type:mediaFile.mimeType,file_size:mediaFile.size,sha256:Buffer.from(mediaFile.sha256,'hex').toString('base64')};
test('group uploads validate actual bytes, verify the independent scope and reauthorize before multipart POST',async()=>{
  let authorized=false;
  const mock=provider(call=>{if(call.method==='POST'){assert.equal(authorized,true);assert.equal(call.url.pathname,`/v23.0/${scope.phoneNumberId}/media`);assert.ok(call.init.body instanceof FormData);assert.equal(call.init.headers['Content-Type'],undefined);assert.deepEqual([...call.init.body.keys()].sort(),['file','messaging_product','type']);assert.equal(call.init.body.get('type'),'audio/mpeg');return {id:mediaReceipt.id};}});
  assert.deepEqual(await uploadCrmGroupMedia(config(),mediaFile,{fetch:mock.fetch,beforePost:async()=>{authorized=true;}}),{mediaId:mediaReceipt.id});assert.equal(mock.posts().length,1);
  const invalid=provider();await assert.rejects(uploadCrmGroupMedia(config(),{...mediaFile,bytes:Buffer.from('<html>fake</html>')},{fetch:invalid.fetch}));assert.equal(invalid.calls.length,0);
  const revoke=provider(),denied=new Error('revoked');await assert.rejects(uploadCrmGroupMedia(config(),mediaFile,{fetch:revoke.fetch,beforePost:async()=>{throw denied;}}),error=>error===denied);assert.equal(revoke.posts().length,0);
});

test('group media verifies metadata and SHA before sending; audio has no invented caption and uses a UUID callback',async()=>{
  let authorized=false;const mock=provider(call=>{
    if(call.url.pathname.endsWith(`/${mediaReceipt.id}`)){assert.equal(call.url.searchParams.get('phone_number_id'),scope.phoneNumberId);return mediaReceipt;}
    if(call.method==='POST'){assert.equal(authorized,true);const body=JSON.parse(call.init.body);assert.deepEqual(body.audio,{id:mediaReceipt.id});assert.equal(body.type,'audio');assert.equal(body.recipient_type,'group');assert.equal(body.to,scope.groupId);assert.equal(body.biz_opaque_callback_data,attempt.id);return receipt();}
  });
  assert.equal((await sendCrmGroupMedia(config(),{id:attempt.id,text:'',media:{...mediaFile,mediaId:mediaReceipt.id}},{fetch:mock.fetch,beforePost:async()=>{authorized=true;}})).status,'accepted');assert.equal(mock.posts().length,1);
  for(const patch of [{sha256:'0'.repeat(64)},{file_size:mediaFile.size+1},{id:'55000000000002'},{mime_type:'audio/ogg'}]){
    const wrong=provider(call=>call.url.pathname.endsWith(`/${mediaReceipt.id}`)?{...mediaReceipt,...patch}:undefined);
    assert.equal((await sendCrmGroupMedia(config(),{id:attempt.id,text:'',media:{...mediaFile,mediaId:mediaReceipt.id}},{fetch:wrong.fetch})).status,'failed');assert.equal(wrong.posts().length,0);
  }
});

test('group media lost POST ACK is uncertain and never retries; malformed upload receipts never trigger a message',async()=>{
  const lost=provider(call=>{if(call.url.pathname.endsWith(`/${mediaReceipt.id}`))return mediaReceipt;if(call.method==='POST')throw Error('lost private fixture');});
  assert.equal((await sendCrmGroupMedia(config(),{id:attempt.id,text:'',media:{...mediaFile,mediaId:mediaReceipt.id}},{fetch:lost.fetch})).status,'uncertain');assert.equal(lost.posts().length,1);
  const badUpload=provider(call=>call.method==='POST'?{id:'invalid'}:undefined);
  await assert.rejects(uploadCrmGroupMedia(config(),mediaFile,{fetch:badUpload.fetch}),{code:'GROUP_UPLOAD_UNCONFIRMED'});assert.equal(badUpload.posts().length,1);assert.ok(badUpload.posts()[0].url.pathname.endsWith('/media'));
});

test('group configuration requires an independent explicit scope and enables inbound routing without outbound credentials',()=>{
  const configured=config();assert.deepEqual(configured.scope,scope);assert.equal(configured.sendEnabled,true);
  for(const key of ['CRM_WHATSAPP_GROUPS_WABA_ID','CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID','CRM_WHATSAPP_GROUPS_GROUP_ID','CRM_WHATSAPP_GROUPS_NAME'])assert.equal(readCrmGroupsConfig({...env,[key]:undefined}),null,key);
  assert.equal(readCrmGroupsConfig({...env,CRM_WHATSAPP_GROUPS_WABA_ID:env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID}),null);
  assert.equal(readCrmGroupsConfig({...env,CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID:env.CRM_WHATSAPP_PHONE_NUMBER_ID}),null);
  for(const id of ['..','.', 'bad group','https://qa.invalid/group?token=private'])assert.equal(readCrmGroupsConfig({...env,CRM_WHATSAPP_GROUPS_GROUP_ID:id}),null);
  assert.equal(readCrmGroupsConfig({...env,CRM_WHATSAPP_GROUPS_GROUP_ID:'unprefixed_opaque-id'}).scope.groupId,'unprefixed_opaque-id');
  const receiving=readCrmGroupsConfig({...env,CRM_WHATSAPP_GROUPS_ACCESS_TOKEN:undefined,CRM_WHATSAPP_GRAPH_API_VERSION:undefined});
  assert.deepEqual(receiving.scope,scope);assert.equal(receiving.accessToken,null);assert.equal(receiving.graphApiVersion,null);assert.equal(receiving.sendEnabled,false);
});

test('group sends never reuse the direct token or a default Graph version and require the exact enable flag',async()=>{
  for(const patch of [{CRM_WHATSAPP_GROUPS_ACCESS_TOKEN:undefined},{CRM_WHATSAPP_GROUPS_ACCESS_TOKEN:env.CRM_WHATSAPP_ACCESS_TOKEN},{CRM_WHATSAPP_GROUPS_ACCESS_TOKEN:'invalid token'},
    {CRM_WHATSAPP_GRAPH_API_VERSION:undefined},{CRM_WHATSAPP_GRAPH_API_VERSION:'v23'},{CRM_WHATSAPP_GROUPS_SEND_ENABLED:'TRUE'}]){
    const cfg=readCrmGroupsConfig({...env,...patch}),mock=provider();assert.equal(cfg.sendEnabled,false);
    assert.deepEqual(await sendCrmGroupText(cfg,attempt,{fetch:mock.fetch}),{status:'failed'});assert.equal(mock.calls.length,0);
  }
});

test('group webhooks match each sender profile, preserve text and timestamps, and never attribute contacts[0] to a different participant',()=>{
  const body=payload([change('messages',{contacts:[contact('573470006099','Persona ajena QA'),contact('573470006002','Participante B QA'),contact()],messages:[message(),message({id:'wamid.group_b',from:'573470006002',text:{body:'Segundo mensaje QA'}})]})]);
  const result=parse(body);assert.deepEqual(result.scope,scope);assert.equal(result.messages.length,2);
  assert.deepEqual(result.messages.map(row=>row.author),['Participante autorizado QA','Participante B QA']);
  assert.equal(result.messages[0].text,message().text.body);assert.equal(result.messages[0].sentAt,sentAt);
  assert.equal(result.messages[0].participantId,'573470006001');assert.equal(result.messages[0].wamid,'wamid.group_inbound_qa');
});

test('BSUID participants work without a phone and conflicting profiles cannot impersonate another sender',()=>{
  const bsuid='CO.GROUPSQA123456789',other='CO.OTHERQA123456789';
  const result=parse(payload([change('messages',{contacts:[contact('573470006099','Autor incorrecto QA'),{user_id:bsuid,profile:{name:'Nombre BSUID QA'}}],messages:[message({from:undefined,from_user_id:bsuid})]})]));
  assert.equal(result.messages.length,1);assert.equal(result.messages[0].participantId,bsuid);assert.equal(result.messages[0].author,'Nombre BSUID QA');
  assert.equal(result.messages[0].author.includes(bsuid),false);
  const both=parse(payload([change('messages',{contacts:[contact('573470006001','Nombre vinculado QA',{user_id:bsuid})],messages:[message()]})]));
  assert.equal(both.messages[0].participantId,bsuid);
  const conflicting=parse(payload([change('messages',{contacts:[contact('573470006001','Identidad en conflicto QA',{user_id:other})],messages:[message({from_user_id:bsuid})]})]));
  assert.deepEqual(conflicting.messages,[]);
  const anonymous=parse(payload([change('messages',{contacts:[contact('573470006099','No es el autor QA')],messages:[message()]})]));
  assert.equal(anonymous.messages[0].author,'Autor no disponible');assert.equal(anonymous.messages[0].author.includes(message().from),false);
});

test('webhooks isolate account, line and group and ignore individual messages or invalid identities and future timestamps',()=>{
  const good=payload(),foreignWaba=structuredClone(good),foreignPhone=structuredClone(good),foreignGroup=structuredClone(good);
  foreignWaba.entry[0].id=env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID;foreignPhone.entry[0].changes[0].value.metadata.phone_number_id=env.CRM_WHATSAPP_PHONE_NUMBER_ID;
  foreignGroup.entry[0].changes[0].value.messages[0].group_id='different_group_QA';
  for(const body of [foreignWaba,foreignPhone,foreignGroup,payload([change('messages',{messages:[message({group_id:undefined})]})]),payload([change('messages',{messages:[message({from:'not-a-phone'})]})]),
    payload([change('messages',{messages:[message({timestamp:String(Math.floor(Date.now()/1000)+3600)})]})])]){
    const result=parse(body);assert.deepEqual(result.messages,[]);assert.deepEqual(result.statuses,[]);assert.deepEqual(result.availability,[]);
  }
  const mixed=payload();mixed.entry.unshift(foreignWaba.entry[0]);assert.equal(parse(mixed).messages.length,1);
});

test('the text pilot preserves media captions with an explicit omission label and exposes no private media URL or invented attachment',()=>{
  const media=message({type:'image',text:undefined,image:{id:'9900000000001',caption:'Descripción real QA',link:'https://private.invalid/file?token=secret-fixture'}});
  const result=parse(payload([change('messages',{contacts:[contact()],messages:[media,message({id:'wamid.reaction_qa',type:'reaction',reaction:{emoji:'👍'}})]})]));
  assert.equal(result.messages.length,1);assert.match(result.messages[0].text,/Descripción real QA\n\n\[Imagen recibida; archivo no disponible/);
  const encoded=JSON.stringify(result.messages[0]);assert.doesNotMatch(encoded,/private\.invalid|secret-fixture|9900000000001|"attachment"/);
  assert.equal(result.messages[0].wamid,media.id);assert.equal(result.messages[0].author,'Participante autorizado QA');
});

test('group status batches are scoped, deduplicated and retain only valid official callback UUID references',()=>{
  const status={id:'wamid.group_sent_qa',status:'read',timestamp:Number(seconds),recipient_type:'group',recipient_id:scope.groupId,biz_opaque_callback_data:attempt.id.toUpperCase(),recipient_participant_id:'573470006001'};
  const result=parse(payload([change('messages',{statuses:[status,{...status},{...status,id:'wamid.no_reference',biz_opaque_callback_data:'not-an-attempt',reference:attempt.id},
    {...status,id:'wamid.foreign_group',recipient_id:'another_group_QA'},{...status,id:'wamid.individual_qa',recipient_type:'individual'},{...status,id:'wamid.bad_status',status:'played'}]})]));
  assert.equal(result.statuses.length,2);assert.equal(result.statuses[0].reference,attempt.id);assert.equal(result.statuses[1].reference,null);assert.equal(result.statuses[0].sentAt,sentAt);
  assert.deepEqual(Object.keys(result.statuses[0]).sort(),['reference','sentAt','status','wamid']);
  assert.equal(JSON.stringify(result.statuses).includes(status.recipient_participant_id),false);
});

test('lifecycle events accept numeric timestamps and distinguish success, suspension, restoration and deletion from failed operations',()=>{
  const event=(type,extra={})=>({group_id:scope.groupId,timestamp:Number(seconds),type,...extra});
  const result=parse(payload([change('group_lifecycle_update',{groups:[event('group_create'),event('group_delete',{errors:[{code:100}]}),event('group_delete')]}),
    change('group_status_update',{groups:[event('group_suspend'),event('group_suspend_cleared'),event('group_suspend',{group_id:'foreign_group'})]}),
    change('group_participants_update',{groups:[event('group_participants_add')]})]));
  assert.deepEqual(result.availability.map(row=>row.status),['active','deleted','suspended','active']);assert.ok(result.availability.every(row=>row.sentAt===sentAt));
});

test('partial participant failures never fail the whole group attempt, including participants identified only by BSUID',()=>{
  const failed={id:'wamid.group_failure_qa',status:'failed',timestamp:seconds,recipient_type:'group',recipient_id:scope.groupId,biz_opaque_callback_data:attempt.id};
  const result=parse(payload([change('messages',{statuses:[{...failed,recipient_participant_id:'573470006001'},
    {...failed,recipient_participant_user_id:'CO.GROUPSQA123456789'},{...failed,recipient_participant_parent_user_id:'CO.ENT.GROUPSQA123456789'},failed]})]));
  assert.equal(result.statuses.length,1);assert.equal(result.statuses[0].status,'failed');assert.equal(result.statuses[0].reference,attempt.id);
});

test('malformed, invalid UTF-8 and oversized group packets fail with a bounded existing HTTP error',()=>{
  for(const raw of [new TextEncoder().encode('{broken'),new Uint8Array([255]),new Uint8Array(1024*1024+1)])assert.throws(()=>parseCrmGroupWebhook(raw,scope),{status:400,code:'INVALID_GROUP_WEBHOOK'});
  assert.deepEqual(parse(payload([change('messages',{messages:[message(),message()]})])).messages.length,1);
});

test('a group send verifies phone, account and group before the caller preflight, sends once and returns only an accepted receipt',async()=>{
  const mock=provider();let authorized=0;
  const result=await sendCrmGroupText(config(),attempt,{fetch:mock.fetch,beforePost:async()=>{authorized++;assert.equal(mock.calls.length,4);assert.equal(mock.posts().length,0);}});
  assert.deepEqual(result,{status:'accepted',wamid:'wamid.group_accepted_qa'});assert.equal(authorized,1);assert.equal(mock.posts().length,1);
  const post=mock.posts()[0];assert.equal(post.url.origin,'https://graph.facebook.com');assert.equal(post.url.pathname,`/v23.0/${scope.phoneNumberId}/messages`);
  assert.deepEqual(JSON.parse(post.init.body),{messaging_product:'whatsapp',recipient_type:'group',to:scope.groupId,type:'text',text:{body:attempt.text,preview_url:false},biz_opaque_callback_data:attempt.id});
  for(const call of mock.calls){assert.equal(call.init.headers.Authorization,`Bearer ${env.CRM_WHATSAPP_GROUPS_ACCESS_TOKEN}`);assert.equal(call.init.redirect,'error');assert.equal(call.init.cache,'no-store');assert.equal(call.init.credentials,'omit');assert.equal(call.url.href.includes(env.CRM_WHATSAPP_GROUPS_ACCESS_TOKEN),false);}
});

test('identity or availability failures stop before any POST, including missing account membership, missing group, suspended group or no participants',async()=>{
  const variants=[call=>call.url.searchParams.get('fields')==='id,status'?{id:scope.phoneNumberId,status:'DISCONNECTED'}:undefined,
    call=>call.url.pathname.endsWith('/phone_numbers')?{data:[{id:'wrong_phone_QA'}]}:undefined,
    call=>call.url.pathname.endsWith('/groups')?{data:{groups:[{id:'wrong_group_QA'}]}}:undefined,
    call=>decodeURIComponent(call.url.pathname.split('/').at(-1))===scope.groupId?{messaging_product:'whatsapp',id:scope.groupId,suspended:true,total_participant_count:2}:undefined,
    call=>decodeURIComponent(call.url.pathname.split('/').at(-1))===scope.groupId?{messaging_product:'whatsapp',id:scope.groupId,suspended:false,total_participant_count:0}:undefined];
  for(const variant of variants){const mock=provider(variant);let hook=0;assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:mock.fetch,beforePost:async()=>{hook++;}}),{status:'failed'});assert.equal(mock.posts().length,0);assert.equal(hook,0);}
});

test('Graph pagination uses only bounded cursors on the configured endpoint and never follows provider next URLs',async()=>{
  const mock=provider(call=>{if(call.url.pathname.endsWith('/groups'))return call.url.searchParams.has('after')?{data:{groups:[{id:scope.groupId}]}}:{data:{groups:[]},paging:{next:'https://private.invalid/token-stealer',cursors:{after:'safe_cursor_QA='}}};});
  assert.equal((await sendCrmGroupText(config(),attempt,{fetch:mock.fetch})).status,'accepted');
  assert.equal(mock.calls.filter(call=>call.url.pathname.endsWith('/groups')).length,2);assert.ok(mock.calls.every(call=>call.url.origin==='https://graph.facebook.com'));
  const broken=provider(call=>call.url.pathname.endsWith('/groups')?{data:{groups:[]},paging:{next:'https://private.invalid',cursors:{after:'repeat_cursor'}}}:undefined);
  assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:broken.fetch}),{status:'failed'});assert.equal(broken.posts().length,0);assert.ok(broken.calls.length<=5);
});

test('caller revocation errors propagate outside transport uncertainty and a changed channel cannot send after authorization',async()=>{
  const mock=provider(),failure=Object.assign(new Error('Revocado QA'),{code:'FORBIDDEN'});
  await assert.rejects(sendCrmGroupText(config(),attempt,{fetch:mock.fetch,beforePost:async()=>{throw failure;}}),error=>error===failure);assert.equal(mock.posts().length,0);
  const cfg=config(),changed=provider();
  assert.deepEqual(await sendCrmGroupText(cfg,attempt,{fetch:changed.fetch,beforePost:async()=>{cfg.sendEnabled=false;}}),{status:'failed'});assert.equal(changed.posts().length,0);
});

test('invalid or oversized outgoing text and invalid attempt IDs are rejected without a provider request',async()=>{
  for(const input of [{...attempt,text:''},{...attempt,text:'X'.repeat(4097)},{...attempt,text:'control\u0000QA'},{...attempt,id:'untrusted-attempt'}]){
    const mock=provider();assert.deepEqual(await sendCrmGroupText(config(),input,{fetch:mock.fetch}),{status:'failed'});assert.equal(mock.calls.length,0);
  }
});

test('only a structured client-side Graph rejection proves failure; 5xx, malformed errors and lost transport ACKs remain uncertain without retry',async()=>{
  const cases=[[()=>Response.json({error:{code:100,message:'private-fixture-error'}},{status:400}),'failed'],[()=>Response.json({error:{code:4}},{status:429}),'failed'],
    [()=>Response.json({error:{code:2}},{status:500}),'uncertain'],[()=>new Response('gateway failed',{status:502}),'uncertain'],[()=>Response.json({error:'unknown'},{status:400}),'uncertain'],
    [()=>{throw new Error('ACK perdido QA');},'uncertain']];
  for(const [response,status] of cases){const mock=provider(call=>call.method==='POST'?response():undefined);assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:mock.fetch}),{status});assert.equal(mock.posts().length,1);}
});

test('group receipts require a WAMID and reject mismatching explicit recipients or groups without inventing acceptance',async()=>{
  const malformed=[()=>Response.json(null),()=>new Response('no-json'),()=>Response.json(receipt({messages:[]})),()=>Response.json(receipt({messages:[{id:'invalid-message'}]})),
    ()=>Response.json(receipt({messages:[{id:'wamid.valid_qa',group_id:'wrong_group_QA'}]})),()=>Response.json(receipt({recipient_id:'wrong_group_QA'})),
    ()=>Response.json(receipt({messages:[{id:'wamid.valid_qa',recipient_id:'wrong_group_QA'}]})),()=>Response.json(receipt({recipient_type:'individual'}))];
  for(const response of malformed){const mock=provider(call=>call.method==='POST'?response():undefined);assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:mock.fetch}),{status:'uncertain'});assert.equal(mock.posts().length,1);}
  const exact=provider(call=>call.method==='POST'?receipt({recipient_id:scope.groupId}):undefined);assert.equal((await sendCrmGroupText(config(),attempt,{fetch:exact.fetch})).status,'accepted');
});

test('network and response-body timeouts are bounded even if fetch ignores abort, and a POST timeout never causes another send',async()=>{
  const never=new Promise(()=>{}),preflight=provider(()=>never),started=Date.now();
  assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:preflight.fetch,timeoutMs:20}),{status:'failed'});assert.equal(preflight.posts().length,0);
  const sending=provider(call=>call.method==='POST'?never:undefined);
  assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:sending.fetch,timeoutMs:40}),{status:'uncertain'});assert.equal(sending.posts().length,1);
  const body=provider(call=>call.method==='POST'?new Response(new ReadableStream({start(){}})):undefined);
  assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:body.fetch,timeoutMs:40}),{status:'uncertain'});assert.equal(body.posts().length,1);
  assert.ok(Date.now()-started<3000);
});

test('oversized provider responses are bounded before parsing and cannot turn a send into a successful receipt',async()=>{
  for(const response of [()=>new Response('{}',{headers:{'content-length':String(256*1024+1)}}),()=>new Response('X'.repeat(256*1024+1))]){
    const mock=provider(call=>call.method==='POST'?response():undefined);assert.deepEqual(await sendCrmGroupText(config(),attempt,{fetch:mock.fetch}),{status:'uncertain'});assert.equal(mock.posts().length,1);
  }
});
