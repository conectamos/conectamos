import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import test from 'node:test';
import {createFinancialConsentDb,createFinancialConsentFixture,financialConsentLinkModule} from './financial-consent-fixture.mjs';

const origin='https://finser-fixture.invalid';
const capture=origin+'/precalificacion/movil-ai';
const token=randomBytes(32).toString('base64url');
const link=capture+'#'+token;
const NOW=Date.parse('2026-12-26T01:01:00.000Z');
const VALID_UNTIL='2026-12-26T01:05:00.000Z';

test('capture link is an exact pinned HTTPS path and a canonical 32-byte raw fragment',()=>{
  const validate=financialConsentLinkModule.validateFinancialCaptureLink;
  assert.equal(validate(origin,link),true);
  for(const invalid of [
    capture+'?token='+token, capture+'?redirect=https://other.invalid#'+token, capture+'#token='+token,
    capture+'#'+token+'=',capture+'#'+token.slice(0,-1),capture+'#'+token+'x',capture+'#'+token.slice(0,-1)+'B',
    origin+'/precalificacion/movil-ai/#'+token,origin+'/precalificacion/./movil-ai#'+token,
    'http://finser-fixture.invalid/precalificacion/movil-ai#'+token,'https://other.invalid/precalificacion/movil-ai#'+token,
    'https://user@finser-fixture.invalid/precalificacion/movil-ai#'+token,'https://finser-fixture.invalid:443/precalificacion/movil-ai#'+token,
  ])assert.equal(validate(origin,invalid),false);
});

test('one granted case permits one reserved link handoff; denial, mismatched scope and duplicate delivery remain blocked',async t=>{
  const database=await createFinancialConsentDb();t.after(()=>database.db.close());
  async function caseWithDecision(choice){
    const f=await createFinancialConsentFixture(database),challenge=await f.prepare(),providerId='wamid.LABOUT_'+randomBytes(8).toString('hex');
    await f.bind(challenge,providerId);
    const [event]=f.gate.parseWebhook(...f.webhook(challenge,providerId,choice));
    const receipt=await f.record(event);assert.ok(receipt);
    const options={enabled:true,origin,referenceKey:'b'.repeat(64),caseRef:receipt.caseRef,consentRef:receipt.consentRef,formRef:'MFIN-F-'+randomBytes(16).toString('hex'),actDigest:receipt.actDigest,authorizationDigest:receipt.authorizationDigest,authorize:async()=>true,now:()=>NOW};
    const guard=financialConsentLinkModule.createFinancialConsentLinkGuard(options);
    const message={caseRef:options.caseRef,consentRef:options.consentRef,formRef:options.formRef,link:capture+'#'+randomBytes(32).toString('base64url'),expiresAt:VALID_UNTIL};
    return {guard,message,options};
  }
  const granted=await caseWithDecision('yes'),denied=await caseWithDecision('no');
  let passes=0;
  const pass=async(candidate,ref)=>{assert.equal(candidate,granted.message.link);assert.match(ref,/^MFIN-D-[a-f0-9]{32}$/);passes++;};
  assert.equal(await denied.guard.reserveAndPass(database.sql,denied.message,pass),null);
  for(const changes of [{caseRef:denied.message.caseRef},{formRef:denied.message.formRef},{consentRef:denied.message.consentRef},
    {expiresAt:'2026-12-26T00:59:00.000Z'},{link:link+'x'},{phone:'synthetic-forbidden'}]){
    await assert.rejects(granted.guard.reserveAndPass(database.sql,{...granted.message,...changes},pass));
  }
  const wrong=financialConsentLinkModule.createFinancialConsentLinkGuard({...granted.options,authorizationDigest:'1'.repeat(64)});
  assert.equal(await wrong.reserveAndPass(database.sql,granted.message,pass),null);
  assert.equal(await granted.guard.reserveAndPass(database.sql,{...granted.message,expiresAt:'2026-12-26T03:00:01.000Z'},pass),null);
  const expired=financialConsentLinkModule.createFinancialConsentLinkGuard({...granted.options,now:()=>Date.parse('2026-12-26T03:00:01.000Z')});
  assert.equal(await expired.reserveAndPass(database.sql,{...granted.message,expiresAt:'2026-12-26T03:01:00.000Z'},pass),null);
  const revoked=financialConsentLinkModule.createFinancialConsentLinkGuard({...granted.options,authorize:async()=>false});
  assert.equal(await revoked.reserveAndPass(database.sql,granted.message,pass),null);
  assert.equal(passes,0);
  const outcomes=await Promise.all([granted.guard.reserveAndPass(database.sql,granted.message,pass),granted.guard.reserveAndPass(database.sql,granted.message,pass)]);
  const [receipt]=outcomes.filter(Boolean);
  assert.equal(passes,1);
  assert.equal(outcomes.filter(Boolean).length,1);
  assert.deepEqual(Object.keys(receipt).sort(),['caseRef','consentRef','deliveryRef','expiresAt','formRef','status']);
  assert.equal(receipt.status,'reserved');
  assert.equal(JSON.stringify(receipt).includes(granted.message.link),false);
  assert.equal(await granted.guard.reserveAndPass(database.sql,granted.message,pass),null);
  const ledger=(await database.db.query('SELECT * FROM public."CrmFinancialConsentLinkDelivery" WHERE "caseRef"=$1',[receipt.caseRef])).rows[0];
  assert.equal(JSON.stringify(ledger).includes(granted.message.link),false);
  assert.equal(JSON.stringify(ledger).includes(granted.message.link.split('#')[1]),false);
  const reusedToken=await caseWithDecision('yes');
  assert.equal(await reusedToken.guard.reserveAndPass(database.sql,{...reusedToken.message,link:granted.message.link},pass),null);
  const changed=await caseWithDecision('yes');let preflights=0;
  const revokedAfterReserve=financialConsentLinkModule.createFinancialConsentLinkGuard({...changed.options,authorize:async()=>++preflights===1});
  await assert.rejects(revokedAfterReserve.reserveAndPass(database.sql,changed.message,pass),/revisión vigente no habilita/);
  assert.equal(await changed.guard.reserveAndPass(database.sql,changed.message,pass),null);
  const uncertain=await caseWithDecision('yes');
  await assert.rejects(uncertain.guard.reserveAndPass(database.sql,uncertain.message,async()=>{throw new Error('mock uncertain');}),/No se debe volver a intentar/);
  assert.equal(await uncertain.guard.reserveAndPass(database.sql,uncertain.message,pass),null);
  assert.equal(passes,1);
});
