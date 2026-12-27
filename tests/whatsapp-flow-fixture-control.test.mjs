import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { verifyFixtureControl, fixtureControlSigningBytes } from '../lib/flow-fixture-control.ts';
test('fixture control detached authority, expiry, exact scope, operation and nonce replay', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const now = Date.parse('2026-12-27T17:30:00.000Z');
    const b = { version: 1, operation: 'read-encryption', caseRef: 'LAB-WF-ABCDEF012345',
        requestRef: 'LAB-FLOW-REQ-' + 'a'.repeat(32), recipientRef: 'LAB-RECIPIENT-' + 'b'.repeat(32), ownerApprovalDigest: 'c'.repeat(64),
        nonce: randomBytes(16).toString('base64url'), issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 20_000).toISOString() };
    const env = { CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ENABLED: 'true', CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_APPROVED: 'true',
        CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ISSUER_ID: 'fixture-control-issuer',
        CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF: b.caseRef, CRM_WHATSAPP_FLOW_FIXTURE_REQUEST_REF: b.requestRef,
        CRM_WHATSAPP_FLOW_FIXTURE_RECIPIENT_REF: b.recipientRef, CRM_WHATSAPP_FLOW_FIXTURE_OWNER_APPROVAL_DIGEST: b.ownerApprovalDigest };
    const headers = new Headers({ 'x-flow-fixture-key-id': env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ISSUER_ID,
        'x-flow-fixture-signature': sign(null, fixtureControlSigningBytes(b), privateKey).toString('base64url') });
    const raw = Buffer.from(JSON.stringify(b));
    assert.equal(verifyFixtureControl(raw, new Headers(), env, now), null);
    assert.equal(verifyFixtureControl(raw, headers, { ...env, CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ENABLED: 'false' }, now), null);
    assert.equal(verifyFixtureControl(raw, headers, { ...env, CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF: 'LAB-WF-000000000000' }, now), null);
    assert.equal(verifyFixtureControl(raw, headers, env, now + 21_000), null);
    assert.deepEqual(verifyFixtureControl(raw, headers, env, now), b);
    assert.equal(verifyFixtureControl(raw, headers, env, now), null);
    assert.equal(verifyFixtureControl(Buffer.from(JSON.stringify({ ...b, operation: 'issue' })), headers, env, now), null);
});
// A separately signed second dispatch is distinct from the first invitation authority.
test('protected link has its own signed operation and cannot be changed to a new Flow invitation', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const now = Date.parse('2026-12-27T17:30:00.000Z');
    const b = { version: 1, operation: 'issue-protected-link', sourceProof: { keyId: 'source-key', signature: 'signed', payload: { fixture: true } }, caseRef: 'LAB-WF-ABCDEF012345',
        requestRef: 'LAB-FLOW-REQ-' + 'a'.repeat(32), recipientRef: 'LAB-RECIPIENT-' + 'b'.repeat(32), ownerApprovalDigest: 'c'.repeat(64),
        nonce: randomBytes(16).toString('base64url'), issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 20_000).toISOString() };
    const env = { CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ENABLED: 'true', CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_APPROVED: 'true',
        CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ISSUER_ID: 'fixture-control-issuer',
        CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF: b.caseRef, CRM_WHATSAPP_FLOW_FIXTURE_REQUEST_REF: b.requestRef,
        CRM_WHATSAPP_FLOW_FIXTURE_RECIPIENT_REF: b.recipientRef, CRM_WHATSAPP_FLOW_FIXTURE_OWNER_APPROVAL_DIGEST: b.ownerApprovalDigest };
    const headers = new Headers({ 'x-flow-fixture-key-id': env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ISSUER_ID,
        'x-flow-fixture-signature': sign(null, fixtureControlSigningBytes(b), privateKey).toString('base64url') });
    assert.equal(verifyFixtureControl(Buffer.from(JSON.stringify({ ...b, operation: 'issue' })), headers, env, now), null);
    assert.equal(verifyFixtureControl(Buffer.from(JSON.stringify({ ...b, sourceProof: { keyId: 'other', signature: 'signed', payload: { fixture: true } } })), headers, env, now), null);
    assert.deepEqual(verifyFixtureControl(Buffer.from(JSON.stringify(b)), headers, env, now), b);
    assert.equal(verifyFixtureControl(Buffer.from(JSON.stringify(b)), headers, env, now), null);
});
test('registration PEM/fingerprint/own approval is covered by signed request; missing or substituted body rejected', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519'), now = Date.parse('2026-12-27T17:30:00.000Z');
    const b = { version: 1, operation: 'register-encryption', encryptionRegistration: { publicKeyPem: 'PUBLIC PEM synthetic', spkiSha256: 'd'.repeat(64), registrationApprovalDigest: 'e'.repeat(64) }, caseRef: 'LAB-WF-ABCDEF012345',
        requestRef: 'LAB-FLOW-REQ-' + 'a'.repeat(32), recipientRef: 'LAB-RECIPIENT-' + 'b'.repeat(32), ownerApprovalDigest: 'c'.repeat(64),
        nonce: randomBytes(16).toString('base64url'), issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 20_000).toISOString() };
    const env = { CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ENABLED: 'true', CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_APPROVED: 'true',
        CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ISSUER_ID: 'fixture-control-issuer',
        CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF: b.caseRef, CRM_WHATSAPP_FLOW_FIXTURE_REQUEST_REF: b.requestRef,
        CRM_WHATSAPP_FLOW_FIXTURE_RECIPIENT_REF: b.recipientRef, CRM_WHATSAPP_FLOW_FIXTURE_OWNER_APPROVAL_DIGEST: b.ownerApprovalDigest };
    const headers = new Headers({ 'x-flow-fixture-key-id': env.CRM_WHATSAPP_FLOW_FIXTURE_CONTROL_ISSUER_ID,
        'x-flow-fixture-signature': sign(null, fixtureControlSigningBytes(b), privateKey).toString('base64url') });
    assert.equal(verifyFixtureControl(Buffer.from(JSON.stringify({ ...b, encryptionRegistration: undefined })), headers, env, now), null);
    assert.equal(verifyFixtureControl(Buffer.from(JSON.stringify({ ...b, encryptionRegistration: { publicKeyPem: 'changed', spkiSha256: 'd'.repeat(64), registrationApprovalDigest: 'e'.repeat(64) } })), headers, env, now), null);
    assert.deepEqual(verifyFixtureControl(Buffer.from(JSON.stringify(b)), headers, env, now), b);
    assert.equal(verifyFixtureControl(Buffer.from(JSON.stringify(b)), headers, env, now), null);
});
