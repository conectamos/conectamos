import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createJiti } from "jiti";
import { adapter, admin, advisor, fixture, other, root } from "./crm-test-helpers.mjs";
import { modules } from "./invoice-payments-test-helpers.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { captureToken, createCrmPhotoCaptureStore } = await jiti.import("../lib/crm-photo-capture.ts");
const schema = readFileSync(path.join(root, "scripts/apply-crm-photo-capture-schema.sql"), "utf8");
const photo = { mimeType: "image/png", bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2uoAAAAASUVORK5CYII=", "base64") };

async function arrange(t) {
  const f = await fixture(t);
  await f.db.exec(schema);
  await f.db.exec(schema);
  await f.store.setAdvisor(admin, { profileId: advisor.profileId, enabled: true });
  await f.store.setAdvisor(admin, { profileId: other.profileId, enabled: true });
  await f.ingest([f.inbound()]);
  const [chat] = (await f.list()).conversations;
  await f.act(admin, chat.id, "assign", { profileId: advisor.profileId });
  return { f, capture: createCrmPhotoCaptureStore(adapter(f.db), f.now), target: { kind: "conversation", targetId: chat.id } };
}

test("la captura se guarda como borrador privado, autentica el token y repite el mismo UUID sin otra foto", async t => {
  const { f, capture, target } = await arrange(t);
  await assert.rejects(capture.create(other, target), { status: 404 });
  const link = await capture.create(advisor, target);
  assert.equal(captureToken(`Bearer ${link.token}`), link.token);
  assert.throws(() => captureToken(`Bearer ${link.token}/`), { status: 403 });
  const stored = (await f.db.query('SELECT "tokenHash","sessionHash" FROM "CrmPhotoCapture"')).rows[0];
  assert.match(stored.tokenHash, /^[a-f0-9]{64}$/);
  assert.notEqual(stored.tokenHash, link.token);
  assert.notEqual(stored.sessionHash, advisor.sessionKey);
  const attempt = randomUUID();
  assert.deepEqual(await capture.upload(link.token, attempt, photo), { count: 1 });
  assert.deepEqual(await capture.upload(link.token, attempt, photo), { count: 1 });
  await assert.rejects(capture.upload(link.token, randomUUID(), { ...photo, mimeType: "image/gif" }), { status: 415 });
  await assert.rejects(capture.upload(link.token, randomUUID(), { ...photo, bytes: new Uint8Array(5 * 1024 * 1024 + 1) }), { status: 413 });
  const [saved] = await capture.list(advisor, target);
  assert.equal(saved.mimeType, "image/png");
  assert.deepEqual(Buffer.from((await capture.photo(advisor, saved.id)).bytes), photo.bytes);
  await assert.rejects(capture.photo(admin, saved.id), { status: 404 });
  assert.equal((await f.store.detail(advisor, target.targetId)).messages.length, 1);
});

test("captureId separa dos QR del mismo destino y conserva la privacidad por perfil y la recuperación anterior", async t => {
  const { f, capture, target } = await arrange(t);
  const first = await capture.create(advisor, target);
  assert.match(first.captureId, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i);
  await capture.upload(first.token, randomUUID(), photo);
  const [firstPhoto] = await capture.list(advisor, target, first.captureId);
  assert.equal((await f.db.query('SELECT id FROM "CrmPhotoCapture" WHERE id=$1', [first.captureId])).rows[0].id, first.captureId);
  f.advance(1000);
  const second = await capture.create(advisor, target);
  assert.notEqual(second.captureId, first.captureId);
  await capture.upload(second.token, randomUUID(), photo);
  const [secondPhoto] = await capture.list(advisor, target, second.captureId);
  assert.notEqual(secondPhoto.id, firstPhoto.id);
  assert.deepEqual((await capture.list(advisor, target, first.captureId)).map(row => row.id), [firstPhoto.id]);
  assert.deepEqual((await capture.list(advisor, target, second.captureId)).map(row => row.id), [secondPhoto.id]);
  assert.deepEqual(new Set((await capture.list(advisor, target)).map(row => row.id)), new Set([firstPhoto.id, secondPhoto.id]));
  const administrator = await capture.create(admin, target);
  await capture.upload(administrator.token, randomUUID(), photo);
  assert.deepEqual(await capture.list(advisor, target, administrator.captureId), []);
  assert.deepEqual(await capture.list(admin, target, second.captureId), []);
  await assert.rejects(capture.list(other, target, second.captureId), { status: 404 });
  await assert.rejects(capture.list(advisor, target, 'invalid-capture'), { status: 400 });
});

test("el filtro captureId se aplica antes del límite de fotos y no queda oculto por otros QR del mismo chat", async t => {
  const { f, capture, target } = await arrange(t);
  const oldest = await capture.create(advisor, target);
  await capture.upload(oldest.token, randomUUID(), photo);
  const [saved] = await capture.list(advisor, target, oldest.captureId);
  for (let ticket = 0; ticket < 4; ticket++) {
    f.advance(1000);
    const current = await capture.create(advisor, target);
    for (let number = 0; number < 6; number++) await capture.upload(current.token, randomUUID(), photo);
  }
  const recent = await capture.list(advisor, target);
  assert.equal(recent.length, 24);
  assert.equal(recent.some(row => row.id === saved.id), false);
  assert.deepEqual((await capture.list(advisor, target, oldest.captureId)).map(row => row.id), [saved.id]);
});

test("renovar el QR, superar el límite, reasignar o cerrar sesión impide cargas indebidas", async t => {
  const { f, capture, target } = await arrange(t);
  const old = await capture.create(advisor, target);
  const active = await capture.create(advisor, target);
  await assert.rejects(capture.authorizeUpload(old.token), { status: 410 });
  for (let number = 1; number <= 6; number++) {
    assert.deepEqual(await capture.upload(active.token, randomUUID(), photo), { count: number });
  }
  await assert.rejects(capture.upload(active.token, randomUUID(), photo), { code: "CAPTURE_LIMIT_REACHED" });
  const [saved] = await capture.list(advisor, target);
  await f.act(admin, target.targetId, "assign", { profileId: other.profileId });
  await assert.rejects(capture.authorizeUpload(active.token), { status: 403, code: "CAPTURE_SCOPE_CHANGED" });
  assert.deepEqual(await capture.list(other, target), []);
  await assert.rejects(capture.photo(advisor, saved.id), { status: 404 });
  const next = await capture.create(other, target);
  await f.db.query('UPDATE "PerfilVendedor" SET "activeSessionKey"=$2 WHERE id=$1', [other.profileId, "replacement-session"]);
  await assert.rejects(capture.authorizeUpload(next.token), { status: 403 });
});

test("el QR vence a los diez minutos y las fotos borrador dejan de estar disponibles a las 24 horas", async t => {
  const { f, capture, target } = await arrange(t);
  const link = await capture.create(advisor, target);
  await capture.upload(link.token, randomUUID(), photo);
  f.advance(10 * 60_000);
  await assert.rejects(capture.authorizeUpload(link.token), { status: 410 });
  assert.equal((await capture.list(advisor, target)).length, 1);
  f.advance(24 * 60 * 60_000);
  await f.refreshSessions();
  assert.deepEqual(await capture.list(advisor, target), []);
  await capture.create(advisor, target);
  assert.equal((await f.db.query('SELECT COUNT(*)::integer count FROM "CrmCapturedPhoto"')).rows[0].count, 0);
});

test("las fotos de grupo pertenecen a su canal y perfil incluso si cambia la cuenta configurada", async t => {
  const { capture } = await arrange(t);
  const target = { kind: "group", targetId: "grupo-captura-fixture" };
  const settings = {
    CRM_WHATSAPP_GROUPS_WABA_ID: "33000000000002", CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID: "22000000000002",
    CRM_WHATSAPP_GROUPS_GROUP_ID: target.targetId, CRM_WHATSAPP_GROUPS_NAME: "Grupo de prueba",
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const groupLink = await capture.create(advisor, target);
  await capture.upload(groupLink.token, randomUUID(), photo);
  const [saved] = await capture.list(advisor, target, groupLink.captureId);
  assert.equal(saved.size, photo.bytes.length);
  assert.deepEqual(await capture.list(other, target, groupLink.captureId), []);
  process.env.CRM_WHATSAPP_GROUPS_WABA_ID = "33000000000003";
  await assert.rejects(capture.authorizeUpload(groupLink.token), { code: "CAPTURE_SCOPE_CHANGED" });
  assert.deepEqual(await capture.list(advisor, target, groupLink.captureId), []);
  await assert.rejects(capture.photo(advisor, saved.id), { status: 404 });
});

test("el borrado de una conversación elimina sus fotos temporales y revoca el QR", async t => {
  const { f, capture, target } = await arrange(t);
  const link = await capture.create(advisor, target);
  await capture.upload(link.token, randomUUID(), photo);
  const { conversation } = await f.store.detail(admin, target.targetId);
  await f.store.deleteConversation(admin, target.targetId, { version: conversation.version, requestId: randomUUID(), confirmation: "ELIMINAR" });
  assert.equal((await f.db.query('SELECT COUNT(*)::integer count FROM "CrmCapturedPhoto"')).rows[0].count, 0);
  await assert.rejects(capture.authorizeUpload(link.token), { status: 403 });
});

test("API entrega captureId de servidor y valida el filtro opcional sin aceptar tickets o actores impuestos", async () => {
  const id=randomUUID(),captureId=randomUUID(),calls=[],session={id:2,sedeId:1,nombre:'Asesor de prueba',activo:true,rolNombre:'ADMIN',perfilTipo:'VENDEDOR',perfilId:10,sessionKey:'private-session'};
  const loader=modules({}, {session,mocks:{'server-only':{},qrcode:{async toDataURL(){return 'data:image/png;base64,cXI=';}},'@/lib/crm-photo-capture':{
    parseCrmPhotoTarget:(kind,targetId)=>({kind,targetId}),
    crmPhotoCapture:{async create(actor,target){calls.push({action:'create',actor,target});return {captureId,token:'A'.repeat(43),uploadUntil:'2026-11-28T15:10:00Z'};},
      async list(actor,target,requested){calls.push({action:'list',actor,target,captureId:requested});return [];}}
  }}});
  const route=loader.load('app/api/crm/photo-capture/route.ts'),base=`https://conectamos.test/api/crm/photo-capture?kind=conversation&targetId=${id}`;
  assert.equal((await route.GET(new Request(base))).status,200);assert.equal(calls.at(-1).captureId,undefined);
  assert.equal((await route.GET(new Request(`${base}&captureId=${captureId}`))).status,200);
  assert.equal(calls.at(-1).captureId,captureId);assert.equal(calls.at(-1).actor.key,'profile:10');assert.deepEqual(calls.at(-1).target,{kind:'conversation',targetId:id});
  const previous=calls.length;
  for(const suffix of ['&captureId=bad','&captureId=',`&captureId=${captureId}&captureId=${captureId}`,`&captureId=${captureId}&actorKey=admin:1`])assert.equal((await route.GET(new Request(base+suffix))).status,400);
  assert.equal(calls.length,previous);
  const post=body=>new Request('https://conectamos.test/api/crm/photo-capture',{method:'POST',headers:{origin:'https://conectamos.test','content-type':'application/json'},body:JSON.stringify(body)});
  const response=await route.POST(post({kind:'conversation',targetId:id}));assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{captureId,qrImage:'data:image/png;base64,cXI=',uploadUntil:'2026-11-28T15:10:00Z'});
  assert.equal((await route.POST(post({kind:'conversation',targetId:id,captureId:randomUUID()}))).status,400);
});
