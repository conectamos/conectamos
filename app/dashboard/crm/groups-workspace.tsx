"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import type { CrmGroupInbox, CrmGroupMessage } from "@/lib/crm-groups-types";
import DashboardIcon from "../_components/dashboard-icon";
import { Button, submitCrmPhotoOnEnter } from "./crm-ui";
import ComposerTools from "./composer-tools";
import ImageViewer from "./image-viewer";
import PhotoCapture, { type PhotoSessions } from "./photo-capture";
import styles from "./crm.module.css";

type Attempt = { groupId: string; requestId: string; text: string; file: File | null; messageId: string | null; failed: boolean; ambiguous: boolean; missing: boolean; canResume: boolean; canCancel: boolean };
export type GroupDraft = { actorKey: string; groupId: string | null; text: string; file: File | null; attempt: Attempt | null; photoFromQr?: boolean };
type Props = { actorKey: string; enabled: boolean; revision: number; connected: boolean; recovery: { current: GroupDraft | null }; photoSessions: PhotoSessions };
const accepted = new Set(["accepted", "sent", "delivered", "read"]);
const statuses: Record<string, string> = { queued: "En cola", sending: "Enviando", accepted: "Aceptado por WhatsApp", sent: "Enviado", delivered: "Entregado a un participante", read: "Leído por un participante", failed: "No enviado", uncertain: "Por confirmar" };
const dates = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const fileTypes = ["image/jpeg", "image/png", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/ogg", "application/ogg"];
const isAudio = (file: File | null | undefined) => Boolean(file && (file.type.startsWith("audio/") || file.type === "application/ogg"));
function validFile(file: File) { return !fileTypes.includes(file.type) ? "Usa una imagen JPG/PNG o un audio MP3, M4A u OGG." : !file.size || file.size > (isAudio(file) ? 16 : 5) * 1024 * 1024 ? isAudio(file) ? "El audio debe pesar entre 1 byte y 16 MB." : "La imagen debe pesar entre 1 byte y 5 MB." : null; }
function protectedMedia(value: string, groupId: string) {
  if (!/^\/api\/crm\/groups\/messages\/[a-f\d-]{36}\/media\?/i.test(value)) return null;
  try { const url = new URL(value, "https://crm.invalid"); return url.origin === "https://crm.invalid" && !url.hash && url.searchParams.getAll("groupId").length === 1 && [...url.searchParams.keys()].every(key => key === "groupId") && url.searchParams.get("groupId") === groupId ? value : null; } catch { return null; }
}
class GroupError extends Error { constructor(message: string, readonly status = 0, readonly code: string | null = null) { super(message); } }
function isMessage(value: unknown): value is CrmGroupMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  const attachment = m.attachment as Record<string, unknown> | undefined;
  return typeof m.id === "string" && Boolean(m.id) && ["inbound", "outbound"].includes(String(m.direction)) && typeof m.author === "string" && Boolean(m.author.trim()) && typeof m.text === "string" && typeof m.sentAt === "string" && Number.isFinite(Date.parse(m.sentAt)) && typeof m.deliveryStatus === "string" && Object.hasOwn(statuses, m.deliveryStatus) && (attachment === undefined || Boolean(attachment) && ["image", "audio"].includes(String(attachment.kind)) && typeof attachment.mimeType === "string" && typeof attachment.url === "string" && (attachment.fileName === null || typeof attachment.fileName === "string"));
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

export default function GroupsWorkspace({ actorKey, enabled, revision, connected, recovery, photoSessions }: Props) {
  const [entry, setEntry] = useState<{ actorKey: string; data: CrmGroupInbox } | null>(null);
  const [draft, setDraft] = useState<GroupDraft>(() => recovery.current?.actorKey === actorKey ? recovery.current : { actorKey, groupId: null, text: "", file: null, attempt: null });
  const [loading, setLoading] = useState(true), [sending, setSending] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [denied, setDenied] = useState(false);
  const [viewer, setViewer] = useState<{ groupId: string; url: string; name: string } | null>(null);
  const alive = useRef(true), generation = useRef(0), read = useRef<AbortController | null>(null), write = useRef<AbortController | null>(null), locked = useRef(false);
  const draftRef = useRef(draft), log = useRef<HTMLDivElement>(null), follow = useRef(true);
  const latest = useRef({ actorKey, enabled, denied, group: entry?.actorKey === actorKey ? entry.data.group : null });
  latest.current = { actorKey, enabled, denied, group: entry?.actorKey === actorKey && entry.data.configured ? entry.data.group : null };
  draftRef.current = draft;
  const data = enabled && !denied && entry?.actorKey === actorKey ? entry.data : null;
  const group = data?.configured ? data.group : null;
  const attempt = draft.actorKey === actorKey ? draft.attempt : null;
  const canSend = Boolean(enabled && !denied && group?.canSend);
  const foreignDraft = Boolean((draft.text || draft.file) && data && draft.groupId && draft.groupId !== group?.id);
  const remember = useCallback((next: GroupDraft) => { if (!alive.current || !latest.current.enabled || latest.current.denied || latest.current.actorKey !== next.actorKey) return; recovery.current = next; draftRef.current = next; setDraft(next); }, [recovery]);
  const revoke = useCallback((message: string) => {
    ++generation.current; read.current?.abort(); write.current?.abort(); recovery.current = null;
    if (latest.current.group) photoSessions.delete(`group:${latest.current.group.id}`);
    const empty: GroupDraft = { actorKey, groupId: null, text: "", file: null, attempt: null };
    latest.current = { ...latest.current, denied: true, group: null }; draftRef.current = empty;
    setEntry(null); setDraft(empty); setViewer(null); setDenied(true); setError(message); setNotice(""); setLoading(false);
  }, [actorKey, photoSessions, recovery]);
  const reconcile = useCallback((message: CrmGroupMessage, expected?: Attempt, flags?: { canResume?: boolean; canCancel?: boolean }) => {
    const current = draftRef.current;
    if (current.actorKey !== actorKey || !current.attempt || expected && current.attempt.requestId !== expected.requestId) return;
    if (accepted.has(message.deliveryStatus)) { const text = isAudio(current.attempt.file) ? current.text : ""; remember({ actorKey, groupId: text ? current.groupId : null, text, file: null, attempt: null }); }
    else remember({ ...current, attempt: { ...current.attempt, messageId: message.id, failed: message.deliveryStatus === "failed", ambiguous: message.deliveryStatus !== "failed", missing: false, canResume: message.deliveryStatus === "failed" ? false : flags ? flags.canResume === true : current.attempt.canResume === true, canCancel: message.deliveryStatus === "failed" ? false : flags ? flags.canCancel === true : current.attempt.canCancel === true } });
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
      if (!alive.current || !latest.current.enabled || latest.current.denied || latest.current.actorKey !== actorKey) return;
      if (result.message) {
        reconcile(result.message, intent, result);
        setEntry(previous => previous?.actorKey === actorKey && previous.data.group?.id === intent.groupId ? { ...previous, data: { ...previous.data, messages: [...previous.data.messages.filter(item => item.id !== result.message.id), result.message] } } : previous);
      } else remember({ ...draftRef.current, attempt: { ...intent, missing: true, canResume: result.canResume === true, canCancel: result.canCancel === true } });
      if (!quiet) setNotice(result.message ? `Estado del envío: ${statuses[result.message.deliveryStatus]}.` : "Aún no hay registro de este intento. Si el canal lo permite, reintenta el mismo envío.");
      setError("");
    } catch (failure) {
      if (!alive.current || controller.signal.aborted) return;
      if (failure instanceof GroupError && [401, 403].includes(failure.status)) revoke(failure.message);
      else setError(failure instanceof Error ? failure.message : "No se pudo consultar este intento.");
    } finally { clearTimeout(timeout); if (write.current === controller) write.current = null; locked.current = false; if (alive.current && !quiet) setSending(false); }
  }, [actorKey, reconcile, remember, revoke]);

  useEffect(() => { alive.current = true; const controllers = [read, write], epoch = generation; return () => { alive.current = false; ++epoch.current; controllers.forEach(ref => ref.current?.abort()); }; }, []);
  useEffect(() => { const timer = setTimeout(() => { if (enabled) void load(); else { ++generation.current; read.current?.abort(); write.current?.abort(); recovery.current = null; setEntry(null); setDraft({ actorKey, groupId: null, text: "", file: null, attempt: null }); setLoading(false); } }, 0); return () => clearTimeout(timer); }, [actorKey, enabled, revision, load, recovery]);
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

  function receiveFile(file: File, sourceGroupId: string, photoFromQr = false) {
    const state = latest.current, current = draftRef.current;
    if (!state.enabled || state.denied || !state.group?.canSend || state.group.id !== sourceGroupId || locked.current || current.attempt || current.groupId && current.groupId !== state.group.id) return "El grupo o el permiso cambió. Actualiza antes de adjuntar la foto o el audio.";
    if (current.file) return "Envía o quita el archivo actual antes de adjuntar otro.";
    const error = validFile(file) || (!isAudio(file) && current.text.trim().length > 1024 ? "El texto de una imagen admite hasta 1.024 caracteres. Acórtalo antes de adjuntar la imagen." : null);
    if (error) return error;
    remember({ ...current, groupId: state.group.id, file, photoFromQr }); setError(""); return null;
  }
  async function send(retry = false) {
    const state = latest.current, current = draftRef.current;
    if (!alive.current || locked.current || !state.enabled || state.denied || !state.group?.canSend || current.actorKey !== actorKey || state.actorKey !== actorKey) return;
    if (current.groupId && current.groupId !== state.group.id || current.attempt && (!retry || current.attempt.groupId !== state.group.id) || !current.attempt && retry || !current.text.trim() && !current.file) return;
    const file = current.attempt?.file || current.file || null, text = isAudio(file) ? "" : current.text.trim();
    const error = file && validFile(file) || (text.length > (file ? 1024 : 4096) ? "El texto supera el límite permitido para este mensaje." : null);
    if (error) { setError(error); return; }
    const intent = current.attempt || { groupId: state.group.id, requestId: crypto.randomUUID(), text, file, messageId: null, failed: false, ambiguous: false, missing: true, canResume: false, canCancel: false };
    remember({ ...current, groupId: intent.groupId, text: isAudio(intent.file) ? current.text : intent.text, file: intent.file, attempt: intent }); locked.current = true; setSending(true); setError(""); setNotice("");
    ++generation.current; read.current?.abort(); setLoading(false); const controller = new AbortController(); write.current = controller; const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      let body: BodyInit;
      if (intent.file) { const form = new FormData(); form.set("groupId", intent.groupId); form.set("requestId", intent.requestId); form.set("text", intent.text); form.set("file", intent.file); body = form; }
      else body = JSON.stringify({ groupId: intent.groupId, requestId: intent.requestId, text: intent.text });
      const result = await request("/api/crm/groups", { method: "POST", body, signal: controller.signal });
      if (!isMessage(result?.message) || result.message.direction !== "outbound") throw new GroupError("El servidor no confirmó el envío. Conservamos el mismo intento.");
      if (!alive.current || !latest.current.enabled || latest.current.denied || latest.current.actorKey !== actorKey) return;
      reconcile(result.message, intent, result);
      setEntry(previous => previous?.actorKey === actorKey && previous.data.configured && previous.data.group?.id === intent.groupId ? { ...previous, data: { ...previous.data, messages: [...previous.data.messages.filter(item => item.id !== result.message.id), result.message] } } : previous);
      setNotice(accepted.has(result.message.deliveryStatus) ? "WhatsApp aceptó el mensaje." : result.message.deliveryStatus === "failed" ? "WhatsApp no aceptó este mensaje. Puedes revisar el borrador." : "El envío está pendiente de confirmación. Consulta su estado antes de preparar otro.");
      void load(true);
    } catch (failure) {
      if (!alive.current || !latest.current.enabled || latest.current.denied || latest.current.actorKey !== actorKey) return;
      if (failure instanceof GroupError && [401, 403].includes(failure.status)) revoke(failure.message);
      else {
        const rejected = !retry && !intent.ambiguous && failure instanceof GroupError && (failure.status === 400 || failure.status === 409 && ["GROUP_WINDOW_CLOSED", "GROUP_SUSPENDED", "GROUP_DELETED"].includes(failure.code || ""));
        remember({ ...current, groupId: intent.groupId, text: isAudio(intent.file) ? current.text : intent.text, file: intent.file, attempt: rejected ? null : { ...intent, ambiguous: true, canResume: false, canCancel: false } });
        setError(failure instanceof Error ? failure.message : "No se pudo confirmar el envío. Conservamos el mismo intento.");
      }
    } finally { clearTimeout(timeout); if (write.current === controller) write.current = null; locked.current = false; if (alive.current) setSending(false); }
  }
  async function changeAttempt(action: "resume" | "cancel") {
    const current = draftRef.current, intent = current.attempt, state = latest.current;
    if (!intent || locked.current || !alive.current || !state.enabled || state.denied || current.actorKey !== actorKey || (action === "resume" ? !intent.canResume || !state.group?.canSend || state.group.id !== intent.groupId : !intent.canCancel)) return;
    locked.current = true; setSending(true); setError("");
    const controller = new AbortController(); write.current = controller; const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const result = await request("/api/crm/groups", { method: action === "cancel" ? "DELETE" : "POST", body: JSON.stringify({ ...(action === "resume" ? { action: "resume" } : {}), groupId: intent.groupId, requestId: intent.requestId }), signal: controller.signal });
      if (!result || (action === "cancel" ? result.cancelled !== true || result.message !== null && (!isMessage(result.message) || result.message.direction !== "outbound") : !isMessage(result.message) || result.message.direction !== "outbound")) throw new GroupError("El servidor no confirmó esta operación. Consulta el estado del intento.");
      if (!alive.current || !latest.current.enabled || latest.current.denied || latest.current.actorKey !== actorKey) return;
      if (action === "cancel") { if (draftRef.current.attempt?.requestId === intent.requestId) remember({ ...draftRef.current, attempt: null }); setNotice("Intento cancelado. Revisa el borrador antes de enviarlo."); }
      else reconcile(result.message, intent, result);
      if (result.message) setEntry(previous => previous?.actorKey === actorKey && previous.data.group?.id === intent.groupId ? { ...previous, data: { ...previous.data, messages: [...previous.data.messages.filter(item => item.id !== result.message.id), result.message] } } : previous);
      void load(true);
    } catch (failure) {
      if (!alive.current || !latest.current.enabled || latest.current.denied || latest.current.actorKey !== actorKey) return;
      if (failure instanceof GroupError && [401, 403].includes(failure.status)) revoke(failure.message);
      else { if (action === "resume" && draftRef.current.attempt?.requestId === intent.requestId) remember({ ...draftRef.current, attempt: { ...intent, ambiguous: true, canResume: false, canCancel: false } }); setError(failure instanceof Error ? failure.message : "No se pudo confirmar la operación. Consulta el intento."); }
    } finally { clearTimeout(timer); if (write.current === controller) write.current = null; locked.current = false; if (alive.current) setSending(false); }
  }
  function submit(event: FormEvent) { event.preventDefault(); void send(); }
  const recoveryControls = (attempt || foreignDraft) && <div className={styles.groupRecovery}>
    {foreignDraft && <p className={styles.blocked} role="alert">Este borrador pertenece a otro grupo. No lo enviaremos al grupo actual.</p>}
    {attempt && <div className={styles.recovery}><Button variant="secondary" disabled={sending} onClick={() => void queryAttempt()}>Consultar estado</Button>{attempt.canResume && <Button variant="secondary" disabled={!canSend || sending || attempt.groupId !== group?.id} onClick={() => void changeAttempt("resume")}>Continuar envío</Button>}{attempt.canCancel && <Button variant="ghost" disabled={sending} onClick={() => void changeAttempt("cancel")}>Cancelar intento</Button>}{!attempt.failed && !attempt.canResume && (attempt.missing || !attempt.messageId) && <Button variant="secondary" disabled={!canSend || sending || attempt.groupId !== group?.id} onClick={() => void send(true)}>Reintentar mismo envío</Button>}{attempt.failed && <Button variant="ghost" disabled={sending} onClick={() => { if (!locked.current && draftRef.current.attempt?.failed) remember({ ...draftRef.current, attempt: null }); }}>Revisar borrador</Button>}</div>}
    {foreignDraft && <><Button variant="ghost" disabled={sending} onClick={() => { if (!locked.current && draftRef.current.groupId !== latest.current.group?.id) { remember({ actorKey, groupId: null, text: "", file: null, attempt: null }); setNotice("Borrador local descartado. El historial y el estado del envío se conservan en el servidor."); } }}>Descartar borrador local</Button><p className={styles.muted}>Descartar el borrador no elimina ni cancela mensajes del servidor.</p></>}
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
            {data?.messages.map(message => <article key={message.id} className={`${styles.message} ${message.direction === "outbound" ? styles.outbound : ""}`}><div className={styles.messageAuthor}><span>{message.direction === "outbound" ? "Enviado por" : "Participante"}</span><strong>{message.author}</strong></div><GroupMedia message={message} groupId={group.id} openImage={(url, name) => setViewer({ groupId: group.id, url, name })} />{message.text && <p>{message.text}</p>}<footer><time dateTime={message.sentAt}>{dates.format(new Date(message.sentAt))}</time>{message.direction === "outbound" && <span>{statuses[message.deliveryStatus]}</span>}</footer></article>)}
          </div>
          <form className={styles.composer} onSubmit={submit}>
            {!canSend && <p className={styles.blocked} role="status">{group.reason || "El envío al grupo todavía no está habilitado."}</p>}
            {draft.file && <GroupFilePreview file={draft.file} disabled={sending || Boolean(attempt) || foreignDraft || !canSend} remove={() => { if (!locked.current && !draftRef.current.attempt) remember({ ...draftRef.current, file: null, photoFromQr: false }); }} />}
            {isAudio(draft.file) && draft.text.trim() && <p className={styles.muted}>El texto se conservará como borrador para enviarlo después del audio.</p>}
            <div className={styles.composerOptions}><label className={`${styles.attach} ${!canSend || sending || attempt || foreignDraft || draft.file ? styles.disabled : ""}`}><DashboardIcon name="document-add" />Adjuntar imagen o audio<input type="file" accept={fileTypes.join(",")} disabled={!canSend || sending || Boolean(attempt) || foreignDraft || Boolean(draft.file)} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) { const error = receiveFile(file, group.id); if (error) setError(error); } }} /></label><PhotoCapture key={`qr:${group.id}`} kind="group" targetId={group.id} sessions={photoSessions} disabled={!canSend || sending || Boolean(attempt) || foreignDraft || Boolean(draft.file)} onUse={file => receiveFile(file, group.id, true)} /></div>
            <ComposerTools key={`tools:${group.id}`} conversationId={group.id} groupId={group.id} audioAvailable={Boolean(group.canAudio)} disabled={!canSend || sending || Boolean(attempt) || foreignDraft} audioDisabled={Boolean(draft.file)} onAudio={file => { const error = receiveFile(file, group.id); if (error) setError(error); }} onEmoji={emoji => { if (!locked.current && !draftRef.current.attempt && latest.current.enabled && latest.current.group?.id === group.id) remember({ ...draftRef.current, groupId: group.id, text: `${draftRef.current.text}${emoji}` }); }} />
            {draft.photoFromQr && draft.file && canSend && !attempt && !foreignDraft && <p className={styles.muted} role="status">Foto lista. Pulsa Enter para enviar.</p>}<label htmlFor="crm-group-message" className={styles.groupMessageLabel}>Mensaje para el grupo</label><div className={styles.composerRow}><textarea id="crm-group-message" onKeyDown={canSend && !sending && !attempt && !foreignDraft && draft.photoFromQr && draft.file ? submitCrmPhotoOnEnter : undefined} value={draft.actorKey === actorKey ? draft.text : ""} rows={2} maxLength={draft.file && !isAudio(draft.file) ? 1024 : 4096} disabled={!canSend || sending || Boolean(attempt) || foreignDraft} onChange={event => { if (!locked.current && !draftRef.current.attempt && latest.current.enabled && latest.current.group?.canSend && latest.current.group.id === group.id) remember({ ...draftRef.current, actorKey, groupId: group.id, text: event.target.value, attempt: null }); }} /><Button type="submit" disabled={!canSend || sending || Boolean(attempt) || foreignDraft || !draft.text.trim() && !draft.file}><DashboardIcon name="send" /><span>{sending ? "Enviando…" : "Enviar al grupo"}</span></Button></div>
          </form>
        </>}{recoveryControls}
      </>}
    </section>
    {viewer && viewer.groupId === group?.id && enabled && !denied && <ImageViewer key={viewer.url} url={viewer.url} name={viewer.name} onClose={() => setViewer(null)} />}
  </section>;
}

function GroupMedia({ message, groupId, openImage }: { message: CrmGroupMessage; groupId: string; openImage: (url: string, name: string) => void }) {
  const attachment = message.attachment;
  if (!attachment) return null;
  const url = protectedMedia(attachment.url, groupId), name = attachment.fileName || (attachment.kind === "image" ? "Imagen del grupo" : "Audio del grupo");
  if (!url) return <p className={styles.blocked}>El archivo aún no está disponible.</p>;
  return <div className={styles.media}>{attachment.kind === "image" ? <button type="button" className={styles.mediaImage} aria-label={`Abrir ${name}`} onClick={() => openImage(url, name)}><Image src={url} alt={name} width={320} height={240} unoptimized /></button> : <audio src={url} controls preload="none" aria-label={name} />}<a href={url} target="_blank" rel="noopener noreferrer"><DashboardIcon name="download" />{name}</a></div>;
}

function GroupFilePreview({ file, disabled, remove }: { file: File; disabled: boolean; remove: () => void }) {
  const image = useRef<HTMLImageElement>(null), audio = useRef<HTMLAudioElement>(null);
  useEffect(() => { const element = image.current || audio.current; if (!element) return; const url = URL.createObjectURL(file); element.src = url; return () => { if (element instanceof HTMLMediaElement) element.pause(); element.removeAttribute("src"); URL.revokeObjectURL(url); }; }, [file]);
  // eslint-disable-next-line @next/next/no-img-element -- Revocable local file preview follows the existing individual composer.
  return <div className={styles.filePreview}><div><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toLocaleString("es-CO", { maximumFractionDigits: 2 })} MB · Vista previa</small></div><Button variant="ghost" disabled={disabled} aria-label="Quitar archivo del grupo" onClick={remove}><DashboardIcon name="close" /></Button>{isAudio(file) ? <audio ref={audio} controls preload="metadata" aria-label="Escuchar audio antes de enviarlo" /> : <img ref={image} alt={`Vista previa de ${file.name}`} />}</div>;
}
