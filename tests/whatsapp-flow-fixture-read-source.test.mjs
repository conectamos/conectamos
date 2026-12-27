import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify, randomBytes, createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { signFixtureSourceRead, canonicalSourceRead } from '../lib/flow-fixture-read-source.ts';
test('source-read receipt validates exact scope, signs only source facts and does not disclose raw phone or marker', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const control = generateKeyPairSync('ed25519'), sourceAuthority = generateKeyPairSync('ed25519'), now = Date.parse('2026-12-27T17:30:00.000Z');
    const config = { enabled: true, approved: true, syntheticOnly: true, caseRef: 'LAB-WF-ABCDEF012345', requestRef: 'LAB-FLOW-REQ-' + 'a'.repeat(32),
        recipientRef: 'LAB-RECIPIENT-' + 'b'.repeat(32), flowId: '1234567890', wabaId: '1234567891', phoneNumberId: '1234567892', testRecipient: '999000000000',
        ownerApprovalDigest: 'c'.repeat(64), senderDigestKey: randomBytes(32), metaAppSecret: 'synthetic' };
    const conversationId = '8c90337f-5266-4d51-a4ea-113831c41131', marker = 'PRUEBA FLOW FICTICIO';
    const options = { config, marker, conversationId, authorizedAt: new Date(now - 5000).toISOString(), ledger: null, readerIssuerId: 'source-reader',
        readerPrivateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), controlPublicKey: control.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        sourceAuthorityPublicKey: sourceAuthority.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), now,
        facts: { conversationId, crmVersion: 4, crmInboundId: '8c90337f-5266-4d51-a4ea-113831c41132', initialWamid: 'wamid.fixture', initialAt: new Date(now - 1000).toISOString(),
            sourceOrigin: 'conectamos-authenticated-meta-inbound', recipientMatch: true, newerInbound: false, outboundAfter: false, held: false } };
    const receipt = signFixtureSourceRead(options);
    assert.equal(verify(null, Buffer.from('conectamos-flow-fixture-authoritative-read-v1\n' + canonicalSourceRead(receipt.payload)), publicKey, Buffer.from(receipt.signature, 'base64url')), true);
    assert.equal(receipt.payload.markerDigest, createHash('sha256').update(marker).digest('hex'));
    assert.equal(JSON.stringify(receipt).includes(config.testRecipient), false);
    assert.equal(JSON.stringify(receipt).includes(marker), false);
    const nativeWamid = 'wamid.fixture.native', at = new Date(now - 500).toISOString();
    const completionSourceDigest = createHmac('sha256', config.senderDigestKey).update('conectamos-flow-fixture-v1\ncompletion-source\n' + nativeWamid).digest('hex');
    const native = { wamid: nativeWamid, occurredAt: at, tokenDigest: 'd'.repeat(64), outboundDigest: 'e'.repeat(64), eventDigest: 'f'.repeat(64), completionSourceDigest, sourceStatus: 'received' };
    const ledger = { caseRef: config.caseRef, requestRef: config.requestRef, recipientRef: config.recipientRef, scopeDigest: '1'.repeat(64), tokenDigest: native.tokenDigest,
        sourceDigest: '2'.repeat(64), outboundDigest: native.outboundDigest, eventDigest: native.eventDigest, completionSourceDigest, completionAt: at,
        linkState: 'none', linkAttemptId: null, linkOutboundDigest: null, status: 'received', attemptId: 'fixture', createdAt: new Date(now - 5000).toISOString(),
        expiresAt: new Date(now + 60000).toISOString(), receivedCount: 4, remainingCount: 10, requiredCount: 14 };
    assert.deepEqual(signFixtureSourceRead({ ...options, ledger, nativeCompletion: native }).payload.nativeCompletion, native);
    assert.throws(() => signFixtureSourceRead({ ...options, ledger, nativeCompletion: { ...native, wamid: 'wamid.tampered' } }), /BLOCKED/);
    assert.throws(() => signFixtureSourceRead({ ...options, facts: { ...options.facts, held: true } }), /BLOCKED/);
});
test('exact read-only CRM query matches one marker and detects conflicting later ordinary events', async () => {
    const code = await readFile(new URL('../lib/flow-fixture-source-facts.ts', import.meta.url), 'utf8');
    const sql = code.match(/\[\]>\(\`([\s\S]*?)\`,conversationId/)?.[1];
    assert.ok(sql);
    const db = new PGlite();
    try {
        await db.exec(`CREATE TABLE "CrmConversation"(id uuid,version int,scope text,"wabaId" text,"phoneNumberId" text,"contactId" text,phone text,"deletedAt" timestamptz,status text,"lastInboundAt" timestamptz);
   CREATE TABLE "CrmMessage"(id uuid,"conversationId" uuid,scope text,wamid text,direction text,text text,"sentAt" timestamptz,"createdAt" timestamptz,attachment jsonb);`);
        const cid = '8c90337f-5266-4d51-a4ea-113831c41131', mid = '8c90337f-5266-4d51-a4ea-113831c41132', other = '8c90337f-5266-4d51-a4ea-113831c41133', phone = '999000000000';
        const args = [cid, '1234567891', '1234567892', 'PRUEBA FLOW FICTICIO', '2026-12-27T17:29:00.000Z', phone, '(^|[^a-z])stop([^a-z]|$)'];
        await db.query(`INSERT INTO "CrmConversation" VALUES($1,4,'scope',$2,$3,$4,$4,NULL,'open','2026-12-27T17:29:59.000Z')`, [cid, args[1], args[2], phone]);
        await db.query(`INSERT INTO "CrmMessage" VALUES($1,$2,'scope','wamid.fixture','inbound',$3,'2026-12-27T17:29:59.000Z','2026-12-27T17:29:59.000Z',NULL)`, [mid, cid, args[3]]);
        const result = await db.query(sql, args);
        assert.equal(result.rows.length, 1);
        assert.equal(result.rows[0].validMarker, true);
        assert.equal(result.rows[0].newerInbound, false);
        assert.equal(result.rows[0].outboundAfter, false);
        assert.equal(result.rows[0].held, false);
        assert.equal(result.rows[0].initialWamid, 'wamid.fixture');
        assert.equal(JSON.stringify(result.rows[0]).includes(phone), false);
        assert.equal(JSON.stringify(result.rows[0]).includes(args[3]), false);
        await db.query(`INSERT INTO "CrmMessage" VALUES($1,$2,'scope','wamid.other','outbound','competing','2026-12-27T17:30:00.000Z','2026-12-27T17:30:00.000Z',NULL)`, [other, cid]);
        assert.equal((await db.query(sql, args)).rows[0].outboundAfter, true);
        assert.equal((await db.query(sql, [...args.slice(0, 5), '999000000001', args[6]])).rows.length, 0);
    }
    finally {
        await db.close();
    }
});
