import pg from 'pg';
import {pathToFileURL} from 'node:url';
import path from 'node:path';

// This verifier is read-only and can also run against the isolated PostgreSQL
// engine used by tests. Never print connection strings or customer records.
const columns={
  CrmAdvisor:{profileId:'integer',enabled:'boolean',available:'boolean',userId:'integer',sedeId:'integer',sessionKey:'text',lastSeenAt:'timestamp with time zone',updatedAt:'timestamp with time zone'},
  CrmRoundRobin:{id:'integer',lastProfileId:'integer',mode:'text',version:'integer',updatedAt:'timestamp with time zone'},
  CrmConversation:{id:'uuid',scope:'text',phoneNumberId:'text',wabaId:'text',contactId:'text',phone:'text',name:'text',customName:'text',status:'text',stage:'text',assigneeProfileId:'integer',assigneeName:'text',sedeId:'integer',version:'integer',tags:'ARRAY',lastInboundAt:'timestamp with time zone',lastContactAt:'timestamp with time zone',waitingSince:'timestamp with time zone',closedAt:'timestamp with time zone',deletedAt:'timestamp with time zone',createdAt:'timestamp with time zone',updatedAt:'timestamp with time zone'},
  CrmDeletedEvent:{fingerprint:'text',createdAt:'timestamp with time zone'},
  CrmContactAlias:{scope:'text',contactId:'text',conversationId:'uuid'},
  CrmMessage:{id:'uuid',conversationId:'uuid',scope:'text',wamid:'text',direction:'text',text:'text',author:'text',authorProfileId:'integer',sentAt:'timestamp with time zone',createdAt:'timestamp with time zone',deliveryStatus:'text',deliveryAt:'timestamp with time zone',errorCode:'text',replyToWamid:'text',attachment:'jsonb',attachmentBytes:'bytea'},
  CrmNote:{id:'uuid',conversationId:'uuid',text:'text',author:'text',actorKey:'text',createdAt:'timestamp with time zone'},
  CrmTask:{id:'uuid',conversationId:'uuid',title:'text',author:'text',actorKey:'text',dueAt:'timestamp with time zone',completedAt:'timestamp with time zone',createdAt:'timestamp with time zone'},
  CrmQuickReply:{id:'uuid',title:'text',text:'text',approvedBy:'text',approvedAt:'timestamp with time zone',active:'boolean'},
  CrmAudit:{id:'bigint',conversationId:'uuid',actorKey:'text',action:'text',metadata:'jsonb',createdAt:'timestamp with time zone'},
  CrmRequest:{actorKey:'text',requestId:'uuid',fingerprint:'text',resultId:'uuid',createdAt:'timestamp with time zone'},
  CrmReply:{id:'uuid',conversationId:'uuid',requestId:'uuid',actorKey:'text',userId:'integer',profileId:'integer',authorName:'text',fingerprint:'text',conversationVersion:'integer',phoneNumberId:'text',wabaId:'text',contactId:'text',text:'text',attachment:'jsonb',attachmentBytes:'bytea',uploadedMediaId:'text',replyToWamid:'text',template:'jsonb',status:'text',messageId:'uuid',wamid:'text',leaseToken:'uuid',leaseUntil:'timestamp with time zone',sendStartedAt:'timestamp with time zone',acceptedAt:'timestamp with time zone',deliveryAt:'timestamp with time zone',errorCode:'text',attempts:'integer',createdAt:'timestamp with time zone',updatedAt:'timestamp with time zone'},
  CrmResponseSample:{id:'uuid',conversationId:'uuid',outboundMessageId:'uuid',profileId:'integer',seconds:'double precision',createdAt:'timestamp with time zone'},
  CrmGroup:{id:'uuid',wabaId:'text',phoneNumberId:'text',groupId:'text',name:'text',status:'text',statusAt:'timestamp with time zone',lastInboundAt:'timestamp with time zone',createdAt:'timestamp with time zone',updatedAt:'timestamp with time zone'},
  CrmGroupMessage:{id:'uuid',groupRecordId:'uuid',wamid:'text',direction:'text',author:'text',participantId:'text',text:'text',sentAt:'timestamp with time zone',deliveryStatus:'text',deliveryAt:'timestamp with time zone',actorKey:'text',requestId:'uuid',fingerprint:'text',sendStartedAt:'timestamp with time zone',postStartedAt:'timestamp with time zone',createdAt:'timestamp with time zone'},
  CrmReadState:{actorKey:'text',conversationId:'uuid',readSequence:'bigint',updatedAt:'timestamp with time zone'},
};
columns.CrmMessage.readSequence='bigint';
Object.assign(columns.CrmGroupMessage,{attachment:'jsonb',attachmentBytes:'bytea',uploadedMediaId:'text',signatureMessageId:'uuid',auxiliaryFor:'uuid'});
const nullable={CrmAdvisor:['userId','sedeId','sessionKey','lastSeenAt'],CrmConversation:['phone','customName','assigneeProfileId','assigneeName','sedeId','lastInboundAt','lastContactAt','waitingSince','closedAt','deletedAt'],CrmMessage:['wamid','author','authorProfileId','deliveryAt','errorCode','replyToWamid','attachment','attachmentBytes'],CrmTask:['dueAt','completedAt'],CrmAudit:['conversationId'],CrmRequest:['resultId'],CrmReply:['profileId','attachment','attachmentBytes','uploadedMediaId','replyToWamid','template','wamid','leaseToken','leaseUntil','sendStartedAt','acceptedAt','deliveryAt','errorCode']};
nullable.CrmGroup=['statusAt','lastInboundAt'];
nullable.CrmGroupMessage=['wamid','participantId','deliveryAt','actorKey','requestId','fingerprint','sendStartedAt','postStartedAt','attachment','attachmentBytes','uploadedMediaId','signatureMessageId','auxiliaryFor'];
const indexes={
  CrmAdvisor:[[true,['profileId']]],CrmRoundRobin:[[true,['id']]],
  CrmDeletedEvent:[[true,['fingerprint']]],
  CrmConversation:[[true,['id']],[true,['scope','contactId']],[false,['assigneeProfileId','status','lastContactAt','id']],[false,['status','lastContactAt','id']]],
  CrmContactAlias:[[true,['scope','contactId']],[false,['conversationId']]],
  CrmMessage:[[true,['id']],[true,['scope','wamid']],[false,['conversationId','sentAt','id']],[true,['readSequence']],[false,['conversationId','direction','readSequence']]],
  CrmNote:[[true,['id']],[false,['conversationId','createdAt','id']]],CrmTask:[[true,['id']],[false,['conversationId','createdAt','id']]],
  CrmQuickReply:[[true,['id']]],CrmAudit:[[true,['id']],[false,['conversationId','createdAt','id']]],CrmRequest:[[true,['actorKey','requestId']]],
  CrmReply:[[true,['id']],[true,['actorKey','requestId']],[true,['phoneNumberId','wamid']],[true,['messageId']],[false,['conversationId','status']]],
  CrmResponseSample:[[true,['id']],[true,['outboundMessageId']],[false,['profileId','createdAt']]],
  CrmGroup:[[true,['id']],[true,['wabaId','phoneNumberId','groupId']]],
  CrmGroupMessage:[[true,['id']],[true,['groupRecordId','wamid']],[true,['groupRecordId','actorKey','requestId']],[false,['groupRecordId','sentAt','id']]],
  CrmReadState:[[true,['actorKey','conversationId']],[false,['conversationId']]],
};
const checks={
  CrmRoundRobin:['CHECK (id=1)',"CHECK (mode=ANY (ARRAY['manual','automatic']))",'CHECK (version>0)'],
  CrmDeletedEvent:["CHECK (fingerprint ~ '^[a-f0-9]{64}$')"],
  CrmConversation:["CHECK (status = ANY (ARRAY['pending','open','closed']))","CHECK (stage = ANY (ARRAY['nuevo_cliente','en_atencion','en_estudio_credito','credito_aprobado','venta_realizada','seguimiento_pendiente','venta_no_concretada']))",'CHECK (version>0)','CHECK ((assigneeProfileId IS NULL)=(assigneeName IS NULL))',"CHECK (status<>'open' OR assigneeProfileId IS NOT NULL)"],
  CrmMessage:["CHECK (direction=ANY (ARRAY['inbound','outbound']))","CHECK (deliveryStatus=ANY (ARRAY['queued','sending','accepted','sent','delivered','read','failed','uncertain']))"],
  CrmReply:["CHECK (status=ANY (ARRAY['queued','sending','accepted','sent','delivered','read','failed','uncertain']))",'CHECK (attempts>=0)'],CrmResponseSample:['CHECK (seconds>=0)'],
  CrmGroup:["CHECK (status=ANY (ARRAY['active','suspended','deleted']))"],
  CrmGroupMessage:["CHECK (direction=ANY (ARRAY['inbound','outbound']))","CHECK (deliveryStatus=ANY (ARRAY['queued','sending','accepted','sent','delivered','read','failed','uncertain']))","CHECK (fingerprint IS NULL OR fingerprint ~ '^[a-f0-9]{64}$')","CHECK ((direction='inbound' AND participantId IS NOT NULL AND actorKey IS NULL AND requestId IS NULL AND fingerprint IS NULL AND sendStartedAt IS NULL AND postStartedAt IS NULL) OR (direction='outbound' AND participantId IS NULL AND actorKey IS NOT NULL AND requestId IS NOT NULL AND fingerprint IS NOT NULL AND sendStartedAt IS NOT NULL))"],
  CrmReadState:['CHECK (readSequence>=0)'],
};
const foreignKeys={CrmAdvisor:[['profileId','PerfilVendedor','id'],['userId','Usuario','id'],['sedeId','Sede','id']],CrmConversation:[['assigneeProfileId','PerfilVendedor','id'],['sedeId','Sede','id']],CrmContactAlias:[['conversationId','CrmConversation','id']],CrmMessage:[['conversationId','CrmConversation','id'],['authorProfileId','PerfilVendedor','id']],CrmNote:[['conversationId','CrmConversation','id']],CrmTask:[['conversationId','CrmConversation','id']],CrmAudit:[['conversationId','CrmConversation','id']],CrmReply:[['conversationId','CrmConversation','id'],['messageId','CrmMessage','id']],CrmResponseSample:[['conversationId','CrmConversation','id'],['outboundMessageId','CrmMessage','id'],['profileId','PerfilVendedor','id']]};
foreignKeys.CrmGroupMessage=[['groupRecordId','CrmGroup','id'],['signatureMessageId','CrmGroupMessage','id',' DEFERRABLE INITIALLY DEFERRED'],['auxiliaryFor','CrmGroupMessage','id',' DEFERRABLE INITIALLY DEFERRED']];
foreignKeys.CrmReadState=[['conversationId','CrmConversation','id']];
const normalize=v=>v.replace(/::(?:text|double precision|integer)\b/g,'').replace(/[\s"()]/g,'');
export async function verifyCrmSchema(client){
  for(const [table,expected] of Object.entries(columns)){
    const rows=(await client.query(`SELECT column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`,[table])).rows;
    for(const [name,type] of Object.entries(expected)){const actual=rows.find(r=>r.column_name===name);if(!actual||actual.data_type!==type||(actual.is_nullable==='YES')!==Boolean(nullable[table]?.includes(name)))throw new Error(`Columna CRM ausente o incompatible: ${table}.${name}`);}
    const actualIndexes=(await client.query(`SELECT i.indisunique AS unique,array_agg(a.attname::text ORDER BY k.position) AS columns FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum,position) JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.attnum WHERE n.nspname='public' AND t.relname=$1 AND i.indisvalid AND i.indisready AND i.indpred IS NULL GROUP BY i.indexrelid,i.indisunique`,[table])).rows;
    for(const [unique,names] of indexes[table])if(!actualIndexes.some(i=>i.unique===unique&&JSON.stringify(i.columns)===JSON.stringify(names)))throw new Error(`Índice CRM ausente o incompatible: ${table}(${names.join(',')})`);
    const constraints=(await client.query(`SELECT c.contype,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname=$1 AND c.convalidated`,[table])).rows;
    for(const expectedCheck of checks[table]||[])if(!constraints.some(c=>c.contype==='c'&&normalize(c.definition)===normalize(expectedCheck)))throw new Error(`Restricción CRM ausente o incompatible: ${table}`);
    for(const [column,target,targetColumn,deferred=''] of foreignKeys[table]||[]){const expectedFk=`FOREIGN KEY (${column}) REFERENCES ${target}(${targetColumn}) ON DELETE RESTRICT${deferred}`;if(!constraints.some(c=>c.contype==='f'&&normalize(c.definition)===normalize(expectedFk)))throw new Error(`Relación CRM ausente o incompatible: ${table}.${column}`);}
  }
  const [readSequence]=(await client.query(`SELECT column_default,pg_get_serial_sequence('"CrmMessage"','readSequence') AS sequence FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmMessage' AND column_name='readSequence'`)).rows;
  if(!readSequence?.column_default?.includes('"CrmMessage_readSequence_seq"')||readSequence.sequence!=='public."CrmMessage_readSequence_seq"')throw new Error('Secuencia de lectura CRM ausente o incompatible.');
  const triggers=(await client.query(`SELECT t.tgname,c.relname,t.tgtype,pg_get_triggerdef(t.oid) AS definition,pg_get_functiondef(t.tgfoid) AS function FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgname IN ('conectamos_crm_conversation_change','conectamos_crm_message_change','conectamos_crm_team_change')`)).rows;
  for(const [name,table] of [['conectamos_crm_conversation_change','CrmConversation'],['conectamos_crm_message_change','CrmMessage'],['conectamos_crm_team_change','CrmAdvisor']]){
    const trigger=triggers.find(t=>t.tgname===name&&t.relname===table);
    if(!trigger||Number(trigger.tgtype)!==21)throw new Error(`Trigger CRM ausente o incompatible: ${name}`);
    if(table==='CrmMessage'?!trigger.function.includes('"CrmConversation"'):!trigger.function.includes("pg_notify('conectamos_crm_changes'"))throw new Error(`Función de notificación CRM incompatible: ${name}`);
  }
  const state=(await client.query(`SELECT "lastProfileId" FROM "CrmRoundRobin" WHERE id=1`)).rows;if(state.length!==1)throw new Error('Falta el cursor persistente Round Robin.');
  const immutable=(await client.query(`SELECT t.tgtype,pg_get_functiondef(t.tgfoid) AS function FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='CrmAudit' AND t.tgname='conectamos_crm_audit_immutable' AND t.tgenabled='O'`)).rows[0];
  if(!immutable||Number(immutable.tgtype)!==27||!immutable.function.includes('RAISE EXCEPTION'))throw new Error('Falta la protección inmutable de auditoría CRM.');
  return {tables:Object.keys(columns).length,triggers:triggers.length};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  if(!process.env.DATABASE_URL)throw new Error('Falta DATABASE_URL de CONECTAMOS para verificar el CRM.');
  const client=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:10000,statement_timeout:15000});
  try{await client.connect();const result=await verifyCrmSchema(client);console.log(`CRM CONECTAMOS: ${result.tables} tablas y ${result.triggers} triggers verificados.`);}
  catch{console.error('No fue posible verificar el esquema CRM de CONECTAMOS. Revisa la conexión y aplica la migración revisada antes de activar esta versión.');process.exitCode=1;}
  finally{await client.end().catch(()=>{});}
}
