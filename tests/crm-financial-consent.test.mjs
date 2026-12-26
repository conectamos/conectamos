import assert from 'node:assert/strict';
import test from 'node:test';
import {createFinancialConsentDb,createFinancialConsentFixture,financialConsentModule,LAB_POLICY_TEXT} from './financial-consent-fixture.mjs';

const exactReceiptKeys=['actDigest','authorizationDigest','caseRef','consentRef','consentVersion','decision','eventRef','occurredAt'];
const WAMID=label=>'wamid.LABOUT_'+label;
const signedButton=(fixture,prepared,original,choice='yes',changes={})=>fixture.gate.parseWebhook(...fixture.webhook(prepared,original,choice,changes));

test('financial consent: signed native buttons, bounded scope and append-only evidence in isolated PostgreSQL',async t=>{
  const database=await createFinancialConsentDb();
  t.after(()=>database.db.close());

  await t.test('fixed policy, independent per-option IDs, disabled mode, exact dispatch and replay lock',async()=>{
    const f=await createFinancialConsentFixture(database);
    const challenge=await f.prepare();
    const [yes,no]=challenge.interactive.action.buttons;
    assert.equal(challenge.interactive.type,'button');
    assert.equal(challenge.interactive.body.text,LAB_POLICY_TEXT);
    assert.equal(yes.reply.title,'SÍ AUTORIZO');
    assert.equal(no.reply.title,'NO AUTORIZO');
    assert.match(yes.reply.id,/^fin-auth-yes:[a-f0-9]{32}$/);
    assert.match(no.reply.id,/^fin-auth-no:[a-f0-9]{32}$/);
    assert.notEqual(yes.reply.id.slice('fin-auth-yes:'.length),no.reply.id.slice('fin-auth-no:'.length));
    assert.equal(challenge.actDigest,financialConsentModule.financialConsentPolicyDigest(LAB_POLICY_TEXT));
    assert.notEqual(challenge.actDigest,financialConsentModule.financialConsentPolicyDigest(LAB_POLICY_TEXT+' Otra finalidad.'));
    assert.equal(JSON.stringify(challenge).includes(f.guard.recipient),false);
    await assert.rejects(f.prepare());
    await assert.rejects(f.bind(challenge,WAMID('one'),{recipient:'12025550198'}));
    await assert.rejects(f.bind(challenge,WAMID('one'),{payloadDigest:'0'.repeat(64)}));
    assert.equal(await f.bind(challenge,WAMID('one')),true);
    assert.equal(await f.bind(challenge,WAMID('one')),true);
    assert.equal(await f.bind(challenge,WAMID('different')),false);
    const disabled=financialConsentModule.createFinancialConsentGate({...f.options,enabled:false});
    assert.deepEqual(disabled.parseWebhook(...f.webhook(challenge,WAMID('one'))),[]);
    await assert.rejects(disabled.prepare(f.sql,f.guard));
    assert.throws(()=>financialConsentModule.createFinancialConsentGate({...f.options,approvedPolicyDigest:'0'.repeat(64)}));
    assert.throws(()=>financialConsentModule.financialConsentPolicyDigest('x'.repeat(1025)));
  });

  await t.test('only an exact original interactive button can create a decision from a verified sender',async()=>{
    const f=await createFinancialConsentFixture(database);
    const challenge=await f.prepare(),original=WAMID('valid_yes');
    assert.equal(await f.bind(challenge,original),true);
    const [raw,signature]=f.webhook(challenge,original);
    assert.throws(()=>f.gate.parseWebhook(raw,'sha256='+'0'.repeat(64)),{code:'INVALID_SIGNATURE'});
    assert.throws(()=>f.gate.parseWebhook(Buffer.concat([raw,Buffer.from(' ')]),signature),{code:'INVALID_SIGNATURE'});
    const yes=challenge.interactive.action.buttons[0].reply;
    for(const changes of [
      {message:{type:'text',interactive:undefined,text:{body:'SÍ AUTORIZO'}}},
      {message:{type:'button',interactive:undefined,button:{text:'SÍ AUTORIZO',payload:yes.id}}},
      {message:{interactive:{type:'list_reply',list_reply:{...yes}}}},
      {message:{interactive:{type:'button_reply',button_reply:{...yes,title:'SI AUTORIZO'}}}},
      {message:{interactive:{type:'button_reply',button_reply:{...yes,id:'fin-auth-yes:'+'1'.repeat(32)}}}},
      {message:{context:undefined}},
      {message:{context:{id:WAMID('wrong_context')}}},
      {message:{from:'12025550198'}},
      {message:{group_id:'fixture-group'}},
      {scope:{phoneNumberId:'10002'}},
      {scope:{wabaId:'20002'}},
      {field:'smb_message_echoes'},
    ]) {
      const candidates=signedButton(f,challenge,original,'yes',changes);
      for(const candidate of candidates)assert.equal(await f.record(candidate),null);
      assert.equal(await f.gate.readDecision(f.sql),null);
    }
    const [valid]=signedButton(f,challenge,original);
    assert.ok(valid);
    assert.equal(await f.record({...valid}),null,'Un objeto no verificado no puede simular un clic.');
    assert.equal(await f.record(valid,{commercialConsentGranted:false}),null);
    assert.equal(await f.record(valid,{reviewAuthorized:false}),null);
    assert.equal(await f.record(valid,{authorizedBy:'different-fixture-actor'}),null);
    assert.equal(await f.record(valid,{caseVersion:2}),null);
    assert.equal(await f.record(valid,{conversationId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}),null);
    assert.equal(await f.record(valid,{sourceVersion:1}),null);
    const receipt=await f.record(valid);
    assert.ok(receipt);
    assert.deepEqual(Object.keys(receipt).sort(),exactReceiptKeys);
    assert.match(receipt.eventRef,/^MFIN-E-[a-f0-9]{32}$/);
    assert.equal(receipt.caseRef,f.guard.caseRef);
    assert.equal(receipt.consentRef,challenge.consentRef);
    assert.equal(receipt.consentVersion,'risk-finser-v1');
    assert.equal(receipt.decision,'granted');
    assert.equal(receipt.actDigest,challenge.actDigest);
    assert.match(receipt.authorizationDigest,/^[a-f0-9]{64}$/);
    assert.notEqual(receipt.authorizationDigest,receipt.actDigest);
    assert.equal(receipt.occurredAt,'2026-12-26T01:00:00.000Z');
    assert.equal(JSON.stringify(receipt).includes(f.guard.recipient),false);
    assert.equal(JSON.stringify(receipt).includes(original),false);
    assert.equal(JSON.stringify(receipt).includes(f.guard.conversationId),false);
    assert.equal(JSON.stringify(receipt).includes(f.guard.authorizedBy),false);
    assert.equal(await f.record(valid),null);
    const [lateNo]=signedButton(f,challenge,original,'no');
    assert.equal(await f.record(lateNo),null);
    assert.deepEqual(await f.gate.readDecision(f.sql),receipt);
    const ledger=(await f.db.query(`SELECT * FROM public."CrmFinancialConsentChallenge" WHERE "consentRef"=$1`,[challenge.consentRef])).rows[0];
    assert.equal(JSON.stringify(ledger).includes(f.guard.recipient),false);
    assert.equal(JSON.stringify(ledger).includes(f.guard.authorizedBy),false);
    assert.equal(JSON.stringify(ledger).includes(yes.id),false);
    await assert.rejects(f.db.query(`UPDATE public."CrmFinancialConsentDecision" SET decision='denied' WHERE "consentRef"=$1`,[challenge.consentRef]),{code:'23514'});
    await assert.rejects(f.db.query(`DELETE FROM public."CrmFinancialConsentDecision" WHERE "consentRef"=$1`,[challenge.consentRef]),{code:'23514'});
  });

  await t.test('approval receipt cannot be created before provider acceptance or after expiry; denial is final',async()=>{
    const f=await createFinancialConsentFixture(database);
    const challenge=await f.prepare(),original=WAMID('valid_no');
    const [no]=signedButton(f,challenge,original,'no');
    assert.equal(await f.record(no),null);
    assert.equal(await f.bind(challenge,original),true);
    const denied=await f.record(no);
    assert.equal(denied.decision,'denied');
    assert.notEqual(denied.authorizationDigest,denied.actDigest);
    const [yes]=signedButton(f,challenge,original,'yes');
    assert.equal(await f.record(yes),null);
    assert.deepEqual(await f.gate.readDecision(f.sql),denied);
    const expired=await createFinancialConsentFixture(database);
    const second=await expired.prepare(),originalSecond=WAMID('expired');
    await expired.bind(second,originalSecond);
    expired.setNow('2026-12-26T03:00:01.000Z');
    const [expiredEvent]=signedButton(expired,second,originalSecond);
    assert.equal(await expired.record(expiredEvent),null);
    assert.equal(await expired.gate.readDecision(expired.sql),null);
  });

  await t.test('concurrent conflicting clicks and repeated WAMIDs cannot produce two independent decisions',async()=>{
    const f=await createFinancialConsentFixture(database);
    const challenge=await f.prepare(),original=WAMID('concurrent');
    await f.bind(challenge,original);
    const [yes]=signedButton(f,challenge,original,'yes');
    const [no]=signedButton(f,challenge,original,'no');
    const outcomes=await Promise.all([f.record(yes),f.record(no),f.record(yes)]);
    const recorded=outcomes.filter(Boolean);
    assert.equal(recorded.length,1);
    assert.deepEqual(await f.gate.readDecision(f.sql),recorded[0]);
    const first=await createFinancialConsentFixture(database),other=await createFinancialConsentFixture(database);
    const a=await first.prepare(),b=await other.prepare();
    await first.bind(a,WAMID('scope_a'));await other.bind(b,WAMID('scope_b'));
    const sameInbound='wamid.LABIN_SHARED';
    const [aEvent]=signedButton(first,a,WAMID('scope_a'),'yes',{message:{id:sameInbound}});
    const [bEvent]=signedButton(other,b,WAMID('scope_b'),'yes',{message:{id:sameInbound}});
    const cross=await Promise.all([first.record(aEvent),other.record(bEvent)]);
    assert.equal(cross.filter(Boolean).length,1);
  });
});
