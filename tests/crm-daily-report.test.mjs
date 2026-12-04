import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { createJiti } from 'jiti';
import { adapter, admin, advisor, other, auditor, directAuditor, fixture, root } from './crm-test-helpers.mjs';

const jiti = createJiti(import.meta.url, {
  alias: { '@': root, 'server-only': path.join(root, 'node_modules/next/dist/compiled/server-only/empty.js') },
});
const { loadCrmDailyReport, loadCrmReportRange } = await jiti.import('../lib/crm-daily-report.ts');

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

test('date ranges include both Bogotá dates, use the last assignment across days and respect the cutoff', async t => {
  const f = await fixture(t);
  await f.connect(advisor);
  await f.connect(other);
  const db = adapter(f.db);
  const report = (from, to, actor = admin) => loadCrmReportRange(actor, from, to, db, f.now());
  const conversation = async phone => {
    await f.ingest([f.inbound(phone)]);
    return (await f.db.query(`SELECT id FROM "CrmConversation" WHERE "contactId"=$1`, [phone])).rows[0].id;
  };
  const respond = async (actor, id) => {
    const { conversation: { version } } = await f.store.detail(actor, id);
    const requestId = randomUUID();
    const reply = await f.store.queueReply(actor, id, { requestId, version, text: 'Respuesta confirmada' });
    const { reply: { leaseToken } } = await f.store.claimReply(actor, id, requestId);
    await f.store.beforeSend(actor, reply.id, leaseToken);
    await f.store.acceptReply(reply.id, leaseToken, `wamid.range_${reply.id}`);
  };

  // November 29 in UTC is still November 28 in Bogotá until 05:00 UTC.
  f.advance(14 * 60 * 60 * 1000 - 1000);
  await f.refreshSessions();
  const moved = await conversation('573000000011');
  const corrected = await conversation('573000000012');
  await f.act(admin, moved, 'assign', { profileId: advisor.profileId });
  await f.act(admin, corrected, 'assign', { profileId: advisor.profileId });
  await f.act(advisor, corrected, 'stage', { stage: 'venta_realizada' });

  f.advance(1000);
  await f.act(admin, moved, 'assign', { profileId: other.profileId });
  const unanswered = await conversation('573000000013');
  await f.act(admin, unanswered, 'assign', { profileId: advisor.profileId });
  f.advance(1000);
  await respond(other, moved);
  await respond(advisor, corrected);
  await f.act(other, moved, 'stage', { stage: 'venta_realizada' });
  await f.act(advisor, corrected, 'stage', { stage: 'venta_no_concretada' });

  f.advance(24 * 60 * 60 * 1000 - 1000);
  await f.refreshSessions();
  await f.ingest([f.inbound('573000000013')]);
  await respond(advisor, unanswered);
  await f.act(other, moved, 'stage', { stage: 'venta_no_concretada' });
  const outside = await conversation('573000000014');
  await f.act(admin, outside, 'assign', { profileId: advisor.profileId });
  f.advance(1000);

  const result = await report('2026-11-28', '2026-11-29');
  assert.deepEqual(result, {
    from: '2026-11-28', to: '2026-11-29', timeZone: 'America/Bogota', asOf: '2026-11-30T05:00:00.000Z',
    totals: { assigned: 3, sales: 1, unanswered: 1 },
    advisors: [
      { profileId: other.profileId, name: 'Asesor B', assigned: 1, sales: 1, unanswered: 0 },
      { profileId: advisor.profileId, name: 'Asesor A', assigned: 2, sales: 0, unanswered: 1 },
    ],
  });
  assert.deepEqual(await report('2026-11-28', '2026-11-29', auditor), result);
  assert.deepEqual((await report('2026-11-28', '2026-11-28')).totals, { assigned: 2, sales: 1, unanswered: 2 });
  const includingToday = await report('2026-11-28', '2026-11-30');
  assert.equal(includingToday.asOf, f.now().toISOString());
  assert.deepEqual(includingToday.totals, { assigned: 4, sales: 0, unanswered: 1 });
  await assert.rejects(report('2026-11-29', '2026-11-28'), /Desde debe ser anterior o igual/);
  await assert.rejects(report('2026-11-28', '2026-12-01'), { status: 400 });
  await assert.rejects(report('2026-02-30', '2026-11-29'), { status: 400 });
  await assert.rejects(report('2026-11-28', '2026-02-30'), { status: 400 });
  await assert.rejects(report('2026-11-28', '2026-11-29', advisor), { status: 403 });
});
