"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { CrmGroupInbox, CrmGroupMessage } from "@/lib/crm-groups-types";
import DashboardIcon from "../_components/dashboard-icon";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

type Attempt = { groupId: string; requestId: string; text: string; messageId: string | null; failed: boolean; ambiguous: boolean };
export type GroupDraft = { actorKey: string; groupId: string | null; text: string; attempt: Attempt | null };
type Props = { actorKey: string; enabled: boolean; revision: number; connected: boolean; recovery: { current: GroupDraft | null } };
const accepted = new Set(["accepted", "sent", "delivered", "read"]);
const statuses: Record<string, string> = { queued: "En cola", sending: "Enviando", accepted: "Aceptado por WhatsApp", sent: "Enviado", delivered: "Entregado a un participante", read: "Leído por un participante", failed: "No enviado", uncertain: "Por confirmar" };
const dates = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
class GroupError extends Error { constructor(message: string, readonly status = 0, readonly code: string | null = null) { super(message); } }
function isMessage(value: unknown): value is CrmGroupMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  return typeof m.id === "string" && Boolean(m.id) && ["inbound", "outbound"].includes(String(m.direction)) && typeof m.author === "string" && Boolean(m.author.trim()) && typeof m.text === "string" && typeof m.sentAt === "string" && Number.isFinite(Date.parse(m.sentAt)) && typeof m.deliveryStatus === "string" && Object.hasOwn(statuses, m.deliveryStatus);
}
function isInbox(value: unknown): value is CrmGroupInbox {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>, group = data.group as Record<string, unknown> | null;
  return typeof data.configured === "boolean" && typeof data.hasMore === "boolean" && Array.isArray(data.messages) && data.messages.every(isMessage) && (group === null || typeof group === "object" && typeof group.id === "string" && Boolean(group.id) && typeof group.name === "string" && typeof group.canSend === "boolean" && (group.reason === null || typeof group.reason === "string"));
}
async function request(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, credentials: "same-origin", cache: "no-store", headers: { ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...init.headers } });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new GroupError(typeof body?.error === "string" ? body.error : "No se pudo completar la solicitud del grupo.", response.status, typeof body?.code === "string" ? body.code : null);
  return body;
}

export default function GroupsWorkspace({ actorKey, enabled, revision, connected, recovery }: Props) {
  const [entry, setEntry] = useState<{ actorKey: string; data: CrmGroupInbox } | null>(null);
  const [draft, setDraft] = useState<GroupDraft>(() => recovery.current?.actorKey === actorKey ? recovery.current : { actorKey, groupId: null, text: "", attempt: null });
  const [loading, setLoading] = useState(true), [sending, setSending] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [denied, setDenied] = useState(false);
  const alive = useRef(true), generation = useRef(0), read = useRef<AbortController | null>(null), write = useRef<AbortController | null>(null), locked = useRef(false);
  const draftRef = useRef(draft), log = useRef<HTMLDivElement>(null), follow = useRef(true);
  const latest = useRef({ actorKey, enabled, denied, group: entry?.actorKey === actorKey ? entry.data.group : null });
  latest.current = { actorKey, enabled, denied, group: entry?.actorKey === actorKey && entry.data.configured ? entry.data.group : null };
  draftRef.current = draft;
  const data = enabled && !denied && entry?.actorKey === actorKey ? entry.data : null;
  const group = data?.configured ? data.group : null;
  const attempt = draft.actorKey === actorKey ? draft.attempt : null;
  const canSend = Boolean(enabled && !denied && group?.canSend);
  const foreignDraft = Boolean(draft.text && data && draft.groupId && draft.groupId !== group?.id);
  const remember = useCallback((next: GroupDraft) => { recovery.current = next; draftRef.current = next; if (alive.current) setDraft(next); }, [recovery]);
  const revoke = useCallback((message: string) => {
    ++generation.current; read.current?.abort(); write.current?.abort(); recovery.current = null;
    setEntry(null); setDraft({ actorKey, groupId: null, text: "", attempt: null }); setDenied(true); setError(message); setNotice(""); setLoading(false);
  }, [actorKey, recovery]);
  const reconcile = useCallback((message: CrmGroupMessage, expected?: Attempt) => {
    const current = draftRef.current;
    if (current.actorKey !== actorKey || !current.attempt || expected && current.attempt.requestId !== expected.requestId) return;
    if (accepted.has(message.deliveryStatus)) remember({ actorKey, groupId: null, text: "", attempt: null });
    else remember({ ...current, attempt: { ...current.attempt, messageId: message.id, failed: message.deliveryStatus === "failed", ambiguous: message.deliveryStatus !== "failed" } });
  }, [actorKey, remember]);
  const load = useCallback(async (quiet = false) => {
    if (!latest.current.enabled || latest.current.denied || latest.current.actorKey !== actorKey) return;
    const requestNumber = ++generation.current; read.current?.abort(); const controller = new AbortController(); read.current = controller;
    if (!quiet) setLoading(true);
    try {
      const result: unknown = await request("/api/crm/groups", { signal: controller.signal });
      if (!isInbox(result)) throw new GroupError("El servidor no devolvió un estado válido del grupo.");
      if (!alive.current || controller.signal.aborted || requestNumber !== generation.current || !latest.current.enabled || latest.current.actorKey !== actorKey) return;
      setEntry({ actorKey, data: result }); setError("");
      const pending = draftRef.current.attempt;
      if (result.configured && result.group && pending?.groupId === result.group.id && pending.messageId) {
        const message = result.messages.find(item => item.id === pending.messageId && item.direction === "outbound");
        if (message) reconcile(message, pending);
      }
    } catch (failure) {
      if (!alive.current || controller.signal.aborted || requestNumber !== generation.current) return;
      if (failure instanceof GroupError && [401, 403].includes(failure.status)) revoke(failure.message);
      else setError(failure instanceof Error ? failure.message : "No se pudo actualizar el grupo.");
    } finally { if (read.current === controller) read.current = null; if (alive.current && !controller.signal.aborted && requestNumber === generation.current) setLoading(false); }
  }, [actorKey, reconcile, revoke]);
  const queryAttempt = useCallback(async (quiet = false) => {
    const current = draftRef.current, intent = current.attempt;
    if (!intent || locked.current || !alive.current || !latest.current.enabled || latest.current.denied || current.actorKey !== actorKey) return;
    locked.current = true; if (!quiet) setSending(true);
    const controller = new AbortController(); write.current = controller; const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const query = new URLSearchParams({ groupId: intent.groupId, requestId: intent.requestId });
      const result = await request(`/api/crm/groups?${query}`, { signal: controller.signal });
      if (!result || result.message !== null && (!isMessage(result.message) || result.message.direction !== "outbound")) throw new GroupError("El servidor no devolvió un estado válido de este intento.");
      if (!alive.current || !latest.current.enabled || latest.current.actorKey !== actorKey) return;
      if (result.message) {
        reconcile(result.message, intent);
        setEntry(previous => previous?.actorKey === actorKey && previous.data.group?.id === intent.groupId ? { ...previous, data: { ...previous.data, messages: [...previous.data.messages.filter(item => item.id !== result.message.id), result.message] } } : previous);
      }
      if (!quiet) setNotice(result.message ? `Estado del envío: ${statuses[result.message.deliveryStatus]}.` : "Aún no hay registro de este intento. Si el canal lo permite, reintenta el mismo envío.");
      setError("");
    } catch (failure) {
      if (!alive.current || controller.signal.aborted) return;
      if (failure instanceof GroupError && [401, 403].includes(failure.status)) revoke(failure.message);
      else setError(failure instanceof Error ? failure.message : "No se pudo consultar este intento.");
    } finally { clearTimeout(timeout); if (write.current === controller) write.current = null; locked.current = false; if (alive.current && !quiet) setSending(false); }
  }, [actorKey, reconcile, revoke]);

  useEffect(() => { alive.current = true; const controllers = [read, write], epoch = generation; return () => { alive.current = false; ++epoch.current; controllers.forEach(ref => ref.current?.abort()); }; }, []);
  useEffect(() => { const timer = setTimeout(() => { if (enabled) void load(); else { ++generation.current; read.current?.abort(); write.current?.abort(); recovery.current = null; setEntry(null); setDraft({ actorKey, groupId: null, text: "", attempt: null }); setLoading(false); } }, 0); return () => clearTimeout(timer); }, [actorKey, enabled, revision, load, recovery]);
  useEffect(() => {
    if (!enabled || !group?.id || denied) return;
    const visible = () => document.visibilityState === "visible" && navigator.onLine;
    const resume = () => { if (visible()) void load(true); };
    const timer = setInterval(() => { if (!connected && visible()) void load(true); }, 20000);
    document.addEventListener("visibilitychange", resume); window.addEventListener("online", resume);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", resume); window.removeEventListener("online", resume); };
  }, [enabled, group?.id, denied, connected, load]);
  useEffect(() => {
    if (!enabled || denied || !attempt?.requestId || attempt?.failed) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible" && navigator.onLine) void queryAttempt(true); }, 10000);
    return () => clearInterval(timer);
  }, [enabled, denied, attempt?.requestId, attempt?.failed, queryAttempt]);
  useEffect(() => { if (follow.current) log.current?.scrollTo({ top: log.current.scrollHeight }); }, [entry]);

  async function send(retry = false) {
    const state = latest.current, current = draftRef.current;
    if (!alive.current || locked.current || !state.enabled || state.denied || !state.group?.canSend || current.actorKey !== actorKey || state.actorKey !== actorKey) return;
    if (current.groupId && current.groupId !== state.group.id || current.attempt && (!retry || current.attempt.groupId !== state.group.id) || !current.attempt && retry || !current.text.trim() || current.text.length > 4096) return;
    const intent = current.attempt || { groupId: state.group.id, requestId: crypto.randomUUID(), text: current.text.trim(), messageId: null, failed: false, ambiguous: false };
    remember({ ...current, groupId: intent.groupId, text: intent.text, attempt: intent }); locked.current = true; setSending(true); setError(""); setNotice("");
    ++generation.current; read.current?.abort(); setLoading(false); const controller = new AbortController(); write.current = controller; const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      const result = await request("/api/crm/groups", { method: "POST", body: JSON.stringify({ groupId: intent.groupId, requestId: intent.requestId, text: intent.text }), signal: controller.signal });
      if (!isMessage(result?.message) || result.message.direction !== "outbound") throw new GroupError("El servidor no confirmó el envío. Conservamos el mismo intento.");
      if (!alive.current || !latest.current.enabled || latest.current.actorKey !== actorKey) return;
      reconcile(result.message, intent);
      setEntry(previous => previous?.actorKey === actorKey && previous.data.configured && previous.data.group?.id === intent.groupId ? { ...previous, data: { ...previous.data, messages: [...previous.data.messages.filter(item => item.id !== result.message.id), result.message] } } : previous);
      setNotice(accepted.has(result.message.deliveryStatus) ? "WhatsApp aceptó el mensaje." : result.message.deliveryStatus === "failed" ? "WhatsApp no aceptó este mensaje. Puedes revisar el borrador." : "El envío está pendiente de confirmación. Consulta su estado antes de preparar otro.");
      void load(true);
    } catch (failure) {
      if (!alive.current) return;
      if (failure instanceof GroupError && [401, 403].includes(failure.status)) revoke(failure.message);
      else {
        const rejected = !retry && !intent.ambiguous && failure instanceof GroupError && (failure.status === 400 || failure.status === 409 && ["GROUP_WINDOW_CLOSED", "GROUP_SUSPENDED", "GROUP_DELETED"].includes(failure.code || ""));
        remember({ actorKey, groupId: intent.groupId, text: intent.text, attempt: rejected ? null : { ...intent, ambiguous: true } });
        setError(failure instanceof Error ? failure.message : "No se pudo confirmar el envío. Conservamos el mismo intento.");
      }
    } finally { clearTimeout(timeout); if (write.current === controller) write.current = null; locked.current = false; if (alive.current) setSending(false); }
  }
  function submit(event: FormEvent) { event.preventDefault(); void send(); }
  const recoveryControls = (attempt || foreignDraft) && <div className={styles.groupRecovery}>
    {foreignDraft && <p className={styles.blocked} role="alert">Este borrador pertenece a otro grupo. No lo enviaremos al grupo actual.</p>}
    {attempt && <div className={styles.recovery}><Button variant="secondary" disabled={sending} onClick={() => void queryAttempt()}>Consultar estado</Button>{!attempt.failed && <Button variant="secondary" disabled={!canSend || sending || attempt.groupId !== group?.id} onClick={() => void send(true)}>Reintentar mismo envío</Button>}{attempt.failed && <Button variant="ghost" disabled={sending} onClick={() => { if (!locked.current && draftRef.current.attempt?.failed) remember({ ...draftRef.current, attempt: null }); }}>Revisar borrador</Button>}</div>}
    {foreignDraft && <><Button variant="ghost" disabled={sending} onClick={() => { if (!locked.current && draftRef.current.groupId !== latest.current.group?.id) { remember({ actorKey, groupId: null, text: "", attempt: null }); setNotice("Borrador local descartado. El historial y el estado del envío se conservan en el servidor."); } }}>Descartar borrador local</Button><p className={styles.muted}>Descartar el borrador no elimina ni cancela mensajes del servidor.</p></>}
  </div>;

  return <section className={styles.groupsWorkspace} aria-label="Grupos de WhatsApp">
    <aside className={styles.groupSummary}><h2><DashboardIcon name="users" />Grupos</h2><p>Atención compartida por el equipo del CRM.</p>{group && <div className={styles.groupSelected}><strong>{group.name}</strong></div>}<Button variant="secondary" disabled={!enabled || denied || loading || sending} onClick={() => void load()}><DashboardIcon name="refresh" />Actualizar grupo</Button></aside>
    <section className={styles.groupChat} aria-label="Conversación del grupo" aria-busy={loading}>
      {!enabled ? <p className={styles.empty} role="status">El acceso a grupos requiere formar parte del equipo activo del CRM.</p> : denied ? <p className={styles.errorText} role="alert">{error}</p> : <>
        {error && <p className={styles.errorText} role="alert">{error}</p>}{notice && <p className={styles.notice} role="status">{notice}</p>}
        {loading && !data ? <p className={styles.empty} role="status">Consultando la conexión de grupos…</p> : !group ? <div className={styles.empty}><DashboardIcon name="users" /><h3>Conexión de grupos pendiente</h3><p>La conexión de grupos todavía no está habilitada para este canal.</p></div> : <>
          <header className={styles.groupHeader}><h2>{group.name}</h2><p>Cada respuesta se identifica con el nombre de quien la envía.</p></header>
          <div ref={log} className={styles.messages} role="log" aria-label="Mensajes del grupo" onScroll={event => { const target = event.currentTarget; follow.current = target.scrollHeight - target.scrollTop - target.clientHeight < 100; }}>
            {data?.hasMore && <p className={styles.historyNotice}>Se muestran los mensajes más recientes del grupo.</p>}
            {!data?.messages.length && <p className={styles.empty}>Todavía no hay mensajes registrados en este grupo.</p>}
            {data?.messages.map(message => <article key={message.id} className={`${styles.message} ${message.direction === "outbound" ? styles.outbound : ""}`}><div className={styles.messageAuthor}><span>{message.direction === "outbound" ? "Enviado por" : "Participante"}</span><strong>{message.author}</strong></div><p>{message.text}</p><footer><time dateTime={message.sentAt}>{dates.format(new Date(message.sentAt))}</time>{message.direction === "outbound" && <span>{statuses[message.deliveryStatus]}</span>}</footer></article>)}
          </div>
          <form className={styles.composer} onSubmit={submit}>
            {!canSend && <p className={styles.blocked} role="status">{group.reason || "El envío al grupo todavía no está habilitado."}</p>}
            <label htmlFor="crm-group-message" className={styles.groupMessageLabel}>Mensaje para el grupo</label><div className={styles.composerRow}><textarea id="crm-group-message" value={draft.actorKey === actorKey ? draft.text : ""} rows={2} maxLength={4096} disabled={!canSend || sending || Boolean(attempt) || foreignDraft} onChange={event => { if (!locked.current && !draftRef.current.attempt && latest.current.enabled && latest.current.group?.canSend) remember({ actorKey, groupId: latest.current.group.id, text: event.target.value, attempt: null }); }} /><Button type="submit" disabled={!canSend || sending || Boolean(attempt) || foreignDraft || !draft.text.trim()}><DashboardIcon name="send" /><span>{sending ? "Enviando…" : "Enviar al grupo"}</span></Button></div>
          </form>
        </>}{recoveryControls}
      </>}
    </section>
  </section>;
}
