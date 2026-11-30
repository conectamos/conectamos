import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";
import { MessageChannel } from "node:worker_threads";
import { compile, hookProbe } from "./helpers/crm-ui-harness.mjs";
import { fixture } from "./crm-test-helpers.mjs";

function notificationProbe({ storage = new Map() } = {}) {
  const timers = new Map(), windowEvents = new Map(), documentEvents = new Map();
  const tones = [], peaks = [], system = [], responses = [];
  let timerId = 0;
  const document = {
    visibilityState: "visible",
    addEventListener(name, handler) { documentEvents.set(name, handler); },
    removeEventListener(name) { documentEvents.delete(name); },
  };
  const audioNode = { connect: () => audioNode, disconnect() {} };
  class AudioContext {
    state = "suspended";
    currentTime = 0;
    destination = audioNode;
    async resume() { this.state = "running"; }
    async close() { this.state = "closed"; }
    createOscillator() {
      const oscillator = { ...audioNode, frequency: {}, start() { tones.push(oscillator.frequency.value); }, stop() {} };
      return oscillator;
    }
    createGain() {
      return { ...audioNode, gain: { setValueAtTime() {}, exponentialRampToValueAtTime(value) { if (value > 0.01) peaks.push(value); } } };
    }
  }
  class Notification {
    static permission = "granted";
    constructor(title, options) { system.push({ title, ...options }); }
  }
  const window = {
    AudioContext, Notification, navigator: { locks: { request: async (_key, claim) => claim() } },
    localStorage: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, value); },
    },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(name, handle) { windowEvents.set(name, handle); },
    removeEventListener(name) { windowEvents.delete(name); },
  };
  const probe = hookProbe("app/dashboard/crm/mensajes/use-internal-notifications.ts", 12, {}, {
    window, document, fetch: async (url, request) => {
      assert.equal(url, "/api/crm/internos?summary=1");
      assert.equal(request.headers["X-CRM-Internal-Profile"], "12");
      assert.ok(responses.length, "No unexpected poll");
      return responses.shift();
    },
  }, [], "useInternalNotifications");
  const summarize = (unreadCount, receivedCount) => ({ ok: true, status: 200, json: async () => ({ unreadCount, receivedCount }) });
  return {
    tones, peaks, system, view: () => probe.tree(),
    async start(unread, received) {
      responses.push(summarize(unread, received));
      probe.tree();
      const stop = probe.effects[0].callback();
      await probe.flush();
      return stop;
    },
    activateAudio: () => windowEvents.get("click")?.(),
    async poll(unread, received, visibility = "visible") {
      responses.push(summarize(unread, received));
      document.visibilityState = visibility;
      const timer = [...timers].find(([, item]) => item.delay === 6_000 || item.delay === 20_000);
      assert.ok(timer, "Notification refresh is scheduled");
      timers.delete(timer[0]);
      timer[1].callback();
      await probe.flush();
    },
  };
}

test("new messages sound once even when already read, while old history and identical polls are quiet", async () => {
  const probe = notificationProbe();
  const stop = await probe.start(2, 8);
  assert.equal(probe.view().unread, 2);
  assert.equal(probe.view().notice, null);
  probe.activateAudio();
  await probe.poll(0, 9);
  assert.equal(probe.view().unread, 0);
  assert.equal(probe.view().notice.text, "Nuevo mensaje interno");
  assert.equal(probe.tones.length, 2);
  assert.equal(probe.peaks.length, 2);
  assert.ok(probe.peaks.every(level => level > 0.7 && level < 1));
  await probe.poll(0, 9);
  assert.equal(probe.tones.length, 2);
  await probe.poll(2, 11);
  assert.equal(probe.view().notice.text, "2 mensajes internos nuevos");
  assert.equal(probe.tones.length, 6);
  assert.deepEqual(probe.system, []);
  stop();
});

test("a background tab alerts through permitted system notifications with generic text and only one tab chimes", async () => {
  const storage = new Map();
  const first = notificationProbe({ storage }), second = notificationProbe({ storage });
  const stopFirst = await first.start(0, 7), stopSecond = await second.start(0, 7);
  first.activateAudio();
  second.activateAudio();
  await first.poll(1, 8, "hidden");
  await second.poll(1, 8);
  assert.equal(first.system[0].body, "Tienes un mensaje interno nuevo.");
  assert.equal(first.system[0].silent, true);
  assert.equal(first.tones.length, 2);
  assert.equal(second.view().unread, 1);
  assert.equal(second.view().notice, null);
  assert.deepEqual(second.tones, []);
  stopFirst();
  stopSecond();
});

test("mobile push enrollment accepts supported encrypted subscription addresses only", () => {
  const { internalPushSubscription } = compile("lib/crm-internal-push.ts", {
    "server-only": {}, "web-push": {}, "@/lib/prisma": {}, "@/lib/access-control": {},
    "./crm-core": { CrmError: Error }, "./crm-internal-access": {},
  });
  const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
  for (const endpoint of [
    "https://fcm.googleapis.com/wp/test-token", "https://fcm.googleapis.com/fcm/send/test-token",
    "https://updates.push.services.mozilla.com/wpush/v2/test-token", "https://web.push.apple.com/test-token",
    "https://wns1.notify.windows.com/w/?token=test-token",
  ]) {
    assert.deepEqual(internalPushSubscription({ endpoint, keys }), { endpoint, ...keys });
  }
  for (const endpoint of [
    "https://connect.invalid/test-token", "https://fcm.googleapis.com.evil.invalid/wp/test-token",
    "https://fcm.googleapis.com:5000/wp/test-token", "https://fcm.googleapis.com/other/test-token",
    "https://unauthorized@fcm.googleapis.com/wp/test-token", "http://fcm.googleapis.com/wp/test-token",
  ]) {
    assert.throws(() => internalPushSubscription({ endpoint, keys }), /suscripción/);
  }
});

test("the app worker displays generic system notices and opens only the chat app", async () => {
  const events = new Map(), notices = [], opened = [];
  let windows = [];
  const worker = readFileSync(new URL("../public/mensajes-internos/push-sw.js", import.meta.url), "utf8");
  runInNewContext(worker, { URL, MessageChannel, setTimeout, clearTimeout, self: {
    addEventListener: (event, callback) => events.set(event, callback),
    registration: { showNotification: async (...args) => notices.push(args) },
  }, clients: { matchAll: async () => windows, openWindow: path => opened.push(path) } });
  let pending;
  const waitUntil = promise => { pending = promise; };
  events.get("push")({ data: { json: () => ({ messageId: "11111111-1111-4111-8111-111111111111", text: "Nunca mostrar este texto", url: "https://example.invalid" }) }, waitUntil });
  await pending;
  assert.equal(notices[0][1].body, "Tienes un mensaje interno nuevo.");
  assert.equal(notices[0][1].silent, undefined);
  assert.match(notices[0][1].tag, /11111111/);
  assert.doesNotMatch(JSON.stringify(notices), /Nunca mostrar|example.invalid/);
  events.get("notificationclick")({ notification: { close() {} }, waitUntil });
  await pending;
  assert.deepEqual(opened, ["/mensajes-internos"]);
  windows = [{
    visibilityState: "visible", url: "https://conectamos.app/mensajes-internos",
    postMessage({ type }, [reply]) {
      assert.equal(type, "internal-chat-audio-status");
      reply.postMessage(true);
      reply.close();
    },
  }];
  events.get("push")({ data: { json: () => ({ messageId: "22222222-2222-4222-8222-222222222222" }) }, waitUntil });
  await pending;
  assert.equal(notices[1][1].silent, true);
  windows[0].postMessage = (_message, [reply]) => { reply.postMessage(false); reply.close(); };
  events.get("push")({ data: { json: () => ({ messageId: "33333333-3333-4333-8333-333333333333" }) }, waitUntil });
  await pending;
  assert.equal(notices[2][1].silent, undefined);
});

test("push is tied to the authorized mobile session and does not include chat contents", async t => {
  const { db } = await fixture(t);
  await db.exec(`ALTER TABLE "Usuario" ADD COLUMN "claveHash" text;
    ALTER TABLE "PerfilVendedor" ADD COLUMN "pinHash" text, ADD COLUMN "debeCambiarPin" boolean NOT NULL DEFAULT false;`);
  for (const file of ["apply-crm-internal-schema.sql", "apply-crm-internal-push-schema.sql"]) {
    await db.exec(readFileSync(new URL(`../scripts/${file}`, import.meta.url), "utf8"));
  }
  const query = (database, strings, params) => database.query(strings.reduce((sql, part, i) => sql + (i ? `$${i}` : "") + part, ""), params);
  function adapter(database) {
    return {
      $queryRaw: async (strings, ...params) => (await query(database, strings, params)).rows,
      $executeRaw: async (strings, ...params) => (await query(database, strings, params)).affectedRows,
      $transaction: callback => database.transaction(tx => callback(adapter(tx))),
    };
  }
  const delivered = [];
  const push = compile("lib/crm-internal-push.ts", {
    "server-only": {}, "web-push": { sendNotification: async (_destination, payload) => delivered.push(JSON.parse(payload)) },
    "@/lib/prisma": adapter(db), "@/lib/access-control": { esPerfilBodega: () => false, esRolBodega: () => false, esSedeBodegaPrincipal: () => false },
    "./crm-core": { CrmError: Error }, "./crm-internal-access": { crmInternalRole: () => "seller" },
  }, { process: { env: { WEB_PUSH_PUBLIC_KEY: "A".repeat(87), WEB_PUSH_PRIVATE_KEY: "A".repeat(43), WEB_PUSH_SUBJECT: "mailto:test@example.invalid" } } });
  const actor = { profileId: 10, sessionKey: randomUUID() }, messageId = randomUUID();
  await db.query(`INSERT INTO crm_internal_mobile_sessions ("profileId","userId","sessionKey","credentialTag","expiresAt")
    VALUES (10,2,$1,sha256(convert_to(jsonb_build_array(NULL,NULL)::text,'UTF8')),now()+interval '1 day')`, [actor.sessionKey]);
  await db.query(`INSERT INTO "CrmInternalMessage" (id,"senderId","recipientId",text,"requestId") VALUES ($1,11,10,'Contenido privado',gen_random_uuid())`, [messageId]);
  assert.equal(await push.internalPushEnabled(actor), false);
  await push.setInternalPush(actor, { endpoint: "https://fcm.googleapis.com/wp/test-token", p256dh: "mock", auth: "mock" });
  assert.equal(await push.internalPushEnabled(actor), true);

  await push.deliverInternalPush(10, messageId);
  assert.deepEqual(delivered, [{ messageId }]);
  await db.query(`UPDATE "PerfilVendedor" SET "debeCambiarPin"=true WHERE id=10`);
  await push.deliverInternalPush(10, messageId);
  assert.equal(delivered.length, 1);
  await db.query(`UPDATE "PerfilVendedor" SET "debeCambiarPin"=false WHERE id=10`);
  await db.query(`DELETE FROM crm_internal_mobile_sessions WHERE "profileId"=10`);
  assert.equal(await push.internalPushEnabled(actor), false);
  await push.deliverInternalPush(10, messageId);
  assert.equal(delivered.length, 1);
});
