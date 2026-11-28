import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createJiti} from 'jiti';
import {fixture,advisor,admin,auditor,scope,root,templates} from './crm-test-helpers.mjs';

const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createCrmMessaging}=await jiti.import('../lib/crm-messaging.ts');
const {AttentionMetaError}=await jiti.import('../lib/crm-meta.ts');
const {crmSignedText,crmSignatureName,crmSignatureRequestId}=await jiti.import('../lib/crm-signature.ts');
const pdf=Buffer.from('%PDF-1.7\nsignature fixture\n%%EOF\n'),mp3=Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00audio-fixture');
const attachment=(bytes,kind,mimeType,fileName)=>({bytes,kind,mimeType,fileName,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
const document=attachment(pdf,'document','application/pdf','prueba.pdf'),audio=attachment(mp3,'audio','audio/mpeg','prueba.mp3');
const webp=Buffer.alloc(26);webp.write('RIFF',0);webp.writeUInt32LE(18,4);webp.write('WEBPVP8L',8);webp.writeUInt32LE(5,16);webp[20]=0x2f;webp.writeUInt32LE(511|(511<<14),21);
const sticker=attachment(webp,'sticker','image/webp','prueba.webp');
function transport(f,changes={}){
  const calls={text:[],media:[],template:[],uploads:0},definitions=[];
  const adapter={status:()=>({configured:true,canSend:true,cutoverConfirmed:true}),
    async sendText(value,before){await before();calls.text.push(value);return {providerMessageId:`wamid.text_${calls.text.length}`,recipient:value.recipient};},
    async uploadMedia(){calls.uploads++;return {mediaId:'55000000000001'};},
    async sendMedia(value,before){await before();calls.media.push(value);return {providerMessageId:`wamid.media_${calls.media.length}`,recipient:value.recipient};},
    async sendTemplate(value,before){await before();calls.template.push(value);return {providerMessageId:`wamid.template_${calls.template.length}`,recipient:value.recipient};},
    async listManualTemplates(){return definitions;},...changes};
  return {calls,adapter,definitions,service:()=>createCrmMessaging(f.store,adapter,scope)};
}
async function conversation(t){const f=await fixture(t);await f.connect();await f.ingest([f.inbound()]);const c=(await f.list()).conversations[0];await f.act(admin,c.id,'assign',{profileId:advisor.profileId});return {f,c:(await f.store.detail(advisor,c.id)).conversation};}
const intent=(c,values={})=>({requestId:randomUUID(),version:c.version,text:'Respuesta de prueba',...values});

test('author signature is persisted exactly as sent, quoted by ID and frozen across profile rename/retry',async t=>{
  const {f,c}=await conversation(t),wire=transport(f),service=wire.service(),source=(await f.store.detail(advisor,c.id)).messages[0];
  const input=intent(c,{replyToMessageId:source.id,author:'Otro remitente'}),result=await service.send(advisor,c.id,input);
  assert.equal(result.message.text,'Asesor A:\nRespuesta de prueba');assert.equal(result.message.author,'Asesor A');
  assert.equal(wire.calls.text[0].text,result.message.text);assert.equal(wire.calls.text[0].replyToId,'wamid.test_1');
  const [row]=(await f.db.query(`SELECT text,author FROM "CrmMessage" WHERE id=$1`,[result.message.id])).rows;
  assert.deepEqual(row,{text:result.message.text,author:'Asesor A'});
  await f.db.query(`UPDATE "PerfilVendedor" SET nombre='Nombre actualizado' WHERE id=10`);
  const replay=await wire.service().send({...advisor,name:'Nombre actualizado'},c.id,input);
  assert.equal(replay.message.text,result.message.text);assert.equal(replay.message.author,'Asesor A');assert.equal(wire.calls.text.length,1);
  await assert.rejects(service.send(advisor,c.id,{...input,text:'Contenido diferente'}),{code:'IDEMPOTENCY_CONFLICT'});
});

test('signature is one server name line, is not doubled, and final text/caption limits never truncate',async t=>{
  assert.equal(crmSignatureName('  Ana\n María\u202e  '),'Ana María');
  assert.equal(crmSignedText('Ana','Ana:\nHola',4096),'Ana:\nHola');
  assert.throws(()=>crmSignatureName(' '),{code:'INVALID_SIGNATURE_NAME'});
  const {f,c}=await conversation(t),wire=transport(f),service=wire.service(),overhead=advisor.name.length+2;
  await service.send(advisor,c.id,intent(c,{text:'x'.repeat(4096-overhead)}));
  assert.equal(wire.calls.text[0].text.length,4096);
  await assert.rejects(service.send(advisor,c.id,intent(c,{text:'x'.repeat(4097-overhead)})),{code:'SIGNED_TEXT_TOO_LONG'});
  await service.send(advisor,c.id,intent(c,{text:'x'.repeat(1024-overhead),attachment:document}));
  assert.equal(wire.calls.media[0].caption.length,1024);
  await assert.rejects(service.send(advisor,c.id,intent(c,{text:'x'.repeat(1025-overhead),attachment:document})),{code:'SIGNED_TEXT_TOO_LONG'});
  await service.send(advisor,c.id,intent(c,{text:'',attachment:document}));
  assert.equal(wire.calls.media[1].caption,'Asesor A:');
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmReply"`)).rows[0].n,3);
});

test('admin and auditor replies identify their authenticated sender rather than the assigned advisor',async t=>{
  const {f,c}=await conversation(t),wire=transport(f);
  await wire.service().send(admin,c.id,intent(c,{text:'Supervisión'}));
  await wire.service().send(auditor,c.id,intent(c,{text:'Seguimiento'}));
  assert.deepEqual(wire.calls.text.map(row=>row.text),['Administrador de pruebas:\nSupervisión','Auditor de pruebas:\nSeguimiento']);
});

test('audio atomically persists an auxiliary signature and sends it before the durable media',async t=>{
  const {f,c}=await conversation(t),wire=transport(f),original=wire.adapter.sendMedia;
  wire.adapter.sendMedia=async(value,before)=>{
    const replies=(await f.db.query(`SELECT status,fingerprint FROM "CrmReply" ORDER BY fingerprint`)).rows;
    assert.equal(replies.length,2);assert.equal(replies.find(row=>row.fingerprint.startsWith('signature:')).status,'accepted');
    const inbox=await f.list();assert.equal(inbox.metrics.attended,0);assert.equal(inbox.team.find(row=>row.profileId===10).attended,0);
    assert.ok((await f.store.detail(advisor,c.id)).conversation.waitingSince);
    return original(value,before);
  };
  const input=intent(c,{text:'',attachment:audio}),result=await wire.service().send(advisor,c.id,input);
  assert.equal(result.uncertain,false);assert.equal(wire.calls.text[0].text,'Asesor A:\nNota de voz');assert.equal(wire.calls.media.length,1);
  const rows=(await f.db.query(`SELECT * FROM "CrmReply"`)).rows,main=rows.find(row=>row.requestId===input.requestId),header=rows.find(row=>row.fingerprint.startsWith('signature:'));
  assert.equal(main.attachment.signatureRequestId,header.requestId);assert.equal(header.requestId,crmSignatureRequestId(advisor.key,input.requestId));
  assert.equal(wire.calls.media[0].caption,undefined);assert.equal(wire.calls.media[0].mediaId,'55000000000001');
  assert.equal((await f.list()).metrics.attended,1);assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmResponseSample"`)).rows[0].n,1);
  assert.equal(JSON.stringify(result).includes('signatureRequestId'),false);
});

test('lost signature ACK blocks audio; verified callback permits explicit restart without a duplicate header',async t=>{
  const {f,c}=await conversation(t),wire=transport(f);
  wire.adapter.sendText=async(value,before)=>{await before();wire.calls.text.push(value);throw new AttentionMetaError('META_UNAVAILABLE','Sin confirmación',502,true);};
  const input=intent(c,{text:'',attachment:audio}),pending=await wire.service().send(advisor,c.id,input);
  assert.equal(pending.uncertain,true);assert.equal(wire.calls.media.length,0);
  await wire.service().send({...advisor,name:'Nombre nuevo'},c.id,input);assert.equal(wire.calls.text.length,1);
  let status=await wire.service().reply(advisor,c.id,input.requestId);assert.equal(status.canResume,false);assert.equal(status.canCancel,false);
  const [header]=(await f.db.query(`SELECT * FROM "CrmReply" WHERE fingerprint LIKE 'signature:%'`)).rows;
  const main=await f.store.getReply(advisor,c.id,input.requestId);assert.equal(main.leaseToken,null);assert.equal(main.status,'queued');
  await f.ingest([],{statuses:[{id:'wamid.reconciled_signature',requestId:header.id,recipient:c.contactId,timestamp:f.now().toISOString(),status:'sent',errorCodes:[]}]});
  status=await wire.service().reply(advisor,c.id,input.requestId);assert.equal(status.canResume,true);assert.equal(wire.calls.media.length,0);
  assert.equal((await f.list()).metrics.attended,0);assert.ok((await f.store.detail(advisor,c.id)).conversation.waitingSince);
  const restarted=await wire.service().resume({...advisor,name:'Nombre nuevo'},c.id,input.requestId);
  assert.equal(restarted.message.deliveryStatus,'accepted');assert.equal(restarted.message.author,'Asesor A');assert.equal(wire.calls.media.length,1);assert.equal(wire.calls.text.length,1);
  await wire.service().resume(advisor,c.id,input.requestId);assert.equal(wire.calls.media.length,1);
});

test('definite auxiliary failure cancels unsent media; cancellation is durable for both queued records',async t=>{
  const {f,c}=await conversation(t),wire=transport(f);
  wire.adapter.sendText=async(value,before)=>{await before();wire.calls.text.push(value);throw new AttentionMetaError('META_REJECTED','Rechazado',400,false);};
  const input=intent(c,{text:'',attachment:audio}),failed=await wire.service().send(advisor,c.id,input);
  assert.equal(failed.message.deliveryStatus,'failed');assert.equal(wire.calls.media.length,0);assert.equal((await f.list()).metrics.attended,0);
  const second=await f.store.queueReply(advisor,c.id,intent(c,{text:'',attachment:audio}));
  await wire.service().cancel(advisor,c.id,second.requestId);
  const remaining=(await f.db.query(`SELECT count(*)::integer AS n FROM "CrmReply" WHERE status IN ('queued','sending','uncertain')`)).rows[0].n;
  assert.equal(remaining,0);
});

test('session revocation after accepted signature prevents media POST and does not record an attended client',async t=>{
  const {f,c}=await conversation(t),wire=transport(f),upload=wire.adapter.uploadMedia;
  wire.adapter.uploadMedia=async()=>{const receipt=await upload();await f.db.query(`UPDATE "PerfilVendedor" SET "activeSessionKey"='revoked-session' WHERE id=10`);return receipt;};
  const input=intent(c,{text:'',attachment:audio});
  await assert.rejects(wire.service().send(advisor,c.id,input),{status:401});
  assert.equal(wire.calls.text.length,1);assert.equal(wire.calls.media.length,0);assert.equal((await f.list()).metrics.attended,0);
});

test('signature plus media creation rolls back together if the auxiliary insert fails',async t=>{
  const {f,c}=await conversation(t);
  await f.db.exec(`CREATE FUNCTION reject_signature_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.fingerprint LIKE 'signature:%' THEN RAISE EXCEPTION 'fixture rejection'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_signature_fixture BEFORE INSERT ON "CrmReply" FOR EACH ROW EXECUTE FUNCTION reject_signature_fixture();`);
  await assert.rejects(f.store.queueReply(advisor,c.id,intent(c,{text:'',attachment:audio})));
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmReply"`)).rows[0].n,0);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmMessage" WHERE direction='outbound'`)).rows[0].n,0);
});

test('approved advisor slot is server-filled outside 24h and frozen on retry; unsigned templates are blocked',async t=>{
  const {f,c}=await conversation(t),wire=transport(f);
  const signed=templates.readMetaManualTemplate({id:'66000000000001',name:'contacto_firmado',status:'APPROVED',category:'UTILITY',language:'es',parameter_format:'POSITIONAL',components:[{type:'BODY',text:'Hola {{1}}\nAsesor: {{2}}'}]});
  const unsigned=templates.readMetaManualTemplate({id:'66000000000002',name:'contacto_sin_firma',status:'APPROVED',category:'UTILITY',language:'es',parameter_format:'POSITIONAL',components:[{type:'BODY',text:'Hola {{1}}'}]});
  wire.definitions.push(signed,unsigned);f.advance(25*60*60*1000);await f.refreshSessions();
  const catalogue=await wire.service().templates(advisor,c.id),publicSigned=catalogue.templates.find(row=>row.key===signed.key);
  assert.deepEqual(publicSigned.parameters.find(row=>row.key==='body:2'),{key:'body:2',label:'Mensaje · 2',maxLength:1024,autoFill:'advisor',value:'Asesor A'});
  assert.equal(catalogue.templates.find(row=>row.key===unsigned.key).available,false);
  const input={requestId:randomUUID(),version:c.version,templateKey:signed.key,revision:signed.revision,parameters:{'body:1':'Cliente','body:2':'Suplantado'},confirmed:true};
  const result=await wire.service().sendTemplate(advisor,c.id,input);
  assert.equal(result.message.text,'Hola Cliente\nAsesor: Asesor A');assert.equal(wire.calls.template[0].snapshot.parameters['body:2'],'Asesor A');
  await wire.service().sendTemplate({...advisor,name:'Nombre nuevo'},c.id,input);assert.equal(wire.calls.template.length,1);
  await assert.rejects(wire.service().sendTemplate(advisor,c.id,{...input,requestId:randomUUID(),templateKey:unsigned.key,revision:unsigned.revision,parameters:{'body:1':'Cliente'}}),{code:'TEMPLATE_SIGNATURE_REQUIRED'});
  assert.equal(wire.calls.text.length,0);
});

test('legacy unsigned queued outbox is rejected before provider POST',async t=>{
  const {f,c}=await conversation(t),wire=transport(f),queued=await f.store.queueReply(advisor,c.id,intent(c));
  await f.db.query(`UPDATE "CrmReply" SET text='Mensaje previo sin firma' WHERE id=$1`,[queued.id]);
  await assert.rejects(wire.service().resume(advisor,c.id,queued.requestId),{code:'SIGNATURE_REQUIRED'});
  assert.equal(wire.calls.text.length,0);assert.equal((await f.store.getReply(advisor,c.id,queued.requestId)).status,'failed');
});

test('sticker uses the same durable dependency and never invents a provider caption',async t=>{
  const {f,c}=await conversation(t),wire=transport(f);
  const input=intent(c,{text:'',attachment:{...sticker,signatureRequestId:randomUUID()}});
  const result=await wire.service().send(advisor,c.id,input);
  assert.equal(result.message.deliveryStatus,'accepted');assert.equal(wire.calls.text[0].text,'Asesor A:\nSticker');
  assert.equal(wire.calls.media[0].kind,'sticker');assert.equal(wire.calls.media[0].caption,undefined);
  const row=await f.store.getReply(advisor,c.id,input.requestId);assert.equal(row.attachment.signatureRequestId,crmSignatureRequestId(advisor.key,input.requestId));
});

test('cancelling a missing HTTP attempt records a tombstone that blocks its late arrival',async t=>{
  const {f,c}=await conversation(t),wire=transport(f),input=intent(c,{text:'',attachment:audio});
  const missing=await wire.service().reply(advisor,c.id,input.requestId);assert.equal(missing.message,null);assert.equal(missing.canCancel,true);
  assert.deepEqual(await wire.service().cancel(advisor,c.id,input.requestId),{message:null,cancelled:true});
  await assert.rejects(wire.service().send(advisor,c.id,input),{code:'SEND_CANCELLED'});
  const rows=(await f.db.query(`SELECT fingerprint FROM "CrmRequest" WHERE "requestId"=$1`,[input.requestId])).rows;
  assert.match(rows[0].fingerprint,/^[a-f0-9]{64}$/);assert.equal(wire.calls.text.length,0);assert.equal(wire.calls.media.length,0);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmReply"`)).rows[0].n,0);
});

test('24h window and active role are revalidated separately for media after its identification was sent',async t=>{
  for(const mode of ['window','role']){
    const {f,c}=await conversation(t),wire=transport(f),upload=wire.adapter.uploadMedia;
    if(mode==='window'){f.advance((24*60*60-30)*1000);await f.refreshSessions();}
    wire.adapter.uploadMedia=async()=>{const receipt=await upload();if(mode==='window'){f.advance(31000);await f.refreshSessions();}else await f.db.query(`UPDATE "PerfilVendedor" SET tipo='FACTURADOR' WHERE id=10`);return receipt;};
    await assert.rejects(wire.service().send(advisor,c.id,intent(c,{text:'',attachment:audio})),mode==='window'?{code:'WINDOW_CLOSED'}:{status:403});
    assert.equal(wire.calls.text.length,1);assert.equal(wire.calls.media.length,0);
    assert.equal((await f.list()).metrics.attended,0);assert.ok((await f.store.detail(admin,c.id)).conversation.waitingSince);
  }
});

test('approved header signature rejects an authenticated name that exceeds its approved space',async t=>{
  const {f,c}=await conversation(t),wire=transport(f),actor={...advisor,name:'A'.repeat(61)};
  const definition=templates.readMetaManualTemplate({id:'66000000000003',name:'firma_encabezado',status:'APPROVED',category:'UTILITY',language:'es',parameter_format:'POSITIONAL',components:[{type:'HEADER',format:'TEXT',text:'Asesor: {{1}}'},{type:'BODY',text:'Mensaje de seguimiento.'}]});
  wire.definitions.push(definition);
  const catalogue=await wire.service().templates(actor,c.id);assert.equal(catalogue.templates[0].available,false);assert.match(catalogue.templates[0].reason,/nombre.*excede/i);
  await assert.rejects(wire.service().sendTemplate(actor,c.id,{requestId:randomUUID(),version:c.version,templateKey:definition.key,revision:definition.revision,parameters:{},confirmed:true}),{code:'TEMPLATE_SIGNATURE_TOO_LONG'});
  assert.equal(wire.calls.template.length,0);assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmReply"`)).rows[0].n,0);
});

test('roster removal after the audio signature revokes unsent media and preserves the original author',async t=>{
  const {f,c}=await conversation(t),wire=transport(f),upload=wire.adapter.uploadMedia;
  wire.adapter.uploadMedia=async()=>{const receipt=await upload();await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:false});return receipt;};
  const input=intent(c,{text:'',attachment:audio});
  await assert.rejects(wire.service().send(advisor,c.id,input),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  assert.equal(wire.calls.text.length,1);assert.equal(wire.calls.media.length,0);
  const rows=(await f.db.query(`SELECT status,fingerprint,"authorName",text FROM "CrmReply"`)).rows;
  assert.equal(rows.find(row=>!row.fingerprint.startsWith('signature:')).status,'failed');
  assert.equal(rows.find(row=>row.fingerprint.startsWith('signature:')).status,'accepted');
  assert.ok(rows.every(row=>row.authorName==='Asesor A'));
  const current=(await f.store.detail(admin,c.id)).conversation;assert.equal(current.assigneeProfileId,null);assert.equal(current.status,'pending');
  await assert.rejects(wire.service().resume(advisor,c.id,input.requestId),{status:404});assert.equal(wire.calls.media.length,0);
});

test('retired sender cannot repeat an uncertain posted signature; its signed callback keeps history without counting attention',async t=>{
  const {f,c}=await conversation(t),wire=transport(f);
  wire.adapter.sendText=async(value,before)=>{await before();wire.calls.text.push(value);await f.store.setAdvisor(admin,{profileId:advisor.profileId,enabled:false});throw new AttentionMetaError('META_UNAVAILABLE','Sin confirmación',502,true);};
  const input=intent(c,{text:'',attachment:audio});
  await assert.rejects(wire.service().send(advisor,c.id,input),{status:404});
  const [header]=(await f.db.query(`SELECT * FROM "CrmReply" WHERE fingerprint LIKE 'signature:%'`)).rows;
  assert.equal(header.status,'uncertain');assert.equal(wire.calls.text.length,1);assert.equal(wire.calls.media.length,0);
  await assert.rejects(wire.service().send(advisor,c.id,input),{code:'CRM_ADVISOR_NOT_IN_TEAM'});
  const event={id:'wamid.retired_uncertain_header',requestId:header.id,recipient:c.contactId,timestamp:f.now().toISOString(),status:'delivered',errorCodes:[]};
  await f.ingest([],{statuses:[event]});await f.ingest([],{statuses:[event]});
  const detail=await f.store.detail(admin,c.id),record=detail.messages.find(row=>row.id===header.messageId);
  assert.equal(record.author,'Asesor A');assert.equal(record.text,'Asesor A:\nNota de voz');assert.equal(record.deliveryStatus,'delivered');
  assert.equal((await f.list()).metrics.attended,0);assert.equal(wire.calls.text.length,1);assert.equal(wire.calls.media.length,0);
  assert.equal((await f.db.query(`SELECT count(*)::integer AS n FROM "CrmMessage" WHERE wamid=$1`,[event.id])).rows[0].n,1);
});
