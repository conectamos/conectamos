import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHmac, createHash } from "node:crypto";
import ts from "typescript";

// Isolated provider fixtures exercise real adapter behavior, without network or account data.
const nativeRequire = createRequire(import.meta.url), cache = new Map();
function load(name) {
  if (cache.has(name)) return cache.get(name);
  const exports = {}; cache.set(name, exports);
  const code = ts.transpileModule(readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "exports", "console", code)(id => id === "server-only" || id === "@/lib/auth" || id === "@/lib/access-control" ? {} : (id.startsWith("./crm-") || id.startsWith("./flow-fixture")) ? load(id.slice(2)) : nativeRequire(id), exports, {warn() {}, error() {}});
  return exports;
}
const { createMetaAttentionAdapter, getMetaAttentionScope, validateMetaAttentionMedia } = load("crm-meta");
const instant = Date.parse("2026-11-28T15:00:00Z");
const config = {
  CRM_WHATSAPP_ACCESS_TOKEN: "isolated-provider-token", CRM_WHATSAPP_APP_SECRET: "isolated-signing-secret", CRM_WHATSAPP_VERIFY_TOKEN: "isolated-verify-token",
  CRM_WHATSAPP_PHONE_NUMBER_ID: "100000000001", CRM_WHATSAPP_BUSINESS_ACCOUNT_ID: "200000000002", CRM_WHATSAPP_DISPLAY_PHONE: "+12025550100",
  CRM_WHATSAPP_GRAPH_API_VERSION: "v25.0", CRM_WHATSAPP_SEND_ENABLED: "true", CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED: "true",
};
const receipt = "wamid.ISOLATED_FIXTURE", customer = "12025550101";
const input = { recipient: customer, attemptId: "00000000-0000-4000-8000-000000000001", cutoverConfirmed: true, lastInboundAt: new Date(instant-60_000).toISOString(), text: "Mensaje de prueba aislada" };
const json = (body,status=200) => new Response(JSON.stringify(body), {status,headers:{"content-type":"application/json"}});
function transport(override) {
  const calls=[];
  return {calls,fetch:async(url,init)=>{
    url=new URL(url);calls.push({url,init});
    assert.equal(init.redirect,"error");assert.equal(init.cache,"no-store");
    assert.equal(init.headers.Authorization,`Bearer ${config.CRM_WHATSAPP_ACCESS_TOKEN}`);
    assert.equal(url.searchParams.has("access_token"),false);
    const replaced=await override?.(url,init,calls);if(replaced)return replaced;
    assert.equal(url.origin,"https://graph.facebook.com");
    if(url.pathname.endsWith(`/${config.CRM_WHATSAPP_PHONE_NUMBER_ID}`))return json({id:config.CRM_WHATSAPP_PHONE_NUMBER_ID,display_phone_number:config.CRM_WHATSAPP_DISPLAY_PHONE});
    if(url.pathname.endsWith("/phone_numbers"))return json({data:[{id:config.CRM_WHATSAPP_PHONE_NUMBER_ID,display_phone_number:config.CRM_WHATSAPP_DISPLAY_PHONE}]});
    if(url.pathname.endsWith("/messages"))return json({messaging_product:"whatsapp",contacts:[{wa_id:customer,input:customer}],messages:[{id:receipt}]});
    throw new Error("Unexpected provider request");
  }};
}
function adapter(options={}) {return createMetaAttentionAdapter({env:{...config},now:()=>instant,fetch:async()=>{throw new Error("Unexpected network");},...options});}
function event(messages=[{id:receipt,from:customer,timestamp:String(instant/1000-30),type:"text",text:{body:"Mensaje entrante"}}]) {
  return {object:"whatsapp_business_account",entry:[{id:config.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID,changes:[{field:"messages",value:{messaging_product:"whatsapp",metadata:{phone_number_id:config.CRM_WHATSAPP_PHONE_NUMBER_ID},contacts:[{wa_id:customer,profile:{name:"Contacto de prueba"}}],messages}}]}]};
}
function signed(body) {const bytes=Buffer.from(typeof body==="string"?body:JSON.stringify(body));return [bytes,`sha256=${createHmac("sha256",config.CRM_WHATSAPP_APP_SECRET).update(bytes).digest("hex")}`];}

test("isolated configuration never falls back to generic WhatsApp or FINSERPAY settings",()=>{
  assert.equal(getMetaAttentionScope({WHATSAPP_PHONE_NUMBER_ID:config.CRM_WHATSAPP_PHONE_NUMBER_ID}),null);
  const missing=adapter({env:{WHATSAPP_ACCESS_TOKEN:"foreign",WHATSAPP_ATTENTION_ACCESS_TOKEN:"foreign"}}).status();
  assert.equal(missing.configured,false);assert.equal(missing.canSend,false);assert.ok(missing.missing.includes("CRM_WHATSAPP_DISPLAY_PHONE"));
  assert.equal(adapter().status().canSend,true);
  assert.equal(getMetaAttentionScope({...config,CRM_WHATSAPP_DISPLAY_PHONE:"invalid"}),null);
});
test("webhook challenge requires dedicated secret and rejects duplicate parameters",()=>{
  const good=new URLSearchParams({"hub.mode":"subscribe","hub.verify_token":config.CRM_WHATSAPP_VERIFY_TOKEN,"hub.challenge":"12345"});
  assert.equal(adapter().verifyWebhookChallenge(good),"12345");
  good.append("hub.challenge","12345");assert.throws(()=>adapter().verifyWebhookChallenge(good),{code:"INVALID_CHALLENGE"});
});
test("HMAC is checked on original bytes before JSON parsing",()=>{
  const a=adapter(),[bytes,signature]=signed(event());assert.equal(a.parseWebhook(bytes,signature).messages.length,1);
  assert.throws(()=>a.parseWebhook(Buffer.concat([bytes,Buffer.from(" ")]),signature),{code:"INVALID_SIGNATURE"});
  assert.throws(()=>a.parseWebhook(Buffer.from("not json"),signature),{code:"INVALID_SIGNATURE"});
  assert.throws(()=>a.parseWebhook(...signed("not json")),{code:"INVALID_WEBHOOK"});
});
test("signed foreign company or line events are ignored",()=>{
  const body=event();body.entry[0].id="999999999999";assert.equal(adapter().parseWebhook(...signed(body)).messages.length,0);
  body.entry[0].id=config.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID;body.entry[0].changes[0].value.metadata.phone_number_id="999999999999";
  assert.equal(adapter().parseWebhook(...signed(body)).messages.length,0);
});
test("opaque Meta identities do not become invented customer phone numbers",()=>{
  const body=event([{id:receipt,from_user_id:"CO.Fixture123",timestamp:String(instant/1000-30),type:"text",text:{body:"Consulta"}}]);
  body.entry[0].changes[0].value.contacts=[{user_id:"CO.Fixture123",profile:{name:"Perfil",username:"fixture"}}];
  const [message]=adapter().parseWebhook(...signed(body)).messages;assert.equal(message.from,"CO.Fixture123");assert.equal(message.phone,null);assert.equal(message.username,"fixture");
});
test("business app echoes are outgoing and cannot impersonate this business line",()=>{
  const body=event([]),change=body.entry[0].changes[0];change.field="smb_message_echoes";change.value.message_echoes=[{id:receipt,from:config.CRM_WHATSAPP_DISPLAY_PHONE.slice(1),to:customer,timestamp:String(instant/1000-30),type:"text",text:{body:"Respuesta"}}];
  const result=adapter().parseWebhook(...signed(body));assert.equal(result.messages.length,0);assert.equal(result.echoes.length,1);
  change.value.message_echoes[0].from=customer;assert.equal(adapter().parseWebhook(...signed(body)).echoes.length,0);
});
test("fixture native replies and interactive echoes do not become CRM content; protected link echoes are redacted",()=>{
  const token="A".repeat(43),url=`https://finserpay.com/precalificacion/movil-ai/flow-fixture#${token}`;
  const native={id:"wamid.NATIVE_FIXTURE",from:customer,timestamp:String(instant/1000-20),type:"interactive",context:{id:receipt},
    interactive:{type:"nfm_reply",nfm_reply:{name:"flow",body:"Sent",response_json:JSON.stringify({status:"received",flow_token:token})}}};
  const ordinary={id:"wamid.ORDINARY_TEXT",from:customer,timestamp:String(instant/1000-10),type:"text",text:{body:"Consulta ordinaria"}};
  const body=event([native,ordinary]);
  const echoBase={from:config.CRM_WHATSAPP_DISPLAY_PHONE.slice(1),to:customer,timestamp:String(instant/1000-15)};
  body.entry[0].changes.push({field:"smb_message_echoes",value:{messaging_product:"whatsapp",metadata:{phone_number_id:config.CRM_WHATSAPP_PHONE_NUMBER_ID},
    message_echoes:[{...echoBase,id:receipt,type:"interactive",interactive:{type:"flow",body:{text:"Prueba"}}},
      {...echoBase,id:"wamid.PROTECTED_LINK",type:"text",text:{body:`Completa el formulario: ${url}`}}]}});
  const result=adapter().parseWebhook(...signed(body));
  assert.deepEqual(result.messages.map(m=>({id:m.id,text:m.text})),[{id:ordinary.id,text:ordinary.text.body}]);
  assert.deepEqual(result.echoes.map(m=>({id:m.id,text:m.text})),[{id:"wamid.PROTECTED_LINK",text:"Completa el formulario: [Formulario protegido de prueba]"}]);
  assert.equal(JSON.stringify(result).includes(token),false);
});
test("Graph verification requires exact number and membership of own WABA",async()=>{
  const mock=transport((url)=>url.pathname.endsWith("/phone_numbers")?json({data:[]}):undefined);
  await assert.rejects(adapter({fetch:mock.fetch}).verifyConnection(),{code:"META_SCOPE_MISMATCH"});
});
test("send validates closed service window before network",async()=>{
  await assert.rejects(adapter().sendText({...input,lastInboundAt:new Date(instant-24*3600_000).toISOString()},async()=>{}),{code:"SERVICE_WINDOW_CLOSED"});
  await assert.rejects(adapter({env:{...config,CRM_WHATSAPP_SEND_ENABLED:"false"}}).sendText(input,async()=>{}),{code:"META_SEND_DISABLED"});
});
test("dedicated financial challenge sends exact native buttons once after the normal provider preflight",async()=>{
  const interactive={type:"button",body:{text:"LAB: decisión de prueba."},action:{buttons:[
    {type:"reply",reply:{id:"fin-auth-yes:"+"1".repeat(32),title:"SÍ AUTORIZO"}},
    {type:"reply",reply:{id:"fin-auth-no:"+"2".repeat(32),title:"NO AUTORIZO"}},
  ]}};
  let preflight=false;
  const mock=transport((url,init)=>{if(url.pathname.endsWith("/messages")){assert.equal(preflight,true);
    assert.equal(JSON.parse(init.body).type,"interactive");assert.deepEqual(JSON.parse(init.body).interactive,interactive);}});
  const a=adapter({fetch:mock.fetch});
  const changed=structuredClone(interactive);changed.action.buttons[0].reply.title="Autorizar";
  await assert.rejects(a.sendFinancialConsent({...input,interactive:changed},async()=>{}),{code:"INVALID_FINANCIAL_CHALLENGE"});
  assert.equal(mock.calls.length,0);
  const sent=await a.sendFinancialConsent({...input,interactive},async()=>{preflight=true;});
  assert.equal(sent.providerMessageId,receipt);assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,1);
  await assert.rejects(a.sendFinancialConsent({...input,interactive},async()=>{throw new Error("LAB revoked");}),/LAB revoked/);
  assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,1);
});
test("authorized send posts once, preserves reply context and checks authorization immediately before POST",async()=>{
  let authorized=false;const mock=transport((url)=>{if(url.pathname.endsWith("/messages"))assert.equal(authorized,true);});
  const sent=await adapter({fetch:mock.fetch}).sendText({...input,replyToId:"wamid.SOURCE_FIXTURE"},async()=>{authorized=true;});
  assert.equal(sent.providerMessageId,receipt);const posts=mock.calls.filter(c=>c.init.method==="POST");assert.equal(posts.length,1);
  assert.deepEqual(JSON.parse(posts[0].init.body).context,{message_id:"wamid.SOURCE_FIXTURE"});
});
test("revoked authorization blocks POST even after successful provider verification",async()=>{
  const mock=transport();await assert.rejects(adapter({fetch:mock.fetch}).sendText(input,async()=>{throw Object.assign(new Error("revoked"),{status:403});}),{status:403});
  assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,0);
});
test("ambiguous send transport is uncertain and never retried",async()=>{
  const mock=transport(url=>{if(url.pathname.endsWith("/messages"))throw new TypeError("connection lost");});
  await assert.rejects(adapter({fetch:mock.fetch}).sendText(input,async()=>{}),error=>error.code==="META_UNAVAILABLE"&&error.uncertain===true);
  assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,1);
});
test("structured Graph rejection is definitive and does not leak provider text",async()=>{
  const mock=transport(url=>url.pathname.endsWith("/messages")?json({error:{code:131047,message:"private provider content"}},400):undefined);
  await assert.rejects(adapter({fetch:mock.fetch}).sendText(input,async()=>{}),error=>error.code==="META_HTTP_ERROR"&&!error.uncertain&&!error.message.includes("private"));
});
test("only GET retries a transient provider response",async()=>{
  let attempt=0;const mock=transport(url=>url.pathname.endsWith(`/${config.CRM_WHATSAPP_PHONE_NUMBER_ID}`)&&++attempt===1?json({error:{code:2}},503):undefined);
  await adapter({fetch:mock.fetch}).verifyConnection();assert.equal(attempt,2);assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,0);
});
test("recent verified identity survives a WABA quota response and backs off without skipping send authorization",async()=>{
  let current=instant,throttled=false,authorized=0;
  const mock=transport((url,init)=>init.method==="GET"&&throttled
    ?new Response(JSON.stringify({error:{code:80008,message:"private quota diagnostics"}}),{status:400,headers:{"Retry-After":"120"}})
    :undefined);
  const a=adapter({fetch:mock.fetch,now:()=>current}),reads=()=>mock.calls.filter(c=>c.init.method==="GET").length;
  const send=()=>a.sendText(input,async()=>{authorized++;});
  await a.verifyConnection();
  current+=299_999;await a.verifyConnection();assert.equal(reads(),2);
  current++;throttled=true;
  await Promise.all([a.verifyConnection(),a.verifyConnection(),send()]);
  assert.equal(reads(),4);assert.equal(authorized,1);
  current+=119_999;assert.equal((await send()).providerMessageId,receipt);
  assert.equal(reads(),4);assert.equal(authorized,2);
  current++;
  await send();assert.equal(reads(),6);assert.equal(authorized,3);
  current=instant+900_000;
  await assert.rejects(send(),error=>error.code==="META_ACCOUNT_RATE_LIMIT"&&!error.message.includes("private"));
  assert.equal(authorized,3);assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,3);
});
test("cold, wrong-scope and permanently denied verification never use a WABA quota fallback",async()=>{
  for(const denial of ["cold","wrong-phone","wrong-membership","permission"]){
    let current=instant,degraded=denial==="cold";
    const mock=transport(url=>{
      if(!degraded)return;
      const membership=url.pathname.endsWith("/phone_numbers");
      if(denial==="wrong-phone"&&!membership)return json({id:config.CRM_WHATSAPP_PHONE_NUMBER_ID,display_phone_number:"+12025550199"});
      if(denial==="wrong-membership"&&membership)return json({data:[]});
      if(denial==="permission"&&membership)return json({error:{code:190}},400);
      return json({error:{code:80008}},400);
    });
    const a=adapter({fetch:mock.fetch,now:()=>current});
    if(!degraded)await a.verifyConnection();
    if(denial==="cold")await assert.rejects(a.verifyConnection(),{code:"META_ACCOUNT_RATE_LIMIT"});
    current+=300_000;degraded=true;
    const expected=denial==="cold"?"META_ACCOUNT_RATE_LIMIT":denial==="permission"?"META_PERMISSION_REQUIRED":"META_SCOPE_MISMATCH";
    await assert.rejects(a.sendText(input,async()=>assert.fail("beforeSend reached without verified identity")),{code:expected});
    assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,0);
  }
});
test("verification never falls back for an invalid TLS certificate or switched private config",async()=>{
  let current=instant,failure=false;
  const env={...config};
  const mock=transport(url=>{
    if(failure&&url.pathname.endsWith("/phone_numbers"))throw Object.assign(new TypeError("invalid TLS"),{cause:{code:"CERT_HAS_EXPIRED"}});
    if(url.pathname.endsWith("/300000000020/phone_numbers"))return json({error:{code:80008}},400);
  });
  const a=adapter({env,fetch:mock.fetch,now:()=>current});
  await a.verifyConnection();
  env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID="300000000020";
  await assert.rejects(a.verifyConnection(),{code:"META_ACCOUNT_RATE_LIMIT"});
  env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID=config.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID;
  current+=300_000;failure=true;
  await assert.rejects(a.verifyConnection(),{code:"META_UNAVAILABLE"});
});
test("a known temporary network failure reuses a verified line but never authorizes a cold cache",async()=>{
  let current=instant,disconnected=false;
  const mock=transport((url,init)=>{
    if(disconnected&&init.method==="GET")throw Object.assign(new TypeError("provider reset"),{cause:{code:"ECONNRESET"}});
  });
  const options={fetch:mock.fetch,now:()=>current,timeoutMs:100};
  const warmed=adapter(options);
  await warmed.verifyConnection();
  current+=300_000;disconnected=true;
  assert.equal((await warmed.sendText(input,async()=>{})).providerMessageId,receipt);
  await assert.rejects(adapter(options).sendText(input,async()=>{}),{code:"META_TEMPORARILY_UNAVAILABLE"});
  assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,1);
});
test("a provider permission rejection invalidates an otherwise recent cached identity",async()=>{
  let revoked=false;
  const mock=transport((url,init)=>{
    if(init.method==="POST")return json({error:{code:190}},400);
    if(revoked)return json({error:{code:80008}},400);
  });
  const a=adapter({fetch:mock.fetch});
  await a.verifyConnection();
  await assert.rejects(a.sendText(input,async()=>{}),{code:"META_PERMISSION_REQUIRED",uncertain:false});
  revoked=true;
  await assert.rejects(a.sendText(input,async()=>assert.fail("stale proof was used")), {code:"META_ACCOUNT_RATE_LIMIT"});
  assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,1);
});
test("send rejection and authorization changes do not retry a provider POST",async()=>{
  const env={...config};let limited=true;
  const mock=transport((url,init)=>init.method==="POST"&&limited?json({error:{code:80008}},400):undefined);
  const a=adapter({env,fetch:mock.fetch});
  await assert.rejects(a.sendText(input,async()=>{}),error=>error.code==="META_ACCOUNT_RATE_LIMIT"&&!error.uncertain);
  limited=false;
  await assert.rejects(a.sendText(input,async()=>{env.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID="300000000020";}),{code:"META_SCOPE_CONFIG"});
  assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,1);
});
test("media requires actual file signatures, allowed MIME, matching extension and bounded size",()=>{
  const pdf=Buffer.from("%PDF-1.7\nfixture\n%%EOF\n");assert.equal(validateMetaAttentionMedia({bytes:pdf,mimeType:"application/pdf",fileName:"prueba.pdf"}).kind,"document");
  assert.throws(()=>validateMetaAttentionMedia({bytes:Buffer.from("<script>evil</script>"),mimeType:"application/pdf",fileName:"prueba.pdf"}),{code:"INVALID_MEDIA_CONTENT"});
  assert.throws(()=>validateMetaAttentionMedia({bytes:pdf,mimeType:"application/pdf",fileName:"prueba.html"}),{code:"INVALID_MEDIA_NAME"});
  assert.throws(()=>validateMetaAttentionMedia({bytes:pdf,mimeType:"text/html"}),{code:"UNSUPPORTED_MEDIA"});
  assert.throws(()=>validateMetaAttentionMedia({bytes:Buffer.alloc(5*1024*1024+1),mimeType:"image/png"}),{code:"MEDIA_TOO_LARGE"});
});
test("media downloads refuse arbitrary URL before sending token to a third party",async()=>{
  const mock=transport(url=>url.pathname.endsWith("/300000000003")?json({id:"300000000003",mime_type:"application/pdf",file_size:25,url:"https://untrusted.example.test/steal"}):undefined);
  await assert.rejects(adapter({fetch:mock.fetch}).downloadMedia({mediaId:"300000000003"}),{code:"INVALID_MEDIA_URL"});assert.equal(mock.calls.length,1);
});
test("media downloads verify checksum, MIME and support bounded browser ranges",async()=>{
  const pdf=Buffer.from("%PDF-1.7\nfixture\n%%EOF\n");const mock=transport(url=>{
    if(url.pathname.endsWith("/300000000003"))return json({id:"300000000003",mime_type:"application/pdf",file_size:pdf.length,sha256:createHash("sha256").update(pdf).digest("hex"),url:"https://lookaside.fbsbx.com/whatsapp_business/attachments/fixture"});
    if(url.hostname==="lookaside.fbsbx.com")return new Response(pdf,{headers:{"content-type":"application/pdf"}});
  });
  const result=await adapter({fetch:mock.fetch}).downloadMedia({mediaId:"300000000003",range:"bytes=0-3"});assert.equal(result.status,206);assert.equal(Buffer.from(result.bytes).toString(),"%PDF");assert.equal(result.totalBytes,pdf.length);
});
test("changing display phone invalidates cached identity for the same token and WABA",async()=>{
  const env={...config},mock=transport(),a=adapter({env,fetch:mock.fetch});await a.verifyConnection();env.CRM_WHATSAPP_DISPLAY_PHONE="+12025550109";
  await assert.rejects(a.verifyConnection(),{code:"META_SCOPE_MISMATCH"});
});


const {readMetaManualTemplate,compileMetaTemplate,publicMetaTemplate,parseCrmTemplateIntent}=load("crm-meta-templates");
const definitionRaw={id:"400000000004",name:"contacto_comercial",status:"APPROVED",category:"MARKETING",language:"es",parameter_format:"POSITIONAL",components:[{type:"BODY",text:"Hola {{1}}, tu asesor está disponible."},{type:"BUTTONS",buttons:[{type:"QUICK_REPLY",text:"Continuar"}]}]};
test("approved commercial template is compiled from exact parameters and hides provider identity",()=>{
 const definition=readMetaManualTemplate(definitionRaw);assert.equal(definition.available,true);
 const compiled=compileMetaTemplate({definition,parameters:{"body:1":"Persona de prueba"}});assert.match(compiled.text,/Persona de prueba/);assert.equal(compiled.template.name,"contacto_comercial");
 assert.equal("providerId" in publicMetaTemplate(definition),false);
 assert.throws(()=>compileMetaTemplate({definition,parameters:{"body:1":"Persona","body:2":"extra"}}));
 assert.throws(()=>compileMetaTemplate({definition,parameters:{"body:1":"Valor {{2}}"}}));
});
test("authentication, named and multimedia templates remain explicitly unavailable",()=>{
 assert.equal(readMetaManualTemplate({...definitionRaw,category:"AUTHENTICATION"}).available,false);
 assert.equal(readMetaManualTemplate({...definitionRaw,parameter_format:"NAMED"}).available,false);
 assert.equal(readMetaManualTemplate({...definitionRaw,components:[{type:"BODY",text:"Hola"},{type:"HEADER",format:"IMAGE"}]}).available,false);
 assert.equal(readMetaManualTemplate({...definitionRaw,status:"PENDING"}),null);
});
test("commercial template intents require explicit confirmation and disallow financial injection",()=>{
 const template=readMetaManualTemplate(definitionRaw),intent={requestId:input.attemptId,version:1,templateKey:template.key,revision:template.revision,parameters:{"body:1":"Cliente"},confirmed:true};
 assert.equal(parseCrmTemplateIntent(intent).confirmed,true);
 assert.throws(()=>parseCrmTemplateIntent({...intent,confirmed:false}));assert.throws(()=>parseCrmTemplateIntent({...intent,creditId:123}));
});
test("approved template can send without an open text window after fresh catalogue and authorization checks",async()=>{
 let checked=false;const mock=transport(url=>{
  if(url.pathname.endsWith("/message_templates"))return json({data:[definitionRaw]});
  if(url.pathname.endsWith("/messages"))assert.equal(checked,true);
 });
 const definition=readMetaManualTemplate(definitionRaw);const sent=await adapter({fetch:mock.fetch}).sendTemplate({...input,snapshot:{definition,parameters:{"body:1":"Cliente"}}},async()=>{checked=true;});
 assert.equal(sent.providerMessageId,receipt);const post=mock.calls.find(c=>c.init.method==="POST");assert.equal(JSON.parse(post.init.body).type,"template");
});
test("changed template revision is rejected before POST",async()=>{
 const mock=transport(url=>url.pathname.endsWith("/message_templates")?json({data:[{...definitionRaw,components:[{type:"BODY",text:"Texto modificado {{1}}"}]}]}):undefined),definition=readMetaManualTemplate(definitionRaw);
 await assert.rejects(adapter({fetch:mock.fetch}).sendTemplate({...input,snapshot:{definition,parameters:{"body:1":"Cliente"}}},async()=>{}),{code:"TEMPLATE_CHANGED"});assert.equal(mock.calls.filter(c=>c.init.method==="POST").length,0);
});
test("media range still checks complete bytes against original durable message hash",async()=>{
 const pdf=Buffer.from("%PDF-1.7\nfixture\n%%EOF\n");const mock=transport(url=>{
  if(url.pathname.endsWith("/300000000003"))return json({id:"300000000003",mime_type:"application/pdf",file_size:pdf.length,sha256:createHash("sha256").update(pdf).digest("hex"),url:"https://lookaside.fbsbx.com/whatsapp_business/attachments/fixture"});
  if(url.hostname==="lookaside.fbsbx.com")return new Response(pdf,{headers:{"content-type":"application/pdf"}});
 });
 await assert.rejects(adapter({fetch:mock.fetch}).downloadMedia({mediaId:"300000000003",range:"bytes=0-3",expectedSha256:"0".repeat(64)}),{code:"INVALID_MEDIA_HASH"});
});
const readEncryptionEnv={...config,CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_ENABLED:"true",CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_READ_APPROVED:"true",
 CRM_WHATSAPP_FLOW_FIXTURE_ENCRYPTION_PHONE_NUMBER_ID:config.CRM_WHATSAPP_PHONE_NUMBER_ID,
 CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_WABA_ID:config.CRM_WHATSAPP_BUSINESS_ACCOUNT_ID,
 CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_PHONE_NUMBER_ID:config.CRM_WHATSAPP_PHONE_NUMBER_ID};
test("fixture encryption read reports only sanitized configuration and scope diagnostics",async()=>{
 const a=adapter({env:{...readEncryptionEnv,CRM_WHATSAPP_ACCESS_TOKEN:undefined}});
 await assert.rejects(a.readFixtureEncryptionStatus(),error=>{
  assert.deepEqual(error.diagnostic,{stage:"config",errorClass:"AttentionMetaError",metaCode:"META_NOT_CONFIGURED",metaHttpStatus:503,retryable:false});return true;
 });
 const b=adapter({env:{...readEncryptionEnv,CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_WABA_ID:"9876543210"}});
 await assert.rejects(b.readFixtureEncryptionStatus(),error=>{
  assert.deepEqual(error.diagnostic.scope,{readEnabled:true,readApproved:true,encryptionPhoneMatches:true,wabaMatches:false,phoneMatches:true});
  assert.equal(error.diagnostic.stage,"scope");assert.equal(JSON.stringify(error.diagnostic).includes("9876543210"),false);return true;
 });
});
test("fixture encryption read distinguishes verify, Graph rejection and parser shape without raw response",async()=>{
 const badIdentity=transport((url)=>url.pathname.endsWith("/"+config.CRM_WHATSAPP_PHONE_NUMBER_ID)?json({id:"999999999999",display_phone_number:config.CRM_WHATSAPP_DISPLAY_PHONE}):null);
 await assert.rejects(adapter({env:readEncryptionEnv,fetch:badIdentity.fetch}).readFixtureEncryptionStatus(),error=>{
  assert.equal(error.diagnostic.stage,"verify");assert.equal(error.diagnostic.metaCode,"META_SCOPE_MISMATCH");return true;
 });
 const denied=transport(url=>url.pathname.endsWith("/whatsapp_business_encryption")?json({error:{code:200,message:"secret raw response"}},403):null);
 await assert.rejects(adapter({env:readEncryptionEnv,fetch:denied.fetch}).readFixtureEncryptionStatus(),error=>{
  assert.equal(error.diagnostic.stage,"graph");assert.equal(error.diagnostic.metaCode,"META_PERMISSION_REQUIRED");assert.equal(JSON.stringify(error.diagnostic).includes("secret raw response"),false);return true;
 });
 const ambiguous=transport(url=>url.pathname.endsWith("/whatsapp_business_encryption")?json({data:[{business_public_key:"",business_public_key_signature_status:"unrecognized private status",other:"sensitive raw data"}]}):null);
 await assert.rejects(adapter({env:readEncryptionEnv,fetch:ambiguous.fetch}).readFixtureEncryptionStatus(),error=>{
  assert.deepEqual(error.diagnostic,{stage:"parse",errorClass:"OtherError",responseShape:{data:"array",rows:"one",row:"object",keyShape:"empty",signatureShape:"other-string"}});
  assert.equal(JSON.stringify(error.diagnostic).includes("sensitive raw data"),false);return true;
 });
 const absent=transport(url=>url.pathname.endsWith("/whatsapp_business_encryption")?json({data:[]}):null);
 assert.deepEqual(await adapter({env:readEncryptionEnv,fetch:absent.fetch}).readFixtureEncryptionStatus(),{keyPresent:false,signatureValid:false,spkiSha256:null});
});
