"use client";

// Conversation layout, safe send recovery, media previews and race guards adapted
// from FINSERPAY's advanced Atención. Data and channel configuration stay local.
import Image from "next/image";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import DashboardIcon from "../_components/dashboard-icon";
import { CRM_STAGES, type CrmAdvisor, type CrmAssignmentPolicyInput, type CrmDetail, type CrmFilters, type CrmInbox, type CrmMessage, type CrmMutation, type CrmStage } from "@/lib/crm-types";
import type { CrmPublicAccessActor } from "@/lib/crm-core";
import { Button, submitCrmPhotoOnEnter } from "./crm-ui";
import ImageViewer from "./image-viewer";
import ComposerTools from "./composer-tools";
import ComposerActions from "./composer-actions";
import QuickReplies from "./quick-replies";
import TemplateComposer from "./template-composer";
import TeamPanel from "./team-panel";
import CommercialBoard from "./commercial-board";
import DeleteConversation from "./delete-conversation";
import ClientNameEditor from "./client-name-editor";
import FinancialTags from "./financial-tags";
import GroupsWorkspace, { type GroupDraft } from "./groups-workspace";
import PhotoCapture, { type PhotoSessions } from "./photo-capture";
import DesktopCamera from "./desktop-camera";
import StoreInvitation, { type StoreInvitationChoice } from "./store-invitation";
import { renderCrmQuickReply } from "@/lib/crm-quick-replies";
import styles from "./crm.module.css";
import invitationStyles from "./store-invitation.module.css";

type Integration = { configured: boolean; canSend: boolean; message: string; canAudio?: boolean; canTemplates?: boolean };
type Inbox = Omit<CrmInbox, "actor"> & { actor: CrmPublicAccessActor; integration?: Integration };
type SendResult = { message: CrmMessage | null; uncertain?: boolean; canResume?: boolean; canCancel?: boolean; canStartNew?: boolean };
type StoreInvitationIntent = { conversationId: string; sedeId: number };
type Draft = { text: string; file: File | null; quote: CrmMessage | null; requestId: string | null; version: number | null; locked: boolean; outcome: "missing" | "pending" | null; error: string; canResume: boolean; canCancel: boolean; canStartNew?: boolean; welcomeText?: string; photoFromQr?: boolean; storeInvitationSedeId?: number; restored?: boolean };
const emptyDraft: Draft = { text: "", file: null, quote: null, requestId: null, version: null, locked: false, outcome: null, error: "", canResume: false, canCancel: false, canStartNew: false };
function separateText(file: File | null) { return Boolean(file && (file.type.startsWith("audio/") || file.type === "application/ogg" || file.type === "image/webp")); }
const statusNames = { pending: "Pendiente", open: "En atención", closed: "Cerrada" };
const filters: { value: CrmFilters["filter"]; label: string }[] = [{ value: "all", label: "Todas" }, { value: "mine", label: "Mi bandeja" }, { value: "unassigned", label: "Sin asignar" }, { value: "pending", label: "Pendientes" }, { value: "open", label: "En atención" }, { value: "closed", label: "Cerradas" }, { value: "attended", label: "Atendidas" }, { value: "unread", label: "No leídos" }, { value: "unanswered", label: "Sin responder" }];
const supportedTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf", "audio/aac", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/mpeg", "audio/mp3", "audio/amr", "audio/ogg", "application/ogg", "video/mp4", "video/3gpp"];
const accepted = new Set(["accepted", "sent", "delivered", "read"]);
const deliveryNames: Record<string, string> = { queued: "En cola", sending: "Enviando", accepted: "Aceptado por WhatsApp", sent: "Enviado", delivered: "Entregado", read: "Leído", failed: "No enviado", uncertain: "Por confirmar" };
const dateFormatter = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const timeFormatter = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", hour: "2-digit", minute: "2-digit" });
const dayFormatter = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", year: "numeric", month: "short", day: "2-digit" });
function messageDay(value: string) { return Number.isFinite(Date.parse(value)) ? dayFormatter.format(new Date(value)) : "Fecha no disponible"; }
function date(value: string | null | undefined, short = false) { return value && Number.isFinite(Date.parse(value)) ? (short ? timeFormatter : dateFormatter).format(new Date(value)) : "—"; }
function initials(name: string) { return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "C"; }
function errorText(error: unknown) { return error instanceof Error ? error.message : "No se pudo completar la solicitud."; }
function validation(draft: Draft) {
  if (!draft.text.trim() && !draft.file) return "Escribe un mensaje o adjunta un archivo.";
  if (draft.file) {
    if (!supportedTypes.includes(draft.file.type)) return "Usa una imagen JPG/PNG/WEBP, PDF, audio o video compatible.";
    const max = draft.file.type === "image/webp" ? 500 * 1024 : draft.file.type.startsWith("image/") ? 5 * 1024 * 1024 : 16 * 1024 * 1024;
    if (!draft.file.size || draft.file.size > max) return draft.file.type.startsWith("image/") ? "La imagen supera el tamaño permitido (JPG/PNG: 5 MB; sticker WEBP: 500 KB)." : "El archivo debe pesar entre 1 byte y 16 MB.";
  }
  if (draft.text.length > (draft.file && !separateText(draft.file) ? 1024 : 4096)) return draft.file && !separateText(draft.file) ? "El texto de un archivo admite hasta 1.024 caracteres." : "El mensaje admite hasta 4.096 caracteres.";
  return null;
}
class ApiError extends Error { constructor(message: string, readonly status: number, readonly code: string | null = null) { super(message); } }
const rejectedSendCodes = new Set([
  "INVALID_INPUT", "INVALID_MEDIA_NAME", "SIGNED_TEXT_TOO_LONG",
  "MEDIA_TOO_LARGE", "UNSUPPORTED_MEDIA", "INVALID_MEDIA_CONTENT", "INVALID_STICKER_DIMENSIONS",
  "VERSION_CONFLICT", "WINDOW_CLOSED", "WELCOME_REQUIRED", "INVALID_REPLY_CONTEXT", "STORE_INVITATION_UNAVAILABLE",
  "UNRESOLVED_SEND", "UNCERTAIN_DUPLICATE",
]);
function isRejectedSend(error: unknown): error is ApiError {
  return error instanceof ApiError && [400, 409, 413, 415].includes(error.status) && !!error.code && rejectedSendCodes.has(error.code);
}
async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store", credentials: "same-origin", headers: { ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...init.headers } });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(typeof body?.error === "string" ? body.error : "No se pudo completar la solicitud.", response.status, typeof body?.code === "string" ? body.code : null);
  return body as T;
}
function sendBody(attempt: Draft) {
  if (attempt.storeInvitationSedeId !== undefined) return JSON.stringify({
    action: "invite-store", sedeId: attempt.storeInvitationSedeId, version: attempt.version, requestId: attempt.requestId,
  });
  const form = new FormData();
  form.set("requestId", attempt.requestId!);
  form.set("version", String(attempt.version));
  form.set("text", attempt.welcomeText || (separateText(attempt.file) ? "" : attempt.text.trim()));
  if (!attempt.welcomeText && attempt.file) form.set("file", attempt.file);
  if (!attempt.welcomeText && attempt.quote?.id) form.set("replyToMessageId", attempt.quote.id);
  return form;
}
function mediaUrl(value: string | null | undefined) { return typeof value === "string" && /^\/api\/crm\/[0-9a-f-]{36}\/messages\/[0-9a-f-]{36}\/media$/i.test(value) ? value : null; }

export default function CrmWorkspace({ actor, canAccessInternal = false }: { actor: CrmPublicAccessActor; canAccessInternal?: boolean }) {
  const [inbox, setInbox] = useState<Inbox | null>(null), [loadedDetail, setDetail] = useState<CrmDetail | null>(null);
  const currentActor = inbox?.actor ?? actor;
  const [selected, setSelected] = useState<string | null>(null), [search, setSearch] = useState("");
  const detail = loadedDetail?.conversation.id === selected ? loadedDetail : null;
  const [filter, setFilter] = useState<CrmFilters["filter"]>(currentActor.central ? "all" : "mine");
  const [stage, setStage] = useState(""), [advisor, setAdvisor] = useState(""), [page, setPage] = useState(1);
  const [view, setView] = useState<"inbox" | "closed" | "board" | "team" | "groups">("inbox"), [showContact, setShowContact] = useState(false);
  const [loading, setLoading] = useState(true), [detailLoading, setDetailLoading] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [detailError, setDetailError] = useState(""), [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({}), [available, setAvailable] = useState(false), [presenceBusy, setPresenceBusy] = useState(false);
  const [live, setLive] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const [viewer, setViewer] = useState<{ url: string; name: string } | null>(null), [now, setNow] = useState(() => Date.now());
  const [groupsRevision, setGroupsRevision] = useState(0);
  const queryScope = JSON.stringify([view, search, filter, stage, advisor, page, currentActor.central, actor.key]);
  const selectedRef = useRef<string | null>(null), mounted = useRef(true), locked = useRef(false), accessBlocked = useRef(false);
  const listRequest = useRef(0), detailRequest = useRef(0), currentDetail = useRef<CrmDetail | null>(null), availableRef = useRef(false);
  const operations = useRef(new Set<AbortController>()), mutationIntent = useRef<{ payload: string; id: string; version: number } | null>(null);
  const messages = useRef<HTMLDivElement>(null), followLatest = useRef(true), chatHeading = useRef<HTMLHeadingElement>(null);
  const viewRef = useRef(view), inboxRead = useRef<AbortController | null>(null), detailRead = useRef<AbortController | null>(null);
  const groupRecovery = useRef<GroupDraft | null>(null);
  const photoSessions = useRef<PhotoSessions>(new Map());
  const readMarkers = useRef(new Set<string>());
  const acknowledgedReads = useRef(new Map<string, string>());
  const currentQuery = useRef(queryScope), loadedQuery = useRef(queryScope);
  const recoveryRead = useRef<AbortController | null>(null);
  const inboxScroll = useRef<HTMLDivElement>(null), inboxPosition = useRef(0), restoreInbox = useRef(false);
  const openedRow = useRef<HTMLButtonElement>(null), chatMenu = useRef<HTMLDetailsElement>(null);
  currentQuery.current = queryScope;
  viewRef.current = view;
  currentDetail.current = detail;
  const section = view === "closed" ? "closed" : "active";
  const draft = selected ? drafts[selected] || emptyDraft : emptyDraft;
  const me = inbox?.team.find(item => item.profileId === actor.profileId);
  const canReply = Boolean(detail?.permissions.canSend && detail.messaging.canReply && Date.parse(detail.messaging.windowExpiresAt || "") > now);
  const invitationUnavailable = !detail ? "Espera a que cargue el contacto."
    : busy || draft.locked ? "Resuelve el envío en curso antes de invitar a tienda."
    : !canReply ? detail?.messaging.reason || "El envío no está disponible en esta conversación."
    : detail?.welcome ? "Envía la bienvenida antes de invitar a tienda." : null;
  const results = loadedQuery.current === queryScope ? inbox : null;
  const unassignedCount = inbox?.schemaReady ? inbox.metrics.activeUnassigned : undefined;
  const listPending = loading || !results && !error;
  const hasFilters = Boolean(search.trim() || stage || advisor || filter !== (currentActor.central ? "all" : "mine"));
  const otherSection = results?.otherSection;
  const canCrossSection = Boolean(stage && !listPending && otherSection && otherSection.total > 0 && otherSection.section !== section &&
    (otherSection.section === "closed" ? !["pending", "open", "unanswered"].includes(filter) : filter !== "closed"));

  const clearSelection = useCallback(() => {
    ++detailRequest.current; detailRead.current?.abort(); selectedRef.current = null; currentDetail.current = null; mutationIntent.current = null;
    setSelected(null); setDetail(null); setViewer(null); setDetailError(""); setShowContact(false); setDetailLoading(false);
  }, []);
  const clearAccess = useCallback((message: string, global = false) => {
    clearSelection(); groupRecovery.current = null; photoSessions.current.clear(); setDrafts({}); setDetailError(message);
    if (global) { accessBlocked.current = true; ++listRequest.current; setInbox(null); setError(message); }
  }, [clearSelection]);
  const handleAccess = useCallback((failure: unknown, conversationId?: string) => {
    if (!(failure instanceof ApiError) || ![401, 403, 404].includes(failure.status)) return false;
    if (failure.status === 404 && conversationId && selectedRef.current !== conversationId) return true;
    clearAccess(errorText(failure), failure.status !== 404); return true;
  }, [clearAccess]);
  const handleBoardDenied = useCallback((message: string, status: number) => clearAccess(message, status !== 404), [clearAccess]);
  const setDeletionLock = useCallback((value: boolean) => { locked.current = value; setBusy(value); }, []);
  const loadInbox = useCallback(async (quiet = false, signal?: AbortSignal) => {
    if (accessBlocked.current || signal?.aborted || viewRef.current !== view || currentQuery.current !== queryScope) return;
    const request = ++listRequest.current;
    inboxRead.current?.abort(); const controller = new AbortController(); inboxRead.current = controller;
    const abortRead = () => controller.abort(), readSignal = controller.signal;
    signal?.addEventListener("abort", abortRead, { once: true });
    if (!quiet) setLoading(true);
    try {
      const query = new URLSearchParams({ section, search, filter, page: String(page), ...(stage ? { stage } : {}), ...(advisor && currentActor.central ? { assigneeProfileId: advisor } : {}) });
      const result = await api<Inbox>(`/api/crm?${query}`, { signal: readSignal });
      if (mounted.current && !readSignal.aborted && request === listRequest.current && viewRef.current === view && currentQuery.current === queryScope) { if (result.actor.key !== actor.key) { clearAccess("La sesión cambió. Vuelve a abrir el CRM.", true); return; } if (advisor && currentActor.central && !result.team.some(item => String(item.profileId) === advisor)) { setAdvisor(""); setPage(1); } if (!result.actor.central && !result.team.some(item => item.profileId === result.actor.profileId && item.enabled)) { availableRef.current = false; setAvailable(false); } if (filter === "unread" && page > Math.max(1, Math.ceil(result.total / result.pageSize))) setPage(Math.max(1, Math.ceil(result.total / result.pageSize))); loadedQuery.current = queryScope; setInbox(result); setError(""); }
    } catch (failure) { if (mounted.current && !readSignal.aborted && request === listRequest.current && viewRef.current === view && currentQuery.current === queryScope && !handleAccess(failure)) setError(errorText(failure)); }
    finally { signal?.removeEventListener("abort", abortRead); if (inboxRead.current === controller) inboxRead.current = null; if (mounted.current && !readSignal.aborted && request === listRequest.current && viewRef.current === view && currentQuery.current === queryScope) setLoading(false); }
  }, [view, section, search, filter, page, stage, advisor, currentActor.central, actor.key, queryScope, clearAccess, handleAccess]);
  const reloadInbox = useRef(loadInbox);
  reloadInbox.current = loadInbox;
  const handlePresenceAccess = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 403 && failure.code === "CRM_ADVISOR_NOT_IN_TEAM") {
      availableRef.current = false; setAvailable(false); setNotice("Tu perfil ya no forma parte del equipo del CRM. Puedes consultar tu historial cerrado."); void reloadInbox.current(true); return true;
    }
    return handleAccess(failure);
  }, [handleAccess]);
  const loadDetail = useCallback(async (id: string, quiet = false, signal?: AbortSignal) => {
    if (accessBlocked.current || signal?.aborted || selectedRef.current !== id) return;
    const request = ++detailRequest.current, requestedView = viewRef.current;
    detailRead.current?.abort(); const controller = new AbortController(); detailRead.current = controller;
    const abortRead = () => controller.abort(), readSignal = controller.signal;
    signal?.addEventListener("abort", abortRead, { once: true });
    if (!quiet) setDetailLoading(true);
    try {
      const result = await api<CrmDetail>(`/api/crm/${encodeURIComponent(id)}`, { signal: readSignal });
      if (mounted.current && !readSignal.aborted && request === detailRequest.current && selectedRef.current === id && requestedView === viewRef.current) {
        if (result?.conversation?.id !== id) throw new Error("No se pudo confirmar la conversación seleccionada. Vuelve a intentarlo.");
        if (requestedView === "inbox" && result.conversation.status === "closed" || requestedView === "closed" && result.conversation.status !== "closed") {
          ++listRequest.current; inboxRead.current?.abort(); clearSelection();
          setInbox(current => current && current.conversations.some(item => item.id === id) ? { ...current, conversations: current.conversations.filter(item => item.id !== id), total: Math.max(0, current.total - 1) } : current);
          void reloadInbox.current(true); return;
        }
        setDetail(result); setDetailError("");
      }
    } catch (failure) { if (mounted.current && !readSignal.aborted && request === detailRequest.current && selectedRef.current === id && !handleAccess(failure)) { setDetailError(errorText(failure)); if (!quiet) setDetail(null); } }
    finally { signal?.removeEventListener("abort", abortRead); if (detailRead.current === controller) detailRead.current = null; if (mounted.current && !readSignal.aborted && request === detailRequest.current) setDetailLoading(false); }
  }, [handleAccess, clearSelection]);
  const refresh = useCallback(() => { if (!accessBlocked.current && !locked.current) { void loadInbox(true); if (selectedRef.current) void loadDetail(selectedRef.current, true); } }, [loadInbox, loadDetail]);

  const markVisibleRead = useCallback(() => {
    const current = currentDetail.current;
    if (!current?.readThrough || !current.conversation.unreadCount || selectedRef.current !== current.conversation.id ||
      !mounted.current || accessBlocked.current || showContact || !followLatest.current || document.visibilityState !== "visible" || !navigator.onLine || !messages.current?.getClientRects().length) return;
    const id = current.conversation.id, boundary = current.readThrough, version = current.conversation.version, query = currentQuery.current;
    const key = `${id}:${boundary}`, markers = readMarkers.current;
    if (markers.has(key) || acknowledgedReads.current.get(id) === boundary) return;
    const controller = new AbortController(), pending = operations.current;
    markers.add(key); pending.add(controller);
    const timer = setTimeout(() => controller.abort(), 10_000);
    void api<{ ok?: boolean; unreadCount?: number } | null>(`/api/crm/${encodeURIComponent(id)}/read`, {
      method: "POST", body: JSON.stringify({ readThrough: boundary }), signal: controller.signal,
    }).then(result => {
      if (!mounted.current || accessBlocked.current) return;
      if (result?.ok !== true || typeof result.unreadCount !== "number" || !Number.isSafeInteger(result.unreadCount) || result.unreadCount < 0) throw new Error("El servidor no confirmó la lectura.");
      const unreadCount = result.unreadCount;
      if (currentDetail.current?.conversation.id === id && currentDetail.current.readThrough === boundary && currentDetail.current.conversation.version === version) acknowledgedReads.current.set(id, boundary);
      setDetail(value => value?.conversation.id === id && value.readThrough === boundary && value.conversation.version === version
        ? { ...value, conversation: { ...value.conversation, unreadCount } } : value);
      // A GET started before the committed read must not restore its old badge.
      if (currentQuery.current === query) { ++listRequest.current; inboxRead.current?.abort(); }
      setInbox(value => {
        if (!value || currentQuery.current !== query) return value;
        const previous = value.conversations.find(item => item.id === id && item.version === version);
        if (!previous) return value;
        const wasUnread = (previous.unreadCount || 0) > 0, isUnread = unreadCount > 0, remove = filter === "unread" && !isUnread;
        return { ...value, total: Math.max(0, value.total - Number(remove)),
          conversations: remove ? value.conversations.filter(item => item.id !== id) : value.conversations.map(item => item.id === id ? { ...item, unreadCount } : item),
          metrics: { ...value.metrics, ...(typeof value.metrics.unread === "number" ? { unread: Math.max(0, value.metrics.unread + Number(isUnread) - Number(wasUnread)) } : {}) } };
      });
      void reloadInbox.current(true);
      if (selectedRef.current === id && (unreadCount > 0 || detailRead.current)) {
        ++detailRequest.current; detailRead.current?.abort();
        void loadDetail(id, true);
      }
    }).catch(failure => {
      if (mounted.current && !controller.signal.aborted && selectedRef.current === id && !handleAccess(failure) && failure instanceof ApiError && failure.code === "INVALID_READ_BOUNDARY") void loadDetail(id, true);
    }).finally(() => { clearTimeout(timer); markers.delete(key); pending.delete(controller); });
  }, [filter, handleAccess, loadDetail, showContact]);

  useEffect(() => { mounted.current = true; const pending = operations.current, reads = [inboxRead, detailRead]; return () => { mounted.current = false; pending.forEach(controller => controller.abort()); reads.forEach(ref => ref.current?.abort()); }; }, []);
  useEffect(() => { const controller = new AbortController(); const timer = setTimeout(() => void loadInbox(false, controller.signal), 250); return () => { clearTimeout(timer); controller.abort(); }; }, [loadInbox]);
  useEffect(() => { if (!selected) return; const controller = new AbortController(); const timer = setTimeout(() => void loadDetail(selected, false, controller.signal), 0); return () => { clearTimeout(timer); controller.abort(); }; }, [selected, loadDetail]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    if (detail && selectedRef.current === detail.conversation.id && followLatest.current) {
      messages.current?.scrollTo({ top: messages.current.scrollHeight });
      const timer = setTimeout(markVisibleRead, 0);
      return () => clearTimeout(timer);
    }
  }, [detail, markVisibleRead, showContact]);
  useEffect(() => { if (selected) chatHeading.current?.focus({ preventScroll: true }); }, [selected]);
  useEffect(() => {
    let source: EventSource | null = null, disposed = false, scheduled: ReturnType<typeof setTimeout> | null = null;
    const readable = () => document.visibilityState === "visible" && navigator.onLine && !accessBlocked.current;
    const invalidate = () => { if (!readable() || scheduled) return; scheduled = setTimeout(() => { scheduled = null; if (!disposed) refresh(); }, 300); };
    const invalidateGroups = () => { if (!disposed && readable()) setGroupsRevision(value => value + 1); };
    const connect = () => {
      source?.close(); source = null;
      if (!readable() || typeof EventSource === "undefined") return;
      const stream = new EventSource("/api/crm/events"); source = stream;
      stream.onopen = () => { if (!disposed) { setLive("connected"); invalidate(); } };
      stream.onerror = () => { if (!disposed) setLive("reconnecting"); };
      stream.onmessage = invalidate;
      for (const event of ["invalidate", "crm", "change", "refresh", "ready"]) stream.addEventListener(event, invalidate);
      stream.addEventListener("groups", invalidateGroups); stream.addEventListener("invalidate", invalidateGroups);
      stream.addEventListener("degraded", () => { if (!disposed) setLive("reconnecting"); });
      stream.addEventListener("unauthorized", () => { if (!disposed) { stream.close(); clearAccess("Tu sesión o permiso de CRM cambió. Vuelve a abrir el CRM.", true); setLive("reconnecting"); } });
      stream.addEventListener("heartbeat", event => { if (!disposed) { try { const frame = JSON.parse((event as MessageEvent).data); setLive(frame.connected ? "connected" : "reconnecting"); } catch { setLive("reconnecting"); } } });
    };
    const visible = () => { connect(); if (readable()) invalidate(); };
    connect();
    const timer = setInterval(() => { if (readable()) invalidate(); }, 20000);
    document.addEventListener("visibilitychange", visible); window.addEventListener("online", visible); window.addEventListener("offline", visible);
    return () => { disposed = true; source?.close(); if (scheduled) clearTimeout(scheduled); clearInterval(timer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", visible); window.removeEventListener("offline", visible); };
  }, [refresh, clearAccess]);
  useEffect(() => {
    if (currentActor.central || !inbox?.schemaReady || !me?.enabled) { availableRef.current = false; return; }
    let active = true, pending = false;
    const pulse = async () => {
      if (pending || accessBlocked.current) return;
      pending = true;
      try { await api("/api/crm/presence", { method: "POST", body: JSON.stringify({ available: availableRef.current && document.visibilityState === "visible" && navigator.onLine }) }); }
      catch (failure) { if (active && !handlePresenceAccess(failure)) setError(errorText(failure)); }
      finally { pending = false; }
    };
    const leave = () => { if (navigator.sendBeacon) navigator.sendBeacon("/api/crm/presence", new Blob([JSON.stringify({ available: false })], { type: "application/json" })); };
    void pulse(); const timer = setInterval(() => void pulse(), 25000);
    document.addEventListener("visibilitychange", pulse); window.addEventListener("online", pulse); window.addEventListener("offline", pulse); window.addEventListener("pagehide", leave);
    return () => { active = false; clearInterval(timer); document.removeEventListener("visibilitychange", pulse); window.removeEventListener("online", pulse); window.removeEventListener("offline", pulse); window.removeEventListener("pagehide", leave); leave(); };
  }, [currentActor.central, inbox?.schemaReady, me?.enabled, handlePresenceAccess]);
  useEffect(() => {
    // Layout, focus and transient request failures can postpone the first
    // attempt. Retry only the exact rendered boundary while it remains visible.
    const retry = () => markVisibleRead(), timer = setInterval(retry, 5000);
    document.addEventListener("visibilitychange", retry); window.addEventListener("focus", retry); window.addEventListener("resize", retry); window.addEventListener("online", retry);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", retry); window.removeEventListener("focus", retry); window.removeEventListener("resize", retry); window.removeEventListener("online", retry); };
  }, [markVisibleRead]);
  useEffect(() => {
    if (selected || !restoreInbox.current || !inboxScroll.current) return;
    restoreInbox.current = false;
    inboxScroll.current.scrollTop = inboxPosition.current;
    if (openedRow.current?.isConnected) openedRow.current.focus({ preventScroll: true });
  }, [selected]);
  useEffect(() => {
    if (!selected) return;
    const dismiss = (event: Event) => {
      const menu = chatMenu.current;
      if (menu?.open && !menu.querySelector("dialog[open]") && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [selected]);

  function select(id: string | null) {
    if (!id) { clearSelection(); return; }
    detailRead.current?.abort();
    selectedRef.current = id; ++detailRequest.current; mutationIntent.current = null; followLatest.current = true;
    setSelected(id); setDetail(null); setDetailError(""); setShowContact(false); setViewer(null); setNotice(""); setDetailLoading(true);
    if (id && !drafts[id]) {
      try {
        const raw = sessionStorage.getItem(`conectamos-crm-send:${actor.key}:${id}`), saved = raw && JSON.parse(raw);
        if (saved && /^[0-9a-f-]{36}$/i.test(saved.requestId) && Number.isSafeInteger(saved.version) && saved.version > 0) {
          const storeInvitationSedeId = Number.isSafeInteger(saved.storeInvitationSedeId) && saved.storeInvitationSedeId > 0 ? saved.storeInvitationSedeId : undefined;
          patchDraft(id, { ...emptyDraft, requestId: saved.requestId, version: saved.version, storeInvitationSedeId, locked: true, restored: true, outcome: "pending", error: "Consultando un envío anterior…" });
        }
      } catch { /* Recovery remains in memory if browser storage is unavailable. */ }
    }
  }
  function selectFromInbox(id: string, row?: HTMLButtonElement) {
    inboxPosition.current = inboxScroll.current?.scrollTop ?? 0;
    openedRow.current = row ?? null;
    select(id);
  }
  function returnToInbox() {
    restoreInbox.current = true;
    clearSelection();
  }
  function closeChatMenu() {
    if (!chatMenu.current?.open) return;
    chatMenu.current.open = false;
    chatMenu.current.querySelector("summary")?.focus();
  }
  function invalidateQuery() { ++listRequest.current; inboxRead.current?.abort(); setLoading(true); setError(""); }
  function changeFilter(next: CrmFilters["filter"]) {
    if (next === filter && page === 1 && !(next === "unassigned" && advisor)) return;
    invalidateQuery(); setFilter(next); setPage(1);
    if (next === "unassigned") setAdvisor("");
    setInbox(current => current ? { ...current, conversations: [], total: 0, otherSection: null, page: 1 } : current);
  }
  function changeInboxAdvisor(next: string) {
    if (next === advisor) return;
    invalidateQuery(); setAdvisor(next); setPage(1);
    if (next && filter === "unassigned") setFilter("all");
  }
  function navigate(next: typeof view, preserveFilters = false) {
    if (next === viewRef.current || next === "team" && !currentActor.central || next === "groups" && !currentActor.central && !(me?.active && me.enabled)) return;
    viewRef.current = next; ++listRequest.current; inboxRead.current?.abort(); clearSelection();
    setPage(1); if (!preserveFilters) setFilter(currentActor.central ? "all" : "mine"); setLoading(true); setError("");
    setInbox(current => current ? { ...current, conversations: [], total: 0, otherSection: null, page: 1 } : current); setView(next);
  }
  function rememberSend(id: string, attempt: Draft | null) { try { const key = `conectamos-crm-send:${actor.key}:${id}`; if (attempt) sessionStorage.setItem(key, JSON.stringify({ requestId: attempt.requestId, version: attempt.version, storeInvitationSedeId: attempt.storeInvitationSedeId })); else sessionStorage.removeItem(key); } catch { /* Never repeat a provider request merely because browser storage is unavailable. */ } }
  function patchDraft(id: string, patch: Partial<Draft>) { setDrafts(current => ({ ...current, [id]: { ...(current[id] || emptyDraft), ...patch } })); }
  async function loadStoreInvitations(signal: AbortSignal) {
    try {
      const result = await api<{ sedes: StoreInvitationChoice[] }>("/api/crm/store-invitations", { signal });
      if (!Array.isArray(result?.sedes)) throw new Error("No se pudo confirmar la lista de sedes.");
      return result.sedes;
    } catch (failure) {
      if (!signal.aborted && mounted.current && selectedRef.current === selected && failure instanceof ApiError && [401, 403].includes(failure.status)) handleAccess(failure);
      throw failure;
    }
  }
  async function operation<T>(callback: (signal: AbortSignal) => Promise<T>, timeoutMs = 30000): Promise<T> {
    const controller = new AbortController(); operations.current.add(controller); const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { return await callback(controller.signal); } finally { clearTimeout(timer); operations.current.delete(controller); }
  }
  async function mutate(input: Omit<CrmMutation, "requestId" | "version">) {
    const current = currentDetail.current;
    if (!current || !selected || selectedRef.current !== selected || current.conversation.id !== selected ||
      locked.current || accessBlocked.current || !(input.action === "assign" ? current.permissions.assign : current.permissions.manage)) return false;
    const id = current.conversation.id, payload = JSON.stringify({ conversationId: id, ...input });
    if (mutationIntent.current?.payload !== payload) mutationIntent.current = { payload, id: crypto.randomUUID(), version: current.conversation.version };
    const attempt = mutationIntent.current;
    locked.current = true; setBusy(true); setDetailError("");
    try {
      const result = await operation(signal => api<{ ok?: boolean } | null>(`/api/crm/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ ...input, version: attempt.version, requestId: attempt.id }), signal }));
      if (result?.ok !== true) throw new Error("El servidor no confirmó el cambio. Actualiza o reintenta la misma gestión.");
      if (mutationIntent.current === attempt) mutationIntent.current = null;
      if (!mounted.current) return false;
      if (selectedRef.current === id) setNotice("Gestión guardada.");
      await Promise.all([loadInbox(true), selectedRef.current === id ? loadDetail(id, true) : Promise.resolve()]); return true;
    } catch (failure) { if (mounted.current && selectedRef.current === id && !handleAccess(failure)) { setDetailError(errorText(failure)); if (failure instanceof ApiError && failure.status === 409) { if (mutationIntent.current === attempt) mutationIntent.current = null; await loadDetail(id, true); } } return false; }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  }
  async function changeAvailability(next: boolean) {
    if (presenceBusy || !me?.enabled) return;
    setPresenceBusy(true);
    try { await operation(signal => api("/api/crm/presence", { method: "POST", body: JSON.stringify({ available: next }), signal })); if (mounted.current) { availableRef.current = next; setAvailable(next); await loadInbox(true); } }
    catch (failure) { if (mounted.current && !handlePresenceAccess(failure)) setError(errorText(failure)); }
    finally { if (mounted.current) setPresenceBusy(false); }
  }
  async function updateTeamMembership(profileId: number, enabled: boolean) {
    if (!currentActor.canManageAdvisors || locked.current) return false; locked.current = true; setBusy(true);
    try {
      const result = await operation(signal => api<{ unassignedCount: number }>("/api/crm/advisors", { method: "PATCH", body: JSON.stringify({ profileId, enabled }), signal }));
      if (!mounted.current) return false;
      if (!enabled && advisor === String(profileId)) { setAdvisor(""); setPage(1); }
      setNotice(enabled ? "Asesor agregado al CRM. Ya puedes asignarle conversaciones manualmente." : `Asesor retirado del CRM. ${result.unassignedCount} conversaciones abiertas quedaron pendientes de reasignación.`);
      await loadInbox(true); return true;
    }
    catch (failure) { if (mounted.current && !handleAccess(failure)) setError(errorText(failure)); return false; }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  }
  async function saveAssignmentPolicy(input: CrmAssignmentPolicyInput) {
    if (currentActor.role !== "admin" || locked.current || accessBlocked.current) throw new Error("No puedes cambiar la política de asignación en este momento.");
    locked.current = true; setBusy(true);
    try {
      const result = await operation(signal => api<{ok?: boolean}>("/api/crm/assignment-policy", {method:"PATCH",body:JSON.stringify(input),signal}));
      if (result?.ok !== true) throw new Error("El servidor no confirmó el cambio. Reintenta la misma solicitud.");
      if (mounted.current) { setNotice("Modo de asignación guardado. Los chats existentes conservan su gestión."); await loadInbox(true); }
    } catch (failure) { if (mounted.current) { handleAccess(failure); if (failure instanceof ApiError && failure.status === 409) await loadInbox(true); } throw failure; }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  }
  async function assignPendingCampaigns() {
    if (!currentActor.canManageAdvisors || locked.current || accessBlocked.current) return;
    locked.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const result = await operation(signal => api<{ assigned: number; considered: number }>("/api/crm/campaign-assignment", { method: "POST", body: "{}", signal }), 45_000);
      if (!result || !Number.isSafeInteger(result.assigned) || !Number.isSafeInteger(result.considered) || result.assigned < 0 || result.assigned > result.considered) {
        throw new Error("El servidor no confirmó el reparto. Actualiza la bandeja antes de volver a intentarlo.");
      }
      if (!mounted.current) return;
      const assigned = result.assigned === 1 ? "Se asignó 1 chat de campaña." : `Se asignaron ${result.assigned} chats de campañas.`;
      const pending = result.considered - result.assigned;
      const remaining = pending === 1 ? "Quedó 1 chat pendiente." : `Quedaron ${pending} chats pendientes.`;
      if (result.considered === 0) setNotice("No hay chats pendientes con origen confirmado en campañas activas.");
      else if (pending && !result.assigned) setNotice(`${remaining} Revisa si hay asesores disponibles para el reparto.`);
      else setNotice(pending ? `${assigned} ${remaining}` : assigned);
      await loadInbox(true);
    } catch (failure) {
      if (mounted.current && !handleAccess(failure)) setError(errorText(failure));
    } finally {
      locked.current = false; if (mounted.current) setBusy(false);
    }
  }
  function receiveFiles(files: File[], photoFromQr = false) {
    const id = selectedRef.current, current = currentDetail.current;
    if (!id || id !== selected || current?.conversation.id !== id || !current.permissions.canSend || locked.current || draft.locked || !canReply) return "El envío no está disponible en esta conversación.";
    if (files.length !== 1) return "Adjunta un archivo por mensaje.";
    if (photoFromQr && draft.file) return "Envía o quita el archivo actual antes de recibir otra foto.";
    const invalid = validation({ ...draft, text: "", file: files[0] }); if (invalid) return invalid;
    patchDraft(id, { file: files[0], photoFromQr, error: "" }); return null;
  }
  function releaseSend(id: string, attempt: Draft, error: string) {
    rememberSend(id, null);
    patchDraft(id, { ...emptyDraft, text: attempt.text, file: attempt.file, quote: attempt.quote, photoFromQr: attempt.photoFromQr, welcomeText: undefined, storeInvitationSedeId: undefined, restored: false, error });
  }
  function recordResult(id: string, attempt: Draft, result: SendResult, options: { rejection?: string; fromStatusQuery?: boolean } = {}) {
    const { message, uncertain = false } = result;
    const capabilities = {
      canResume: result.canResume === true,
      canCancel: result.canCancel === true,
      canStartNew: options.fromStatusQuery === true && result.canStartNew === true && message?.deliveryStatus === "uncertain",
    };
    if (!message) {
      const error = capabilities.canCancel ? "El intento aún no está registrado. Puedes cancelarlo para volver a escribir." : "El servidor aún no registra este intento. Consulta otra vez antes de preparar otro.";
      patchDraft(id, { ...attempt, ...capabilities, restored: false, outcome: "missing", error }); return;
    }
    if (!uncertain && message.deliveryStatus === "failed") {
      releaseSend(id, attempt, options.rejection || message.deliveryError || "El mensaje no se envió.");
      return;
    }
    if (!uncertain && accepted.has(message.deliveryStatus)) {
      rememberSend(id, null);
      const remaining = attempt.welcomeText || attempt.storeInvitationSedeId !== undefined
        ? { ...emptyDraft, text: attempt.welcomeText && attempt.text.trim() === attempt.welcomeText ? "" : attempt.text, file: attempt.file, quote: attempt.quote, photoFromQr: attempt.photoFromQr }
        : { ...emptyDraft, text: separateText(attempt.file) ? attempt.text : "" };
      setDrafts(current => ({ ...current, [id]: remaining }));
      if (attempt.welcomeText) setDetail(value => value?.conversation.id === id ? { ...value, welcome: null } : value);
      if (selectedRef.current === id) {
        setNotice(attempt.welcomeText ? "WhatsApp aceptó la bienvenida. Ya puedes continuar la conversación."
          : attempt.storeInvitationSedeId !== undefined ? "WhatsApp aceptó la invitación a tienda. La entrega se actualizará en la conversación."
          : "WhatsApp aceptó el mensaje. La entrega se actualizará en la conversación.");
      }
    }
    else patchDraft(id, { ...attempt, ...capabilities, restored: false, outcome: "pending", error: message.deliveryError || "El envío sigue pendiente de confirmación. Consulta su estado antes de enviar otra vez." });
  }
  async function cancelSend(id: string, attempt: Draft, error = "") {
    const result = await operation(signal => api<{ cancelled?: boolean; ok?: boolean }>(`/api/crm/${encodeURIComponent(id)}/messages`, { method: "DELETE", body: JSON.stringify({ requestId: attempt.requestId }), signal }));
    if (result?.cancelled !== true && result?.ok !== true) throw new Error("No se confirmó la cancelación. Consulta el estado.");
    if (mounted.current && !accessBlocked.current) releaseSend(id, attempt, error);
    else rememberSend(id, null);
  }
  async function reconcileRejectedSend(id: string, attempt: Draft, rejection: ApiError) {
    try {
      const url = `/api/crm/${encodeURIComponent(id)}/messages?requestId=${encodeURIComponent(attempt.requestId!)}`;
      const result = await operation(signal => api<SendResult>(url, { signal }));
      if (!mounted.current || accessBlocked.current) return true;
      if (result.message) recordResult(id, attempt, result, { rejection: rejection.message, fromStatusQuery: true });
      else if (result.canCancel === true) await cancelSend(id, attempt, rejection.message);
      else return false;
      if (selectedRef.current === id) await loadDetail(id, true);
      return true;
    } catch (failure) { return mounted.current && handleAccess(failure, id); }
  }
  async function send(retry = false, asWelcome = false, invitation?: StoreInvitationIntent) {
    const current = currentDetail.current;
    if (!current || !selected || selectedRef.current !== selected || current.conversation.id !== selected ||
      !current.permissions.canSend || locked.current || !canReply || accessBlocked.current) return;
    const id = current.conversation.id, previous = drafts[id] || emptyDraft;
    if (invitation && (invitation.conversationId !== id || !Number.isSafeInteger(invitation.sedeId) || invitation.sedeId < 1)) return;
    const storeInvitationSedeId = retry ? previous.storeInvitationSedeId : invitation?.sedeId;
    const welcomeText = retry ? previous.welcomeText : asWelcome ? current.welcome?.text : undefined;
    if (asWelcome && !welcomeText || previous.locked && !retry) return;
    if (storeInvitationSedeId !== undefined ? current.welcome || selectedRef.current !== id : !welcomeText && validation(previous)) return;
    const attempt: Draft = retry ? previous : { ...previous, welcomeText, storeInvitationSedeId, requestId: crypto.randomUUID(), version: current.conversation.version, locked: true, outcome: "pending", error: "" };
    rememberSend(id, attempt); patchDraft(id, attempt); locked.current = true; setBusy(true);
    try {
      const result = await operation(signal => api<SendResult>(`/api/crm/${encodeURIComponent(id)}/messages`, { method: "POST", body: sendBody(attempt), signal }), 60000);
      if (!mounted.current || accessBlocked.current) return;
      recordResult(id, attempt, result);
      await Promise.all([loadInbox(true), selectedRef.current === id ? loadDetail(id, true) : Promise.resolve()]);
    } catch (failure) {
      if (!mounted.current || handleAccess(failure, id)) return;
      if (isRejectedSend(failure) && await reconcileRejectedSend(id, attempt, failure)) return;
      if (mounted.current && !accessBlocked.current) patchDraft(id, { ...attempt, error: `${errorText(failure)} Consulta el estado de este intento antes de volver a enviar.` });
    }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  }
  async function resolveSend(action: "query" | "resume" | "cancel" = "query") {
    if (!selected || selectedRef.current !== selected || locked.current || !draft.locked || !draft.requestId) return;
    if (action === "resume" && !draft.canResume || action === "cancel" && !draft.canCancel) return;
    recoveryRead.current?.abort();
    const id = selected, attempt = draft; locked.current = true; setBusy(true);
    if (action !== "query") patchDraft(id, { canResume: false, canCancel: false, canStartNew: false });
    try {
      const url = `/api/crm/${encodeURIComponent(id)}/messages?requestId=${encodeURIComponent(attempt.requestId!)}`;
      if (action === "cancel") await cancelSend(id, attempt);
      else { const result = await operation(signal => api<SendResult>(action === "resume" ? `/api/crm/${encodeURIComponent(id)}/messages` : url, action === "resume" ? { method: "POST", body: JSON.stringify({ action: "resume", requestId: attempt.requestId }), signal } : { signal }), action === "resume" ? 60000 : 30000); if (mounted.current) recordResult(id, attempt, result, { fromStatusQuery: action === "query" }); }
      if (mounted.current) await Promise.all([loadInbox(true), selectedRef.current === id ? loadDetail(id, true) : Promise.resolve()]);
    } catch (failure) {
      if (!mounted.current || handleAccess(failure, id)) return;
      if (action === "resume" && isRejectedSend(failure) && await reconcileRejectedSend(id, attempt, failure)) return;
      patchDraft(id, { ...attempt, restored: false, canResume: false, canCancel: false, canStartNew: false, error: `${errorText(failure)} Consulta el estado antes de continuar.` });
    }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  }
  const checkRestoredSend = useEffectEvent(async (id: string, attempt: Draft, signal: AbortSignal) => {
    const current = () => !signal.aborted && mounted.current && selectedRef.current === id && !locked.current && !accessBlocked.current;
    if (!current()) return;
    const read = new AbortController();
    const stop = () => read.abort();
    signal.addEventListener("abort", stop, { once: true });
    const timeout = setTimeout(stop, 12000);
    try {
      const url = `/api/crm/${encodeURIComponent(id)}/messages?requestId=${encodeURIComponent(attempt.requestId!)}`;
      const result = await api<SendResult>(url, { signal: read.signal });
      if (!current()) return;
      recordResult(id, attempt, result, { fromStatusQuery: true });
      if (result.message && !result.uncertain && (result.message.deliveryStatus === "failed" || accepted.has(result.message.deliveryStatus))) void loadDetail(id, true);
    } catch (failure) {
      if (current() && !handleAccess(failure)) patchDraft(id, { restored: false, error: "No se pudo consultar el envío anterior. Usa Consultar envío para verificarlo." });
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
    }
  });
  useEffect(() => {
    if (!selected || !draft.restored || !draft.requestId || busy) return;
    const controller = new AbortController();
    recoveryRead.current = controller;
    void checkRestoredSend(selected, draft, controller.signal);
    return () => {
      controller.abort();
      if (recoveryRead.current === controller) recoveryRead.current = null;
    };
  }, [selected, draft, busy]);
  function startDifferentMessage() {
    if (!selected || selectedRef.current !== selected || locked.current || accessBlocked.current || !draft.canStartNew || !canReply || currentDetail.current?.welcome) return;
    recoveryRead.current?.abort();
    releaseSend(selected, emptyDraft, "El envío anterior sigue sin confirmarse. Escribe un mensaje diferente.");
  }
  function conversationDeleted(id: string) {
    rememberSend(id, null);
    photoSessions.current.delete(`conversation:${id}`);
    try { sessionStorage.removeItem(`conectamos-crm-template:${actor.key}:${id}`); } catch { /* No customer content is stored there. */ }
    setDrafts(current => { const next = { ...current }; delete next[id]; return next; });
    if (selectedRef.current === id) { select(null); setViewer(null); }
    setNotice("Conversación e historial eliminados definitivamente del CRM."); void loadInbox(true);
  }

  const isChatView = view === "inbox" || view === "closed";
  const overviewActions = <div className={styles.headingActions}><span className={styles.live} role="status" title="Actualización en vivo"><i data-connected={live === "connected"} />{live === "connected" ? "En vivo" : live === "connecting" ? "Conectando…" : "Reconectando…"}</span>{!currentActor.central && <label className={styles.availability} title="Indica si puedes recibir conversaciones nuevas."><input type="checkbox" checked={available} disabled={presenceBusy || !inbox?.schemaReady || !me?.enabled} onChange={event => void changeAvailability(event.target.checked)} />{available ? "Disponible" : "No disponible"}</label>}<Button variant="secondary" aria-label="Actualizar conversaciones" title="Actualizar conversaciones" disabled={loading || busy} onClick={() => refresh()}><DashboardIcon name="refresh" /><span className={styles.srOnly}>Actualizar</span></Button></div>;
  const overviewMetrics = <div className={styles.metrics} aria-label="Indicadores de conversaciones">{[{ label: "Pendientes", value: inbox?.metrics.pending, icon:"clock" as const }, { label: "En atención", value: inbox?.metrics.open, icon:"send" as const }, { label: "Cerradas", value: inbox?.metrics.closed, icon:"document" as const }, { label: "Conversión comercial", value: inbox ? `${inbox.metrics.conversion.toLocaleString("es-CO", { maximumFractionDigits: 1 })}%` : undefined, icon:"trend" as const }].map(item => <article key={item.label}><span className={styles.metricIcon} aria-hidden="true"><DashboardIcon name={item.icon} /></span><div><span>{item.label}</span><strong>{item.value ?? "—"}</strong></div></article>)}</div>;
  return <div className={styles.shell} data-chat-theme={isChatView ? "light" : undefined} data-crm-view={view === "team" ? "team" : undefined}>
    <header className={styles.topbar}>
      <Link href="/dashboard" className={styles.brand} aria-label="CONECTAMOS, ir al inicio" title="CONECTAMOS, ir al inicio"><Image src="/branding/conectamos-logo.png" alt="" width={38} height={38} priority /><span className={styles.railTooltip}><strong>CONECTAMOS</strong><small>Gestión comercial</small></span></Link>
      <nav aria-label="Navegación del CRM">
        <Link href="/dashboard" aria-label="Inicio" title="Inicio"><DashboardIcon name="home" /><span className={styles.railTooltip}>Inicio</span></Link>
        <button type="button" aria-label="Bandeja" title="Bandeja" aria-pressed={view === "inbox"} onClick={() => navigate("inbox")}><DashboardIcon name="send" /><span className={styles.railTooltip}>Bandeja</span></button>
        {canAccessInternal && <Link href="/dashboard/crm/mensajes" aria-label="Mensajes internos" title="Mensajes internos">
          <DashboardIcon name="message" />
          <span className={styles.railTooltip}>Mensajes internos</span>
        </Link>}
        <button type="button" aria-label="Cerrados" title="Cerrados" aria-pressed={view === "closed"} onClick={() => navigate("closed")}><DashboardIcon name="document" /><span className={styles.railTooltip}>Cerrados</span></button>
        <button type="button" aria-label="Tablero" title="Tablero" aria-pressed={view === "board"} onClick={() => navigate("board")}><DashboardIcon name="reports" /><span className={styles.railTooltip}>Tablero</span></button>
        {(currentActor.central || Boolean(me?.active && me.enabled)) && <button type="button" aria-label="Grupos" title="Grupos" aria-pressed={view === "groups"} onClick={() => navigate("groups")}><DashboardIcon name="users" /><span className={styles.railTooltip}>Grupos</span></button>}
        {currentActor.central && <button type="button" aria-label="Equipo" title="Equipo" aria-pressed={view === "team"} onClick={() => navigate("team")}><DashboardIcon name="users" /><span className={styles.railTooltip}>Equipo</span></button>}
      </nav>
      <div className={styles.identity} tabIndex={0} aria-label={`${currentActor.name}, ${currentActor.role === "auditor" ? "Auditor" : currentActor.role === "admin" ? "Administrador" : "Asesor"}`}><span className={styles.profileAvatar} aria-hidden="true">{initials(currentActor.name)}</span><div className={`${styles.identityCopy} ${styles.railTooltip}`}><strong>{currentActor.name}</strong><span>{currentActor.role === "auditor" ? "Auditor" : currentActor.role === "admin" ? "Administrador" : "Asesor"}</span></div></div>
    </header>
    <main className={styles.main}>
      {isChatView ? <h1 className={styles.srOnly}>{view === "closed" ? "Cerrados" : "CRM"}</h1> : <>
        {view !== "team" && <div className={styles.heading}><div><h1>{view === "board" ? "Tablero comercial" : "Grupos"}</h1><p>{currentActor.central ? "Supervisa las conversaciones y la gestión de tu equipo." : "Tus conversaciones y el seguimiento de tus clientes."}</p></div>{overviewActions}</div>}
        {overviewMetrics}
      </>}
      {error && <div className={styles.error} role="alert"><p>{error}</p><Button variant="secondary" onClick={() => { accessBlocked.current = false; void loadInbox(); }}>Reintentar</Button></div>}
      {notice && <div className={styles.notice} role="status"><p>{notice}</p><Button variant="ghost" aria-label="Ocultar confirmación" onClick={() => setNotice("")}><DashboardIcon name="close" /></Button></div>}
      {inbox?.integration && (!inbox.integration.configured || !inbox.integration.canSend) && <p className={styles.integration}><DashboardIcon name="shield" />{inbox.integration.message}</p>}
      {inbox && !inbox.schemaReady && <p className={styles.setup} role="status">El CRM necesita instalar sus tablas antes de recibir conversaciones. No hay datos de demostración.</p>}
      {!currentActor.central && inbox && !me?.enabled && <p className={styles.setup}>Tu perfil no forma parte del equipo del CRM. Administración o auditoría puede agregarlo en Equipo.</p>}
      {view === "groups" ? <GroupsWorkspace key={actor.key} actorKey={actor.key} enabled={Boolean(inbox?.schemaReady && (currentActor.central || me?.active && me.enabled)) && !accessBlocked.current} revision={groupsRevision} connected={live === "connected"} recovery={groupRecovery} photoSessions={photoSessions.current} /> : view === "board" ? <CommercialBoard actorKey={actor.key} central={currentActor.central} canMove={Boolean(currentActor.central || me?.enabled)} enabled={Boolean(inbox?.schemaReady) && !accessBlocked.current} team={inbox?.team || []} refreshToken={inbox} openChat={(id, status) => { navigate(status === "closed" ? "closed" : "inbox"); select(id); }} changed={refresh} denied={handleBoardDenied} /> : view === "team" && currentActor.central ? <TeamPanel
        team={inbox?.team || []} candidates={inbox?.advisorCandidates || []} canManage={currentActor.canManageAdvisors}
        assignmentPolicy={inbox?.assignmentPolicy} canManagePolicy={currentActor.role === "admin"} saveAssignmentPolicy={saveAssignmentPolicy}
        assignPendingCampaigns={assignPendingCampaigns} busy={busy} ready={Boolean(inbox?.schemaReady)} loading={loading && !inbox}
        tools={overviewActions} actionError={error} setMembership={updateTeamMembership}
        openInbox={profileId => { navigate("inbox"); setAdvisor(String(profileId)); setFilter("all"); setPage(1); }}>
        {currentActor.canManageQuickReplies && <QuickReplies items={inbox?.quickReplies || []} disabled={busy || !inbox?.schemaReady} saved={() => void loadInbox(true)} denied={message => clearAccess(message, true)} />}
      </TeamPanel> : <section className={`${styles.workspace} ${selected ? styles.hasSelection : ""} ${showContact ? styles.showContact : ""}`} aria-label={view === "closed" ? "Conversaciones cerradas" : "Bandeja de conversaciones"}>
        <aside className={styles.inbox} aria-label="Conversaciones">
          <div className={styles.inboxTitle}><h2>{view === "closed" ? "Conversaciones cerradas" : "Conversaciones"}</h2><span aria-label={`${results?.total ?? "—"} conversaciones`}>{results?.total ?? "—"}</span></div>
          <div className={styles.inboxUtilities}>{overviewActions}<details className={styles.summaryPanel}><summary><DashboardIcon name="reports" /><span>Resumen</span></summary><div className={styles.summaryBody}><h2>Resumen de conversaciones</h2><p>{currentActor.central ? "Supervisa las conversaciones y la gestión de tu equipo." : "Tus conversaciones y el seguimiento de tus clientes."}</p>{overviewMetrics}{currentActor.central && <Link className={styles.dailyReportLink} href="/dashboard/crm/informe-diario"><DashboardIcon name="reports" />Informe diario</Link>}</div></details></div>
          <label className={styles.search}><DashboardIcon name="search" /><span className={styles.srOnly}>Buscar por nombre o teléfono</span><input value={search} maxLength={120} placeholder="Buscar nombre o teléfono" onChange={event => { invalidateQuery(); setSearch(event.target.value); setPage(1); }} /></label>
          <div className={styles.inboxFiltering}>
            <div className={styles.quickFilters} role="group" aria-label="Filtros rápidos de conversaciones">
              <button type="button" aria-pressed={filter === (currentActor.central ? "all" : "mine")} onClick={() => changeFilter(currentActor.central ? "all" : "mine")}>Todos</button>
              <button type="button" data-unread="true" aria-pressed={filter === "unread"} onClick={() => changeFilter("unread")}>No leídos</button>
              {view !== "closed" && <button type="button" aria-pressed={filter === "unanswered"} onClick={() => changeFilter("unanswered")}>Sin responder</button>}
            </div>
            <div className={styles.secondaryFilters}>
              {currentActor.central && view !== "closed" && <div className={styles.quickFilters}><button type="button" aria-pressed={filter === "unassigned"} aria-label={unassignedCount === undefined ? undefined : `Sin asignar, ${unassignedCount} ${unassignedCount === 1 ? "chat" : "chats"}`} onClick={() => changeFilter("unassigned")}>
                Sin asignar{unassignedCount !== undefined && <> <span className={styles.quickFilterCount} aria-hidden="true">{unassignedCount}</span></>}
              </button></div>}
              <details className={styles.filterDisclosure}>
                <summary>
                  <span><DashboardIcon name="settings" />Más filtros</span>
                  {(stage || advisor || !["all", "mine", "unread", "unassigned", "unanswered"].includes(filter)) && <small>Activos</small>}
                  <DashboardIcon name="chevron" />
                </summary>
                <div className={styles.filters}>
            <label><span>Estado de atención</span><select value={filter} onChange={event => changeFilter(event.target.value as CrmFilters["filter"])}>{filters.filter(item => (currentActor.central || !["unassigned", "all"].includes(item.value)) && (view === "closed" ? !["pending", "open", "unanswered"].includes(item.value) : item.value !== "closed")).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label><label><span>Etapa comercial</span><select value={stage} onChange={event => { invalidateQuery(); setStage(event.target.value); setPage(1); }}><option value="">Todas las etapas</option>{Object.entries(CRM_STAGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            {currentActor.central && <label><span>Bandeja de asesor</span><select value={advisor} onChange={event => changeInboxAdvisor(event.target.value)}>
              <option value="">Todo el equipo</option>
              {inbox?.team.map(item => <option key={item.profileId} value={item.profileId}>
                {view === "inbox" ? `${item.name} · ${item.activeAssigned} ${item.activeAssigned === 1 ? "activo" : "activos"} · ${item.unansweredAssigned} sin responder` : item.name}
              </option>)}
            </select></label>}
                </div>
              </details>
            </div>
          </div>
          {canCrossSection && otherSection && <div className={styles.sectionMatches}><p>Hay coincidencias con estos filtros en {otherSection.section === "closed" ? "Cerrados" : "Bandeja"}.</p><Button variant="secondary" aria-label={`Ver ${otherSection.total} ${otherSection.total === 1 ? "conversación" : "conversaciones"} en ${otherSection.section === "closed" ? "Cerrados" : "Bandeja"}`} onClick={() => navigate(otherSection.section === "closed" ? "closed" : "inbox", true)}>Ver {otherSection.total} en {otherSection.section === "closed" ? "Cerrados" : "Bandeja"}</Button></div>}
          <div ref={inboxScroll} className={styles.conversations} aria-label="Lista de conversaciones" aria-busy={listPending}>{listPending ? <p className={styles.empty} role="status">Cargando conversaciones…</p> : error && !results ? <p className={styles.empty}>No se pudo actualizar la lista de conversaciones.</p> : !results?.conversations.length ? <div className={styles.empty}><DashboardIcon name="send" className="h-9 w-9" /><strong>{hasFilters ? `Sin coincidencias en ${view === "closed" ? "Cerrados" : "Bandeja"}` : view === "closed" ? "Sin conversaciones cerradas" : "Bandeja sin conversaciones"}</strong><p>{hasFilters ? "Prueba otra búsqueda, etapa o asesor." : view === "closed" ? "Aquí podrás consultar las conversaciones que se hayan cerrado." : currentActor.central ? "Los mensajes del canal conectado aparecerán aquí." : "Aquí aparecerán tus clientes asignados."}</p></div> : results.conversations.map(item => <button type="button" key={item.id} className={`${styles.conversation} ${selected === item.id ? styles.selected : ""} ${(item.unreadCount || 0) > 0 ? styles.conversationUnread : ""}`} aria-pressed={selected === item.id} onClick={event => selectFromInbox(item.id, event?.currentTarget)}>
            <span className={styles.avatar} aria-hidden="true">{initials(item.name)}</span>
            <span className={styles.conversationBody}>
              <span className={styles.conversationTitle}>
                <strong>{item.name || item.phone}</strong>
                <span className={styles.conversationMeta}>
                  <time dateTime={item.lastContactAt || undefined}>{date(item.lastContactAt, true)}</time>
                  {(item.unreadCount || 0) > 0 && <>
                    <span className={styles.unreadBadge} aria-hidden="true">{item.unreadCount}</span>
                    <span className={styles.srOnly}>{item.unreadCount} {item.unreadCount === 1 ? "mensaje sin leer" : "mensajes sin leer"}</span>
                  </>}
                </span>
              </span>
              <span className={styles.preview}>{item.preview || "Sin mensajes"}</span>
              <span className={styles.conversationStatus}>
                <span data-attention={item.status}>{statusNames[item.status]}</span>
                {item.waitingSince && <span className={styles.waiting}>Sin responder</span>}
              </span>
              <small>{CRM_STAGES[item.stage]} · {item.assigneeName ? `Asesor: ${item.assigneeName}` : "Sin asignar"}</small>
            </span>
          </button>)}</div>
          <div className={styles.pagination}><Button variant="ghost" aria-label="Página anterior" disabled={page <= 1 || listPending} onClick={() => { invalidateQuery(); setPage(value => value - 1); }}>‹</Button><span>{page} / {results ? Math.max(1, Math.ceil(results.total / results.pageSize)) : "—"}</span><Button variant="ghost" aria-label="Página siguiente" disabled={listPending || !results || page * results.pageSize >= results.total} onClick={() => { invalidateQuery(); setPage(value => value + 1); }}>›</Button></div>
        </aside>
        <section className={styles.chat} aria-label="Historial de conversación" onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); const error = receiveFiles(Array.from(event.dataTransfer.files)); if (error && selected) patchDraft(selected, { error }); } }}>
          {!selected ? <div className={styles.prompt}><span><DashboardIcon name="send" className="h-9 w-9" /></span><h2>Conecta con tus clientes</h2><p>Selecciona una conversación para responder y continuar su seguimiento comercial.</p><small>Información protegida según tu perfil</small>{detailError && <p role="alert" className={styles.errorText}>{detailError}</p>}</div> : <>
            <header className={`${styles.chatHeader} ${invitationStyles.chatHeader}`}>
              <Button variant="ghost" className={styles.back} aria-label={view === "closed" ? "Volver a cerrados" : "Volver a la bandeja"} onClick={returnToInbox}>‹</Button>
              <span className={styles.avatar} aria-hidden="true">{detail ? initials(detail.conversation.name) : "—"}</span>
              <div className={styles.chatIdentity}>
                <h2 ref={chatHeading} tabIndex={-1}>{detail?.conversation.name || "Conversación"}</h2>
                {detail ? <div className={styles.chatMetadata}>
                  <span>{detail.conversation.phone || "Teléfono no disponible"}</span>
                  <span className={styles.chatChannel}><DashboardIcon name="message" />WhatsApp</span>
                  <span>{statusNames[detail.conversation.status]}</span>
                  <span>{detail.conversation.assigneeName ? `Asesor: ${detail.conversation.assigneeName}` : "Sin asignar"}</span>
                </div> : <span>{detailLoading ? "Cargando contacto…" : "Contacto no disponible"}</span>}
              </div>
              <div className={`${styles.chatHeaderActions} ${invitationStyles.actions}`} role="group" aria-label="Acciones del chat">
                <Button variant="secondary" className={styles.contactToggle} aria-controls="crm-contact-panel" aria-expanded={showContact} title="Abrir ficha del cliente" disabled={!detail} onClick={() => {
                  if (!detail || selectedRef.current !== selected) return;
                  setShowContact(true);
                  setTimeout(() => { if (selectedRef.current === selected) document.getElementById("crm-contact-panel")?.querySelector<HTMLButtonElement>("button")?.focus(); }, 0);
                }}><DashboardIcon name="user" />Ficha</Button>
                <StoreInvitation key={`store-invitation:${selected}`} unavailableReason={invitationUnavailable} loadChoices={loadStoreInvitations} onInvite={sedeId => void send(false, false, { conversationId: selected, sedeId })} />
                <details key={`chat-menu:${selected}`} ref={chatMenu} className={styles.chatMenu} onKeyDown={event => {
                  if (event.key !== "Escape" || !event.currentTarget.open || event.currentTarget.querySelector("dialog[open]")) return;
                  event.preventDefault();
                  closeChatMenu();
                }}>
                  <summary aria-label="Más acciones de la conversación" title="Más acciones de la conversación"><DashboardIcon name="ellipsis" /></summary>
                  <div className={styles.chatMenuPanel} role="group" aria-label="Más acciones de la conversación">
                    <Button variant="ghost" disabled={busy || detailLoading} onClick={() => {
                      if (selectedRef.current !== selected) return;
                      closeChatMenu();
                      void loadDetail(selected, Boolean(detail));
                    }}><DashboardIcon name="refresh" />Actualizar conversación</Button>
                    {detail && currentActor.central && detail.permissions.canDelete && <DeleteConversation
                      key={`${actor.key}:${selected}`} actorKey={actor.key} detail={detail} canDelete={currentActor.central && detail.permissions.canDelete}
                      disabled={busy || draft.locked} deleted={conversationDeleted} denied={(message, status) => {
                        if (status !== 404 || selectedRef.current === selected) handleBoardDenied(message, status);
                      }} checked={refresh} lockChanged={setDeletionLock}
                    />}
                  </div>
                </details>
              </div>
            </header>
            {detailError && <p className={styles.errorText} role="alert">{detailError}</p>}
            {detailLoading && !detail ? <p className={styles.empty} role="status">Cargando historial…</p>
              : !detail ? <div className={styles.empty}>
                <p>No se pudo abrir esta conversación.</p>
                <Button variant="secondary" onClick={() => void loadDetail(selected)}>Reintentar</Button>
              </div> : <>
              {detail.conversation.waitingSince && <div className={styles.chatInfo}>
                <DashboardIcon name="clock" /><span>Espera desde {date(detail.conversation.waitingSince)}</span>
              </div>}
              <div ref={messages} className={styles.messages} role="log" aria-label="Mensajes" onScroll={event => {
                const el = event.currentTarget;
                followLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
                if (followLatest.current) markVisibleRead();
              }}>
                {detail.historyTruncated && <p className={styles.historyNotice}>Se muestra la parte más reciente del historial.</p>}
                {!detail.messages.length && <p className={styles.empty}>Todavía no hay mensajes en esta conversación.</p>}
                {detail.messages.map((message, index) => <Fragment key={message.id}>
                  {(index === 0 || messageDay(message.sentAt) !== messageDay(detail.messages[index - 1].sentAt))
                    && <p className={styles.day}>{messageDay(message.sentAt)}</p>}
                  <article className={`${styles.message} ${message.direction === "outbound" ? styles.outbound : ""}`}>
                    <MessageBody message={message}
                      openImage={image => { if (selectedRef.current === selected) setViewer(image); }}
                      onMediaLoad={() => {
                        const log = messages.current;
                        if (log && selectedRef.current === selected && followLatest.current && !showContact) log.scrollTo({ top: log.scrollHeight });
                      }}
                    />
                    <footer>
                      <time dateTime={message.sentAt}>{date(message.sentAt, true)}</time>
                      {message.direction === "outbound" && <span title={message.deliveryError || deliveryNames[message.deliveryStatus]}>
                        {deliveryNames[message.deliveryStatus] || message.deliveryStatus}
                      </span>}
                      {message.canReplyTo && canReply && <button type="button" disabled={busy || draft.locked}
                        onClick={() => { if (selectedRef.current === selected) patchDraft(selected, { quote: message }); }}
                        aria-label="Responder a este mensaje">Responder</button>}
                    </footer>
                  </article>
                </Fragment>)}
              </div>
              <form className={styles.composer} onSubmit={event => { event.preventDefault(); void send(false, Boolean(detail.welcome)); }}>
                {!canReply && <p className={styles.blocked} role="status">{detail.messaging.reason || "La ventana de 24 horas terminó. Se requiere una plantilla aprobada para volver a contactar."}</p>}
                {detail.welcome && canReply && <details className={styles.welcomePreview}><summary>Vista previa de la bienvenida</summary><p>{detail.welcome.text}</p></details>}
                {draft.quote && <div className={styles.quote}><div><strong>Respondiendo a {draft.quote.author || detail.conversation.name}</strong><span>{draft.quote.text || draft.quote.attachment?.fileName || "Archivo"}</span></div><Button variant="ghost" aria-label="Cancelar respuesta" disabled={busy || draft.locked} onClick={() => patchDraft(selected, { quote: null })}><DashboardIcon name="close" /></Button></div>}
                {separateText(draft.file) && draft.text.trim() && <p className={styles.muted}>El texto se conservará como borrador para enviarlo después del audio o sticker.</p>}
                {draft.file && <FilePreview file={draft.file} remove={() => patchDraft(selected, { file: null, photoFromQr: false })} disabled={busy || draft.locked} />}
                {draft.error && <p className={styles.errorText} role="alert">{draft.error}</p>}
                {!draft.locked && validation(draft) && (draft.text || draft.file) && <p className={styles.errorText}>{validation(draft)}</p>}
                {draft.photoFromQr && draft.file && canReply && !draft.locked && (detail.welcome || !validation(draft)) && <p className={styles.muted} role="status">{detail.welcome ? "Foto lista. Envía la bienvenida para continuar." : "Foto lista. Pulsa Enter para enviar."}</p>}
                <label htmlFor="crm-reply" className={styles.srOnly}>Mensaje para el cliente</label>
                <div className={`${styles.composerRow} ${styles.individualComposerRow}`} data-audio={Boolean(inbox?.integration?.canAudio)}>
                  <ComposerActions disabled={busy || draft.locked} emojiDisabled={!canReply} onEmoji={emoji => patchDraft(selected, { text: `${draft.text}${emoji}` })} attachments={reveal => <><label className={`${styles.attach} ${!canReply || busy || draft.locked ? styles.disabled : ""}`}><DashboardIcon name="document-add" />Adjuntar archivo<input type="file" accept={supportedTypes.join(",")} disabled={!canReply || busy || draft.locked} onChange={event => { const file = event.target.files?.[0]; if (file) { const error = receiveFiles([file]); if (error) patchDraft(selected, { error }); } event.target.value = ""; }} /></label><DesktopCamera key={`desktop-camera:${selected}`} conversationId={selected} disabled={!canReply || busy || draft.locked || Boolean(draft.file)} onUse={file => selectedRef.current === selected ? receiveFiles([file], true) : "Vuelve a abrir el chat donde tomaste la foto."} /><PhotoCapture key={`camera:${selected}`} kind="conversation" targetId={selected} sessions={photoSessions.current} disabled={!canReply || busy || draft.locked || Boolean(draft.file)} onRecovery={reveal} onUse={file => selectedRef.current === selected ? receiveFiles([file], true) : "Vuelve a abrir el chat donde tomaste la foto."} /></>} replies={<><label className={styles.quickReply}><span className={styles.srOnly}>Insertar respuesta rápida</span><select disabled={!canReply || busy || draft.locked || !inbox?.quickReplies.length} value="" onChange={event => { const reply = inbox?.quickReplies.find(item => item.id === event.target.value); if (reply) patchDraft(selected, { text: `${draft.text}${draft.text ? "\n" : ""}${renderCrmQuickReply(reply.text, currentActor.name)}` }); }}><option value="">Respuestas rápidas</option>{inbox?.quickReplies.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}</select></label>{inbox?.integration?.canTemplates && <TemplateComposer key={`${actor.key}:${selected}`} actorKey={actor.key} detail={detail} disabled={busy || draft.locked || Boolean(detail.welcome)} sent={() => { void loadInbox(true); if (selectedRef.current === selected) void loadDetail(selected, true); }} denied={message => { if (selectedRef.current === selected) clearAccess(message, true); }} busyChanged={value => { locked.current = value; setBusy(value); }} />}</>} />
                  <textarea id="crm-reply" rows={1} value={draft.text} maxLength={draft.file && !separateText(draft.file) ? 1024 : 4096} placeholder={canReply ? "Escribe un mensaje…" : "El envío no está disponible"} disabled={!canReply || busy || draft.locked} onChange={event => patchDraft(selected, { text: event.target.value, error: "" })} onKeyDown={canReply && !busy && !draft.locked && !detail.welcome && draft.photoFromQr && draft.file && !validation(draft) ? submitCrmPhotoOnEnter : undefined} onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); const error = receiveFiles(Array.from(event.clipboardData.files)); if (error) patchDraft(selected, { error }); } }} />
                  <ComposerTools key={selected} inline emojiAvailable={false} audioAvailable={Boolean(inbox?.integration?.canAudio)} conversationId={selected} disabled={!canReply || busy || draft.locked} audioDisabled={Boolean(draft.file)} onAudio={file => {
                        if (selectedRef.current !== selected) return;
                        const error = receiveFiles([file]);
                        if (error) patchDraft(selected, { error });
                      }} onEmoji={emoji => patchDraft(selected, { text: `${draft.text}${emoji}` })} />
                  <Button type="submit" disabled={!canReply || busy || draft.locked || !detail.welcome && Boolean(validation(draft))}><DashboardIcon name="send" /><span>{busy ? "Enviando…" : detail.welcome ? "Enviar bienvenida" : "Enviar"}</span></Button>
                </div>
                {draft.locked && <div className={styles.recovery}><Button variant="secondary" disabled={busy} onClick={() => void resolveSend()}>Consultar envío</Button>{draft.canResume && <Button variant="secondary" disabled={busy} onClick={() => void resolveSend("resume")}>Continuar envío</Button>}{draft.canCancel && <Button variant="ghost" disabled={busy} onClick={() => void resolveSend("cancel")}>Cancelar intento</Button>}{draft.canStartNew && canReply && !detail.welcome && <Button variant="secondary" disabled={busy} onClick={startDifferentMessage}>Redactar otro mensaje</Button>}{draft.outcome === "missing" && (draft.file || draft.text.trim() || draft.welcomeText || draft.storeInvitationSedeId !== undefined) && <Button variant="secondary" disabled={busy || !canReply} onClick={() => void send(true)}>Reintentar mismo envío</Button>}</div>}
              </form>
            </>}
          </>}
        </section>
        <aside id="crm-contact-panel" className={styles.contact} aria-label="Ficha del cliente" hidden={!showContact} data-open={showContact}><header><Button variant="ghost" className={styles.contactClose} aria-label="Volver al chat" title="Cerrar ficha" onClick={() => { setShowContact(false); document.querySelector<HTMLButtonElement>('[aria-controls="crm-contact-panel"]')?.focus(); }}><DashboardIcon name="close" /></Button><span className={styles.contactHeadingIcon}><DashboardIcon name="user" /></span><div><h2>Ficha del cliente</h2><p>Información y seguimiento</p></div></header>{detail ? <ContactPanel key={detail.conversation.id} detail={detail} team={inbox?.team || []} tagOptions={inbox?.tagOptions || []} tagOptionsError={inbox?.tagOptionsError || null} tagOptionsLoading={loading || !inbox?.schemaReady} retryTagOptions={() => void loadInbox()} busy={busy} mutate={mutate} /> : <p className={styles.empty}>Selecciona una conversación para consultar su ficha.</p>}</aside>
      </section>}
    </main>{viewer && <ImageViewer key={viewer.url} url={viewer.url} name={viewer.name} onClose={() => setViewer(null)} />}
  </div>;
}

function MessageBody({ message, openImage, onMediaLoad }: { message: CrmMessage; openImage: (image: { url: string; name: string }) => void; onMediaLoad: () => void }) {
  const file = message.attachment, url = mediaUrl(file?.url), name = file?.fileName || (file?.kind === "image" ? "Imagen" : file?.kind === "audio" ? "Audio" : file?.kind === "video" ? "Video" : file?.kind === "sticker" ? "Sticker" : "Documento");
  return <>{message.direction === "outbound" && <div className={styles.messageAuthor}><span>Enviado por</span><strong>{message.author?.trim() || "Autor no disponible"}</strong></div>}{message.replyTo && <div className={styles.quotedMessage}><strong>{message.replyTo.author || "Mensaje anterior"}</strong><span>{message.replyTo.text || message.replyTo.attachment?.fileName || "Archivo"}</span></div>}{file && (url ? <div className={styles.media}>{file.kind === "image" || file.kind === "sticker" ? <button type="button" className={styles.mediaImage} aria-label={`Abrir ${name}`} onClick={() => openImage({ url, name })}><Image src={url} alt={name} width={320} height={240} unoptimized onLoad={onMediaLoad} /></button> : file.kind === "audio" ? <audio src={url} controls preload="none" aria-label={name} /> : file.kind === "video" ? <video src={url} controls preload="none" playsInline aria-label={name} /> : null}<a href={url} target="_blank" rel="noopener noreferrer"><DashboardIcon name="download" />{name}</a></div> : <p className={styles.blocked}>El archivo aún no está disponible.</p>)}{message.text && <p>{message.text}</p>}</>;
}
function FilePreview({ file, remove, disabled }: { file: File; remove: () => void; disabled: boolean }) {
  const image = useRef<HTMLImageElement>(null), audio = useRef<HTMLAudioElement>(null), video = useRef<HTMLVideoElement>(null);
  useEffect(() => { const target = image.current || audio.current || video.current; if (!target) return; const url = URL.createObjectURL(file); target.src = url; return () => { if (target instanceof HTMLMediaElement) target.pause(); target.removeAttribute("src"); URL.revokeObjectURL(url); }; }, [file]);
  // eslint-disable-next-line @next/next/no-img-element -- Local object URL is revoked and cannot use the optimizer.
  return <div className={styles.filePreview}><div><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toLocaleString("es-CO", { maximumFractionDigits: 2 })} MB · Vista previa</small></div><Button variant="ghost" aria-label="Quitar archivo" disabled={disabled} onClick={remove}><DashboardIcon name="close" /></Button>{file.type.startsWith("image/") ? <img ref={image} alt={`Vista previa de ${file.name}`} /> : file.type.startsWith("audio/") || file.type === "application/ogg" ? <audio ref={audio} controls preload="metadata" aria-label="Escuchar archivo antes de enviar" /> : file.type.startsWith("video/") ? <video ref={video} controls playsInline preload="metadata" aria-label="Vista previa del video" /> : <span className={styles.documentPreview}><DashboardIcon name="document" />El documento se adjuntará al enviar.</span>}</div>;
}
type Mutate = (input: Omit<CrmMutation, "requestId" | "version">) => Promise<boolean>;
export function AdReferralEvidence({ evidence }: { evidence: CrmDetail['adReferral'] }) {
  if (!evidence) return null;
  return <section aria-label="Referencia publicitaria de origen"><h4>Origen: Meta Ads</h4><p>Primera referencia observada · Anuncio {evidence.adId}</p>{evidence.headline && <p>{evidence.headline}</p>}<p className={styles.muted}>Referencia recibida de WhatsApp. La campaña y las ventas atribuidas aún no están verificadas.</p></section>;
}
function ContactPanel({ detail, team, tagOptions, tagOptionsError, tagOptionsLoading, retryTagOptions, busy, mutate }: { detail: CrmDetail; team: CrmAdvisor[]; tagOptions: Inbox["tagOptions"]; tagOptionsError: string | null; tagOptionsLoading: boolean; retryTagOptions: () => void; busy: boolean; mutate: Mutate }) {
  const [note, setNote] = useState(""), [task, setTask] = useState(""), [due, setDue] = useState("");
  const c = detail.conversation, disabled = busy || !detail.permissions.manage;
  async function addNote(event: FormEvent) { event.preventDefault(); if (await mutate({ action: "note", text: note })) setNote(""); }
  return <div className={styles.contactContent}><section><div className={styles.contactIdentity}><span className={styles.avatar}>{initials(c.name)}</span><div><h3>{c.name}</h3><p>{c.phone}</p></div></div><ClientNameEditor key={c.id} conversation={c} canManage={detail.permissions.manage} busy={busy} mutate={mutate} /><dl><div><dt>Primer contacto</dt><dd>{date(c.createdAt)}</dd></div><div><dt>Último contacto</dt><dd>{date(c.lastContactAt)}</dd></div></dl><AdReferralEvidence evidence={detail.adReferral} /><label>Estado de atención<select value={c.status} disabled={disabled} onChange={event => void mutate({ action: "status", status: event.target.value as CrmMutation["status"] })}>{Object.entries(statusNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Etapa comercial<select value={c.stage} disabled={disabled} onChange={event => void mutate({ action: "stage", stage: event.target.value as CrmStage })}>{Object.entries(CRM_STAGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{detail.permissions.assign ? <label>Asesor asignado<select value={c.assigneeProfileId || ""} disabled={busy} onChange={event => void mutate({ action: "assign", profileId: event.target.value ? Number(event.target.value) : null })}><option value="">Pendiente de asignación</option>{c.assigneeProfileId && !team.some(item => item.profileId === c.assigneeProfileId && item.active && item.enabled) && <option value={c.assigneeProfileId} disabled>{c.assigneeName || "Responsable anterior"} · fuera del equipo activo</option>}{team.filter(item => item.active && item.enabled).map(item => <option key={item.profileId} value={item.profileId}>{item.name}{item.online ? " · conectado" : " · desconectado"}</option>)}</select></label> : <p className={styles.muted}>Asesor: {c.assigneeName || "Sin asignar"}</p>}</section><FinancialTags key={c.id} conversation={c} options={tagOptions} optionsError={tagOptionsError} loading={tagOptionsLoading} canManage={detail.permissions.manage} busy={busy} retry={retryTagOptions} mutate={mutate} /><section><h3><DashboardIcon name="document" />Notas internas</h3>{detail.notesTruncated && <p className={styles.muted}>Se muestran las notas más recientes.</p>}{detail.notes.map(item => <article key={item.id} className={styles.note}><p>{item.text}</p><small>{item.author} · {date(item.createdAt)}</small></article>)}{!detail.notes.length && <p className={styles.muted}>Sin notas internas.</p>}<form onSubmit={addNote}><label>Nota de seguimiento<textarea rows={3} value={note} maxLength={4000} disabled={disabled} onChange={event => setNote(event.target.value)} /></label><Button variant="secondary" type="submit" disabled={disabled || !note.trim()}>Guardar nota</Button></form></section><section><h3><DashboardIcon name="clock" />Tareas de seguimiento</h3>{detail.tasksTruncated && <p className={styles.muted}>Se muestran las tareas más recientes.</p>}{detail.tasks.map(item => <article className={styles.task} key={item.id}><div><strong className={item.completedAt ? styles.completed : ""}>{item.title}</strong><small>{item.completedAt ? "Completada" : item.dueAt ? date(item.dueAt) : "Sin fecha"}</small></div>{!item.completedAt && <Button variant="ghost" disabled={disabled} aria-label={`Completar tarea ${item.title}`} onClick={() => void mutate({ action: "complete_task", taskId: item.id })}>Completar</Button>}</article>)}{!detail.tasks.length && <p className={styles.muted}>Sin tareas registradas.</p>}<form onSubmit={async event => { event.preventDefault(); if (await mutate({ action: "task", text: task, dueAt: due ? new Date(`${due}:00-05:00`).toISOString() : null })) { setTask(""); setDue(""); } }}><label>Nueva tarea<input value={task} maxLength={240} required disabled={disabled} onChange={event => setTask(event.target.value)} /></label><label>Fecha (hora de Colombia)<input type="datetime-local" value={due} disabled={disabled} onChange={event => setDue(event.target.value)} /></label><Button variant="secondary" type="submit" disabled={disabled || !task.trim()}>Crear tarea</Button><p className={styles.muted}>El seguimiento queda guardado en esta ficha.</p></form></section></div>;
}
