import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSignedFixtureSourceReader, fixtureSourceSigningBytes } from '../lib/flow-fixture-source.ts';
test('independent short-lived signed source, exact scope, owner and holder exclusions', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const now = Date.parse('2026-12-27T17:30:00.000Z'), date = (ms) => new Date(ms).toISOString();
    const config = {
        enabled: true, approved: true, syntheticOnly: true, caseRef: 'LAB-WF-ABCDEF012345', requestRef: 'LAB-FLOW-REQ-' + 'a'.repeat(32),
        recipientRef: 'LAB-RECIPIENT-' + 'b'.repeat(32), flowId: '1234567890', wabaId: '1234567891', phoneNumberId: '1234567892',
        testRecipient: '999000000000', ownerApprovalDigest: 'a'.repeat(64), senderDigestKey: randomBytes(32), metaAppSecret: 'synthetic'
    };
    const payload = { version: 1, purpose: 'fixture-source', caseRef: config.caseRef, requestRef: config.requestRef,
        recipientRef: config.recipientRef, testRecipient: config.testRecipient, approvalDigest: config.ownerApprovalDigest,
        latestInboundId: 'wamid.fixture', latestInboundAt: date(now - 5000), windowExpiresAt: date(now + 60000),
        outsidePilot: true, testTargetVerified: true, held: false, issuedAt: date(now - 1000), expiresAt: date(now + 10000) };
    const envelope = { keyId: 'test-issuer', payload, signature: sign(null, fixtureSourceSigningBytes(payload), privateKey).toString('base64url') };
    let proof = envelope;
    let time = now;
    const reader = createSignedFixtureSourceReader({ config, issuerId: 'test-issuer', publicKeyDer: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        readProof: async () => proof, clock: () => time });
    assert.equal((await reader()).latestInboundId, 'wamid.fixture');
    proof = { ...envelope, payload: { ...payload, caseRef: 'LAB-WF-000000000000' } };
    await assert.rejects(reader(), /UNVERIFIED/);
    proof = { ...envelope, payload: { ...payload, outsidePilot: false } };
    await assert.rejects(reader(), /UNVERIFIED/);
    proof = envelope;
    time = now + 11000;
    await assert.rejects(reader(), /UNVERIFIED/);
});
