// Broker adapted from FINSERPAY atencion-realtime: one LISTEN connection per process.
import "server-only";
import { Client } from "pg";
import { CrmError } from "./crm-core";
import type { CrmActor } from "./crm-types";
export const CRM_REALTIME_CHANNEL = "conectamos_crm_changes";
export type CrmRealtimeChange = { conversationId:string; previousProfileId:number|null; currentProfileId:number|null };
type BrokerEvent = {kind:"connected"}|{kind:"disconnected"}|{kind:"team"}|{kind:"groups"}|{kind:"change";change:CrmRealtimeChange};
type Subscriber = (event:BrokerEvent)=>void;
type ListenClient = {
  connect():Promise<unknown>; query(sql:string):Promise<unknown>; end():Promise<unknown>;
  on(event:"notification",listener:(message:{channel:string;payload?:string})=>void):unknown;
  on(event:"error"|"end",listener:()=>void):unknown;
};
export type CrmRealtimeBroker = {subscribe(listener:Subscriber):()=>void;connected():boolean;close():void};
export function parseCrmRealtimeChange(payload:string|undefined):CrmRealtimeChange|null {
  if(!payload || payload.length>1024)return null;
  try {
    const value=JSON.parse(payload);
    const profile=(v:unknown)=>v===null || Number.isSafeInteger(v)&&Number(v)>0;
    if(!value || typeof value!=="object" || !/^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value.conversationId) ||
      !profile(value.previousProfileId)||!profile(value.currentProfileId))return null;
    return {conversationId:value.conversationId,previousProfileId:value.previousProfileId,currentProfileId:value.currentProfileId};
  }catch{return null;}
}
function sharedInvalidation(payload: string | undefined): "team" | "groups" | null {
  if (!payload || payload.length > 128) return null;
  try {
    const value = JSON.parse(payload);
    return value && typeof value === "object" && Object.keys(value).length === 1 && (value.kind === "team" || value.kind === "groups")
      ? value.kind : null;
  } catch { return null; }
}
export function createCrmRealtimeBroker(options: { createClient: () => ListenClient; retryMs?: number; random?: () => number }): CrmRealtimeBroker {
  const subscribers = new Set<Subscriber>();
  let client: ListenClient | null = null;
  let ready = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let health: ReturnType<typeof setInterval> | null = null;
  let attempts = 0;
  const emit = (event: BrokerEvent) => { for (const subscriber of subscribers) { try { subscriber(event); } catch { /* A closed HTTP stream cannot break the broker. */ } } };
  const stop = () => {
    if (retry) clearTimeout(retry); retry = null;
    if (idle) clearTimeout(idle); idle = null;
    if (health) clearInterval(health); health = null;
    const previous = client; client = null; ready = false;
    if (previous) void previous.end().catch(() => undefined);
  };
  function reconnect() {
    if (!subscribers.size || retry) return;
    const delay = Math.min(30_000, (options.retryMs ?? 1000) * 2 ** Math.min(attempts++, 5)) * (0.8 + (options.random ?? Math.random)() * 0.4);
    retry = setTimeout(() => { retry = null; void connect(); }, delay); retry.unref?.();
  }
  async function connect() {
    if (client || !subscribers.size) return;
    let next: ListenClient;
    try { next = options.createClient(); } catch { emit({ kind: "disconnected" }); reconnect(); return; }
    client = next;
    const lost = () => {
      if (client !== next) return;
      if (health) clearInterval(health); health = null;
      client = null; ready = false; emit({ kind: "disconnected" });
      void next.end().catch(() => undefined); reconnect();
    };
    next.on("error", lost); next.on("end", lost);
    next.on("notification", message => {
      if (client !== next || !ready || message.channel !== CRM_REALTIME_CHANNEL) return;
      const kind = sharedInvalidation(message.payload);
      if (kind) { emit({ kind }); return; }
      const change = parseCrmRealtimeChange(message.payload);
      if (change) emit({ kind: "change", change });
    });
    try {
      await next.connect();
      if (client !== next) { void next.end().catch(() => undefined); return; }
      await next.query(`LISTEN ${CRM_REALTIME_CHANNEL}`);
      if (client !== next) return;
      ready = true; attempts = 0; emit({ kind: "connected" });
      let probing = false;
      health = setInterval(() => {
        if (probing || client !== next) return;
        probing = true;
        void next.query("SELECT 1").catch(lost).finally(() => { probing = false; });
      }, 20_000);
      health.unref?.();
    } catch { lost(); }
  }
  return {
    connected: () => ready,
    subscribe(listener) {
      if (subscribers.size >= 500) throw new CrmError("Hay demasiadas conexiones de atención. Intenta de nuevo.", 429);
      if (idle) clearTimeout(idle); idle = null;
      subscribers.add(listener);
      if (ready) queueMicrotask(() => { if (subscribers.has(listener) && ready) listener({ kind: "connected" }); });
      else void connect();
      return () => {
        subscribers.delete(listener);
        if (!subscribers.size) { idle = setTimeout(stop, 2000); idle.unref?.(); }
      };
    },
    close() { stop(); subscribers.clear(); },
  };
}

const globals = globalThis as typeof globalThis & { crmRealtimeBroker?: CrmRealtimeBroker };
export function getCrmRealtimeBroker(): CrmRealtimeBroker {
  if (!globals.crmRealtimeBroker) globals.crmRealtimeBroker = createCrmRealtimeBroker({
    createClient: () => {
      if (!process.env.DATABASE_URL) throw new CrmError("La actualización en vivo no está configurada.", 503);
      return new Client({ connectionString: process.env.DATABASE_URL, application_name: "conectamos-crm-events",
        connectionTimeoutMillis: 10_000, query_timeout: 10_000, keepAlive: true, keepAliveInitialDelayMillis: 10_000 });
    },
  });
  return globals.crmRealtimeBroker;
}

/** Frames contain invalidations only. Auth is checked before each batch and heartbeat. */
export function createCrmRealtimeStream(options: {
  actor: CrmActor; signal: AbortSignal; broker: CrmRealtimeBroker; authorize: () => Promise<void>;
  authorizeGroups?: () => Promise<void>;
  heartbeatMs?: number; lifetimeMs?: number;
}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder(); let cleanup = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false, flushing = false, invalidation = false, ready = false, degraded = false, beat = false;
      let groups = false, teamChanged = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe = () => {};
      const close = () => {
        if (closed) return; closed = true; unsubscribe();
        if (timer) clearTimeout(timer);
        clearInterval(heartbeat); clearTimeout(lifetime); options.signal.removeEventListener("abort", close);
        try { controller.close(); } catch { /* Already cancelled. */ }
      };
      const send = (name: string, data: object) => {
        if (closed) return;
        if (controller.desiredSize !== null && controller.desiredSize <= 0) { close(); return; }
        controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      const schedule = () => { if (!closed && !timer && !flushing) timer = setTimeout(() => { timer = undefined; void flush(); }, 40); };
      async function flush() {
        if (closed || flushing) return; flushing = true;
        const frame = { invalidation, ready, degraded, beat, groups, teamChanged };
        invalidation = ready = degraded = beat = groups = teamChanged = false;
        try {
          await options.authorize();
          if (closed) return;
          if (frame.degraded || !options.broker.connected()) send("degraded", {});
          if (frame.ready && options.broker.connected()) send("ready", { connected: true });
          if (frame.invalidation || frame.ready) send("invalidate", {});
          if (options.authorizeGroups && frame.teamChanged) send("groups", {});
          else if (options.authorizeGroups && frame.groups) {
            // A group event has no payload, and its occurrence is only sent to eligible actors.
            const allowed = await options.authorizeGroups().then(() => true, () => false);
            if (allowed) send("groups", {});
          }
          if (frame.beat) send("heartbeat", { at: new Date().toISOString(), connected: options.broker.connected() });
        } catch (error) {
          send(error instanceof CrmError && [401, 403].includes(error.status) ? "unauthorized" : "degraded", {}); close();
        } finally { flushing = false; if (invalidation || ready || degraded || beat || groups || teamChanged) schedule(); }
      }
      const heartbeat = setInterval(() => { beat = true; schedule(); }, options.heartbeatMs ?? 15_000);
      const lifetime = setTimeout(close, options.lifetimeMs ?? 240_000);
      cleanup = close; options.signal.addEventListener("abort", close, { once: true });
      if (options.signal.aborted) { close(); return; }
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      try {
        unsubscribe = options.broker.subscribe(event => {
          if (event.kind === "connected") ready = true;
          else if (event.kind === "disconnected") degraded = true;
          else if (event.kind === "team") { if (options.actor.central) invalidation = true; teamChanged = Boolean(options.authorizeGroups); }
          else if (event.kind === "groups") { if (!options.authorizeGroups) return; groups = true; }
          else if (options.actor.central || options.actor.profileId !== null && [event.change.previousProfileId, event.change.currentProfileId].includes(options.actor.profileId)) invalidation = true;
          schedule();
        });
      } catch { send("degraded", {}); close(); }
    }, cancel() { cleanup(); },
  }, { highWaterMark: 64 * 1024, size: value => value.byteLength });
}

