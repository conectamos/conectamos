import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { createJiti } from 'jiti';
import { adapter, admin, advisor, other, auditor, directAuditor, fixture, root } from './crm-test-helpers.mjs';

const jiti = createJiti(import.meta.url, {
  alias: { '@': root, 'server-only': path.join(root, 'node_modules/next/dist/compiled/server-only/empty.js') },
});
const { loadCrmDailyReport } = await jiti.import('../lib/crm-daily-report.ts');

test('daily report counts actual assignments, sale stage changes and confirmed advisor replies in Bogotá', async t => {
  const f = await fixture(t);
  await f.connect(advisor);
  await f.connect(other);
  const db = adapter(f.db);
  const report = (actor = admin, date) => loadCrmDailyReport(actor, date, db, f.now());
  const conversation = async phone => {
    await f.ingest([f.inbound(phone)]);
    return (await f.db.query(`SELECT id FROM "CrmConversation" WHERE "contactId"=$1`, [phone])).rows[0].id;
  };
  const send = async (actor, id, delivery) => {
    const { conversation: { version } } = await f.store.detail(actor, id);
    const requestId = randomUUID();
    const reply = await f.store.queueReply(actor, id, { requestId, version, text: 'Respuesta de prueba' });
    if (delivery === 'queued') return;
    const { reply: { leaseToken } } = await f.store.claimReply(actor, id, requestId);
    await f.store.beforeSend(actor, reply.id, leaseToken);
    await f.store.acceptReply(reply.id, leaseToken, `wamid.report_${reply.id}`);
  };

  const older = await conversation('573000000001');
  await f.act(admin, older, 'assign', { profileId: advisor.profileId });
  f.advance(14 * 60 * 60 * 1000);
  await f.refreshSessions();
  await f.store.presence(advisor, { available: true });
  await f.store.presence(other, { available: true });
  const { assignmentPolicy } = await f.list();
  await f.store.setAssignmentPolicy(admin, { mode: 'automatic', version: assignmentPolicy.version, requestId: randomUUID() });

  const answered = await conversation('573000000002');
  await send(advisor, answered, 'confirmed');
  f.advance(1000);
  await f.act(auditor, answered, 'assign', { profileId: advisor.profileId });
  const reassigned = await conversation('573000000003');
  await send(other, reassigned, 'confirmed');
  f.advance(1000);
  await f.act(auditor, reassigned, 'assign', { profileId: advisor.profileId });
  await send(advisor, reassigned, 'queued');
  const corrected = await conversation('573000000004');
  await f.act(admin, corrected, 'stage', { stage: 'venta_realizada' });
  await f.act(admin, corrected, 'stage', { stage: 'venta_no_concretada' });
  await f.act(advisor, older, 'stage', { stage: 'venta_realizada' });
  await f.act(advisor, answered, 'stage', { stage: 'venta_realizada' });
  await f.act(advisor, answered, 'stage', { stage: 'venta_realizada' });
  await f.ingest([], { echoes: [{
    id: 'wamid.report_mobile', to: '573000000004', phone: '+573000000004',
    timestamp: f.now().toISOString(), type: 'text', text: 'Respuesta desde el celular',
  }] });
  f.advance(1000);

  const current = await report();
  assert.deepEqual(current, {
    date: '2026-11-29', timeZone: 'America/Bogota', asOf: f.now().toISOString(),
    totals: { assigned: 3, sales: 2, unanswered: 2 },
    advisors: [{ profileId: advisor.profileId, name: 'Asesor A', assigned: 3, sales: 2, unanswered: 2 }],
  });
  assert.deepEqual(await report(directAuditor), current);
  await assert.rejects(report(advisor), { status: 403 });
  await assert.rejects(report({ ...advisor, central: true }), { status: 403 });
  await assert.rejects(report(admin, '2026-11-31'), { status: 400 });
  await assert.rejects(report(admin, '2026-11-30'), { status: 400 });
  const previous = await report(admin, '2026-11-28');
  assert.equal(previous.asOf, '2026-11-29T05:00:00.000Z');
  assert.deepEqual(previous.totals, { assigned: 1, sales: 0, unanswered: 1 });
});
