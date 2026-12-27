import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { parseFixtureEncryptionState, describeFixtureEncryptionShape } from '../lib/flow-fixture-encryption.ts';
test('read-only official encryption status exposes only public key fingerprint and valid flag', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const expected = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
    assert.deepEqual(parseFixtureEncryptionState({ data: [{ business_public_key: pem, business_public_key_signature_status: 'VALID' }] }), { keyPresent: true, signatureValid: true, spkiSha256: expected });
    assert.deepEqual(parseFixtureEncryptionState({ data: [{ business_public_key: pem, business_public_key_signature_status: 'MISMATCH' }] }), { keyPresent: true, signatureValid: false, spkiSha256: expected });
    assert.deepEqual(parseFixtureEncryptionState({ data: [] }), { keyPresent: false, signatureValid: false, spkiSha256: null });
    assert.throws(() => parseFixtureEncryptionState({ data: [{ business_public_key: 'bad', business_public_key_signature_status: 'VALID' }] }), /UNVERIFIED/);
    assert.throws(() => parseFixtureEncryptionState({ data: [{}, {}] }), /UNVERIFIED/);
});

test('Meta empty or bounded ASCII formatting whitespace with MISMATCH is empty; ambiguous representations stay blocked',()=>{
 const row={business_public_key:'',business_public_key_signature_status:'MISMATCH'}
 for(const key of ['', ' ', '\n', '\t\r\n ', ' '.repeat(64)]){
  const data={data:[{...row,business_public_key:key}]}
  assert.deepEqual(parseFixtureEncryptionState(data),{keyPresent:false,signatureValid:false,spkiSha256:null})
  assert.equal(describeFixtureEncryptionShape(data).keyShape,key===''?'empty':'blank-whitespace')
 }
 const ambiguous=[
  {data:[{...row,business_public_key:' '.repeat(64)+'\n'}]},
  {data:[{...row,business_public_key:'\u00a0'}]},
  {data:[{...row,business_public_key:'\u0000'}]},
  {data:[{...row,business_public_key:'\rNULL\t'}]},
  {data:[{...row,business_public_key:'\n-----BEGIN PUBLIC KEY-----\n'}]},
  {data:[{...row,business_public_key:null}]},
  {data:[{business_public_key_signature_status:'MISMATCH'}]},
  {data:[{...row,business_public_key_signature_status:'VALID'}]},
  {data:[{...row,business_public_key:'\r\n ',business_public_key_signature_status:'MISMATCH '}]},
  {data:[{...row,business_public_key:'\t',business_public_key_signature_status:'VALID'}]},
  {data:[{business_public_key:''}]},
  {data:[row,row]},
 ]
 for(const response of ambiguous)assert.throws(()=>parseFixtureEncryptionState(response),/UNVERIFIED/)
 assert.equal(describeFixtureEncryptionShape(ambiguous[0]).keyShape,'other-string')
 assert.equal(describeFixtureEncryptionShape(ambiguous[3]).keyShape,'other-string')
})
