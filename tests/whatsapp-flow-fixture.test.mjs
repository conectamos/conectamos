import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createFixtureService, parseAuthenticatedCompletions, readFixtureConfiguration, readFixtureSourceConfiguration, readFixtureAuthorityLedger, validateInteractiveFlow, redactFixtureLink } from '../lib/flow-fixture.ts';
import { createPgFlowFixtureStore } from '../lib/flow-fixture-pg.ts';
const time = Date.parse('2026-12-27T17:30:00.000Z');
const date = (ms) => new Date(ms).toISOString();
const token = randomBytes(32).toString('base64url');
const secureToken = randomBytes(32).toString('base64url');
const prior = 'wamid.fixture-prior';
const outbound = 'wamid.fixture-outbound';
const response = 'wamid.fixture-response';
const secret = 'synthetic-only-secret-no-real-service';
const fixtureEnv = {
    CRM_WHATSAPP_FLOW_FIXTURE_ENABLED: 'true', CRM_WHATSAPP_FLOW_FIXTURE_APPROVED: 'true',
    CRM_WHATSAPP_FLOW_FIXTURE_CASE_REF: 'LAB-WF-ABCDEF012345',
    CRM_WHATSAPP_FLOW_FIXTURE_REQUEST_REF: 'LAB-FLOW-REQ-' + 'a'.repeat(32),
    CRM_WHATSAPP_FLOW_FIXTURE_RECIPIENT_REF: 'LAB-RECIPIENT-' + 'b'.repeat(32),
    CRM_WHATSAPP_FLOW_FIXTURE_FLOW_ID: '1234567890',
    CRM_WHATSAPP_BUSINESS_ACCOUNT_ID: '1234567891', CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_WABA_ID: '1234567891',
    CRM_WHATSAPP_PHONE_NUMBER_ID: '1234567892', CRM_WHATSAPP_FLOW_FIXTURE_EXPECTED_PHONE_NUMBER_ID: '1234567892',
    CRM_WHATSAPP_FLOW_FIXTURE_TEST_RECIPIENT: '999000000000',
    CRM_WHATSAPP_FLOW_FIXTURE_OWNER_APPROVAL_DIGEST: 'c'.repeat(64),
    CRM_WHATSAPP_FLOW_FIXTURE_REFERENCE_KEY: randomBytes(32).toString('base64url'),
    CRM_WHATSAPP_APP_SECRET: secret,
};
const config = readFixtureConfiguration(fixtureEnv);
const signed = (object) => {
    const raw = Buffer.from(JSON.stringify(object));
    const signature = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    return { raw, signature };
};
const exactReply = (responseJson = JSON.stringify({ flow_token: token, status: 'received' }), overrides = {}) => ({
    id: response, from: config.testRecipient, type: 'interactive', timestamp: String(time / 1000), context: { id: outbound },
    interactive: { type: 'nfm_reply', nfm_reply: { response_json: responseJson, body: 'Sent', name: 'flow' } },
    ...overrides,
});
const webhook = (messages, line = config.phoneNumberId, waba = config.wabaId) => signed({
    object: 'whatsapp_business_account', entry: [{ id: waba, changes: [{ field: 'messages', value: { messaging_product: 'whatsapp',
                        metadata: { phone_number_id: line }, messages, contacts: [{ wa_id: config.testRecipient }] } }] }]
});
const scope = { caseRef: config.caseRef, requestRef: config.requestRef, recipientRef: config.recipientRef };
const receipt = (override = {}) => ({
    ...scope, version: 1, fixtureOnly: true, status: 'protected-pending', receivedCount: 4, remainingCount: 10, requiredCount: 14,
    observedAt: date(time), secureToken, creditChecks: 0, customerMessages: 0, identityVerified: false, creditApproved: false, saleClosed: false, ...override,
});
async function scenario() {
    const pg = new PGlite();
    await pg.exec(await readFile(new URL('../scripts/whatsapp-flow-fixture/flow-fixture-schema.sql', import.meta.url), 'utf8'));
    const db = createPgFlowFixtureStore({ query: async (sql, params) => {
            const result = await pg.query(sql, params);
            return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
        } });
    const counters = { send: 0, link: 0, status: 0, provision: 0 };
    let timeNow = time;
    let status = receipt();
    let failSend = false, failLink = false, changeWindow = false, outsidePilot = true, completionCurrent = false;
    let attempts = 0;
    const provider = {
        async provision(input) {
            counters.provision++;
            return { ...scope, version: 1, fixtureOnly: true, flowToken: token, expiresAt: input.expiresAt, quote: {
                    id: 'LAB-COT-001', device: 'iPhone 13 128GB (cat\u00e1logo ficticio)', initial: 500000, installments: 24, paymentPerInstallment: 98500,
                } };
        },
        async status() { counters.status++; return status; }
    };
    let windowChecks = 0;
    const service = createFixtureService({
        config, store: db, provider, now: () => timeNow, newAttemptId: () => attempts++ === 0 ? '93417825-e1af-4a86-912c-123456789abc' : '93417826-e1af-4a86-912c-123456789abc',
        verifyTestWindow: async () => {
            windowChecks++;
            return { testRecipient: config.testRecipient, latestInboundId: changeWindow && windowChecks > 1 ? 'wamid.replaced' : completionCurrent ? response : prior,
                latestInboundAt: date(completionCurrent ? time : time - 60_000), testTargetVerified: true,
                outsidePilot: outsidePilot, held: false, windowExpiresAt: date(time + 60 * 60_000), approvalDigest: config.ownerApprovalDigest };
        },
        sender: { async send(input, beforeSend) {
                assert.equal(input.recipient, config.testRecipient);
                assert.equal(input.replyToId, prior);
                assert.deepEqual(input.interactive, validateInteractiveFlow(input.interactive, config));
                assert.equal(input.interactive.action.parameters.mode, 'draft');
                await beforeSend();
                counters.send++;
                if (failSend)
                    throw new Error('unknown result');
                return { messageId: outbound };
            }, async sendLink(input, beforeSend) {
                assert.equal(input.recipient, config.testRecipient);
                assert.equal(input.replyToId, response);
                assert.ok(input.text.endsWith('https://finserpay.com/precalificacion/movil-ai/flow-fixture#' + secureToken));
                await beforeSend();
                counters.link++;
                if (failLink)
                    throw new Error('uncertain link');
                return { messageId: 'wamid.fixture-link' };
            } }
    });
    return { pg, db, counters, service, setStatus: (value) => { status = value; },
        failSend: () => { failSend = true; }, failLink: () => { failLink = true; }, completeSource: () => { completionCurrent = true; }, changeWindow: () => { changeWindow = true; }, inPilot: () => { outsidePilot = false; }, setNow: (ms) => { timeNow = ms; } };
}
test('default-off, dual explicit approval, exact fixture IDs, no generic message builder', () => {
    assert.equal(readFixtureConfiguration({ CRM_WHATSAPP_FLOW_FIXTURE_ENABLED: 'true' }), null);
    assert.throws(() => readFixtureConfiguration({ CRM_WHATSAPP_FLOW_FIXTURE_ENABLED: 'true', CRM_WHATSAPP_FLOW_FIXTURE_APPROVED: 'true' }), /CONFIG_INVALID/);
    assert.throws(() => validateInteractiveFlow({ type: 'flow', body: { text: 'Changed' }, action: {} }, config), /INVALID_PAYLOAD/);
    const rawLink = 'https://finserpay.com/precalificacion/movil-ai/flow-fixture#' + secureToken;
    assert.equal(redactFixtureLink('Prueba ' + rawLink), 'Prueba [Formulario protegido de prueba]');
    assert.equal(redactFixtureLink('Mensaje ordinario'), 'Mensaje ordinario');
});
test('mixed webhook returns only exact nfm_reply, no raw tokens or phones', () => {
    const { raw, signature } = webhook([{ type: 'text', text: { body: 'Probar' } }, exactReply(undefined, { from_user_id: 'CO.123ABCDEF66', context: { id: outbound, type: 'interactive' } })]);
    const found = parseAuthenticatedCompletions(raw, signature, config, time);
    assert.equal(found.length, 1);
    const json = JSON.stringify(found);
    for (const privateValue of [token, config.testRecipient, response, outbound])
        assert.equal(json.includes(privateValue), false);
    assert.throws(() => parseAuthenticatedCompletions(raw, 'sha256=' + '0'.repeat(64), config, time), /WEBHOOK_AUTH/);
    const wrong = webhook([exactReply()], config.phoneNumberId + '1');
    assert.deepEqual(parseAuthenticatedCompletions(wrong.raw, wrong.signature, config, time), []);
});
test('reject untrusted completion values, duplicates, unrelated senders, other WABA, context and groups', () => {
    const replies = [
        exactReply('{"flow_token":"' + token + '","status":"received","status":"held"}'),
        exactReply(JSON.stringify({ flow_token: token, status: 'received', clienteDocumento: 'fixture' })),
        exactReply(JSON.stringify({ flow_token: token, status: 'approved' })),
        exactReply(undefined, { from: config.testRecipient + '1' }),
        exactReply(undefined, { group_id: 'group' }),
        exactReply(undefined, { from_user_id: '<invalid>' }),
        exactReply(undefined, { context: {} }),
    ];
    const { raw, signature } = webhook(replies);
    assert.deepEqual(parseAuthenticatedCompletions(raw, signature, config, time), []);
    const wrong = webhook([exactReply()], config.phoneNumberId, config.wabaId + '1');
    assert.deepEqual(parseAuthenticatedCompletions(wrong.raw, wrong.signature, config, time), []);
});
test('single durable issue, confirmed opaque completion, identical replay idempotent and conflict blocked', async () => {
    const s = await scenario();
    try {
        assert.deepEqual(await s.service.issue(), { status: 'accepted' });
        assert.deepEqual(await s.service.issue(), { status: 'already-reserved' });
        assert.equal(s.counters.send, 1);
        const { raw, signature } = webhook([exactReply()]);
        assert.deepEqual(await s.service.ingest(raw, signature), { registered: 1, duplicate: 0, blocked: 0 });
        assert.deepEqual(await s.service.ingest(raw, signature), { registered: 0, duplicate: 1, blocked: 0 });
        const conflict = webhook([exactReply(undefined, { id: 'wamid.other' })]);
        assert.deepEqual(await s.service.ingest(conflict.raw, conflict.signature), { registered: 0, duplicate: 0, blocked: 1 });
        assert.equal(s.counters.status, 1);
        const persisted = await s.db.current(config.caseRef);
        assert.equal(persisted?.status, 'received');
        assert.equal(persisted?.remainingCount, 10);
        for (const value of [token, secureToken, config.testRecipient, response, outbound, prior])
            assert.equal(JSON.stringify(persisted).includes(value), false);
        await assert.rejects(s.pg.query("UPDATE movil_flow_fixture.attempt SET state='accepted'"), /transition blocked/);
    }
    finally {
        await s.pg.close();
    }
});
test('no send if target overlaps existing live pilot or source changed before dispatch', async () => {
    const s = await scenario();
    try {
        s.inPilot();
        await assert.rejects(s.service.issue(), /WINDOW_BLOCKED/);
        assert.equal(s.counters.provision, 0);
        assert.equal(s.counters.send, 0);
    }
    finally {
        await s.pg.close();
    }
    const t = await scenario();
    try {
        t.changeWindow();
        assert.deepEqual(await t.service.issue(), { status: 'uncertain' });
        assert.equal(t.counters.send, 0);
        assert.deepEqual(await t.service.issue(), { status: 'already-reserved' });
    }
    finally {
        await t.pg.close();
    }
});
test('after possible provider acceptance no automatic retry, no capture or response state', async () => {
    const s = await scenario();
    try {
        s.failSend();
        assert.deepEqual(await s.service.issue(), { status: 'uncertain' });
        assert.deepEqual(await s.service.issue(), { status: 'already-reserved' });
        const { raw, signature } = webhook([exactReply()]);
        assert.deepEqual(await s.service.ingest(raw, signature), { registered: 0, duplicate: 0, blocked: 1 });
        assert.equal(s.counters.send, 1);
        assert.equal(s.counters.status, 0);
    }
    finally {
        await s.pg.close();
    }
});
test('only completion matching original outbound context, token and verified FINSER fixture counters can advance', async () => {
    const s = await scenario();
    try {
        await s.service.issue();
        let event = webhook([exactReply(undefined, { context: { id: 'wamid.wrong' } })]);
        assert.deepEqual(await s.service.ingest(event.raw, event.signature), { registered: 0, duplicate: 0, blocked: 1 });
        assert.equal(s.counters.status, 0);
        event = webhook([exactReply(JSON.stringify({ flow_token: 'x'.repeat(43), status: 'received' }))]);
        assert.deepEqual(await s.service.ingest(event.raw, event.signature), { registered: 0, duplicate: 0, blocked: 1 });
        assert.equal(s.counters.status, 0);
        event = webhook([exactReply()]);
        s.setStatus(receipt({ identityVerified: true }));
        assert.deepEqual(await s.service.ingest(event.raw, event.signature), { registered: 0, duplicate: 0, blocked: 1 });
        s.setStatus(receipt({ creditChecks: 1 }));
        assert.deepEqual(await s.service.ingest(event.raw, event.signature), { registered: 0, duplicate: 0, blocked: 1 });
        s.setStatus(receipt({ status: 'flow-waiting' }));
        assert.deepEqual(await s.service.ingest(event.raw, event.signature), { registered: 0, duplicate: 0, blocked: 1 });
        assert.equal((await s.db.current(config.caseRef))?.status, 'accepted');
        s.setStatus(receipt());
        assert.deepEqual(await s.service.ingest(event.raw, event.signature), { registered: 1, duplicate: 0, blocked: 0 });
    }
    finally {
        await s.pg.close();
    }
});
test('held result requires independently held provider state and no secure token', async () => {
    const s = await scenario();
    try {
        await s.service.issue();
        const { raw, signature } = webhook([exactReply(JSON.stringify({ flow_token: token, status: 'held' }))]);
        assert.deepEqual(await s.service.ingest(raw, signature), { registered: 0, duplicate: 0, blocked: 1 });
        s.setStatus(receipt({ status: 'held', receivedCount: 2, remainingCount: 12, secureToken: undefined }));
        assert.deepEqual(await s.service.ingest(raw, signature), { registered: 1, duplicate: 0, blocked: 0 });
        assert.equal((await s.db.current(config.caseRef))?.status, 'held');
    }
    finally {
        await s.pg.close();
    }
});
test('protected link only after exact authenticated completion, distinct durable attempt, replay, final verified 14/14', async () => {
    const s = await scenario();
    try {
        await s.service.issue();
        await assert.rejects(s.service.sendProtectedLink(), /COMPLETION_REQUIRED/);
        const event = webhook([exactReply()]);
        await s.service.ingest(event.raw, event.signature);
        await assert.rejects(s.service.sendProtectedLink(), /LINK_SOURCE_BLOCKED/);
        s.completeSource();
        assert.deepEqual(await s.service.sendProtectedLink(), { status: 'accepted' });
        assert.deepEqual(await s.service.sendProtectedLink(), { status: 'already-reserved' });
        assert.equal(s.counters.link, 1);
        assert.equal((await s.db.current(config.caseRef))?.linkState, 'accepted');
        s.setStatus(receipt({ status: 'ready-for-review', secureToken: undefined, receivedCount: 14, remainingCount: 0 }));
        const final = await s.service.refreshProtectedStatus();
        assert.equal(final.status, 'ready-for-review');
        assert.equal(final.remainingCount, 0);
        assert.equal(final.receivedCount, 14);
        assert.equal(final.identityVerified, false);
        assert.equal(final.creditApproved, false);
        assert.equal(final.saleClosed, false);
        assert.equal(final.creditChecks, 0);
        for (const value of [token, secureToken, response, 'wamid.fixture-link'])
            assert.equal(JSON.stringify(await s.db.current(config.caseRef)).includes(value), false);
    }
    finally {
        await s.pg.close();
    }
});
test('unknown second transport is held permanently, no repeat or projected closure', async () => {
    const s = await scenario();
    try {
        await s.service.issue();
        const event = webhook([exactReply()]);
        await s.service.ingest(event.raw, event.signature);
        s.completeSource();
        s.failLink();
        assert.deepEqual(await s.service.sendProtectedLink(), { status: 'uncertain' });
        assert.deepEqual(await s.service.sendProtectedLink(), { status: 'already-reserved' });
        await assert.rejects(s.service.refreshProtectedStatus(), /LINK_CONFIRMATION_REQUIRED/);
        assert.equal(s.counters.link, 1);
    }
    finally {
        await s.pg.close();
    }
});

test('source-only control reads a scoped authority ledger while general fixture remains disabled',async()=>{
 const env={...fixtureEnv,CRM_WHATSAPP_FLOW_FIXTURE_ENABLED:'false',CRM_WHATSAPP_FLOW_FIXTURE_APPROVED:'false',
  CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_ENABLED:'true',CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_APPROVED:'true'}
 assert.equal(readFixtureConfiguration(env),null)
 const source=readFixtureSourceConfiguration(env)
 assert.ok(source)
 const reads=[]
 assert.equal(await readFixtureAuthorityLedger(source,{async current(caseRef){reads.push(caseRef);return null}}),null)
 assert.deepEqual(reads,[config.caseRef])
 assert.equal(readFixtureConfiguration(env),null)
 assert.equal(readFixtureSourceConfiguration({...env,CRM_WHATSAPP_FLOW_FIXTURE_SOURCE_READ_APPROVED:'false'}),null)
 await assert.rejects(readFixtureAuthorityLedger(source,{async current(){return {caseRef:'LAB-WF-000000000000',scopeDigest:'a'.repeat(64)}}}),/UNVERIFIED/)
})
