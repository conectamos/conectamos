"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { CRM_INTERNAL_MOBILE_PATH } from "@/lib/crm-internal-links";
import { CRM_INTERNAL_ROLE_LABELS, type CrmInternalActor, type CrmInternalDetail, type CrmInternalMessage, type CrmInternalPeer } from "@/lib/crm-internal-types";
import { Button } from "../crm-ui";
import InternalComposer, { EMPTY_INTERNAL_DRAFT, InternalMessageBody, type InternalDraft } from "./internal-composer";
import styles from "./private-workspace.module.css";

const ENDPOINT = "/api/crm/internos";
const REFRESH_MS = 8_000;
const dayFormat = new Intl.DateTimeFormat("es-CO", { dateStyle: "long", timeZone: "America/Bogota" });
const timeFormat = new Intl.DateTimeFormat("es-CO", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota" });
const shortDateFormat = new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", timeZone: "America/Bogota" });

class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

async function requestInternal<T>(profileId: number, query: string, options: RequestInit = {}): Promise<T> {
  const { signal, ...init } = options;
  const operation = new AbortController();
  const abort = () => operation.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = window.setTimeout(abort, init.body instanceof FormData ? 90_000 : 15_000);
  try {
    const response = await fetch(`${ENDPOINT}${query}`, {
      ...init,
      cache: "no-store",
      credentials: "same-origin",
      signal: operation.signal,
      headers: {
        "X-CRM-Internal-Profile": String(profileId),
        ...(window.location?.pathname === CRM_INTERNAL_MOBILE_PATH ? { "X-CRM-Internal-Scope": "mobile" } : {}),
        ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
      },
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new RequestError(typeof body?.error === "string" ? body.error : "No se pudo completar la solicitud.", response.status,
      typeof body?.code === "string" ? body.code : undefined);
    if (!body) throw new Error("El servidor no confirmó la solicitud. Intenta de nuevo.");
    return body as T;
  } catch (error) {
    if (operation.signal.aborted && !signal?.aborted) throw new Error("La solicitud tardó demasiado. Intenta de nuevo.");
    if (error instanceof TypeError) throw new Error("No fue posible conectarse con el CRM. Intenta de nuevo.");
    throw error;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function subscribeToVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}
function isVisible() { return document.visibilityState === "visible"; }
function serverVisibility() { return false; }

function useRefreshWhileVisible(visible: boolean, revision: number, refresh: (signal: AbortSignal) => Promise<void>) {
  useEffect(() => {
    if (!visible) return;
    const operation = new AbortController();
    let timer: number | undefined;
    async function tick() {
      if (operation.signal.aborted || !isVisible()) return;
      await refresh(operation.signal);
      if (!operation.signal.aborted) timer = window.setTimeout(() => void tick(), REFRESH_MS);
    }
    void tick();
    return () => { operation.abort(); window.clearTimeout(timer); };
  }, [refresh, revision, visible]);
}

function describeError(error: unknown) { return error instanceof Error ? error.message : "No se pudo completar la solicitud."; }
function denied(error: unknown) { return error instanceof RequestError && (error.status === 401 || error.status === 403); }
function initials(name: string) { return name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase(); }
function searchKey(value: string) { return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es-CO"); }
function peerContext(peer: CrmInternalPeer) { return [CRM_INTERNAL_ROLE_LABELS[peer.role], ...peer.sites].join(" · "); }
const attachmentPreviews = { image: "Imagen", audio: "Audio", video: "Video", document: "Archivo", sticker: "Sticker" };

function mergeLatest(current: CrmInternalDetail | null, latest: CrmInternalDetail): CrmInternalDetail {
  if (!current?.messages.length) return latest;
  if (!latest.messages.length) return current;
  const incomingIds = new Set(latest.messages.map(message => message.id));
  const first = current.messages.findIndex(message => incomingIds.has(message.id));
  const last = current.messages.findLastIndex(message => incomingIds.has(message.id));
  // Resuming after more than one page of arrivals starts a fresh window instead of leaving a gap.
  if (first === -1) return latest;
  const previous = new Map(current.messages.map(message => [message.id, message]));
  const recent = latest.messages.map(message => {
    const readAt = previous.get(message.id)?.readAt;
    return readAt && !message.readAt ? { ...message, readAt } : message;
  });
  return { messages: [...current.messages.slice(0, first), ...recent, ...current.messages.slice(last + 1)], nextCursor: current.nextCursor };
}

export default function CrmPrivateWorkspace({ actor, compact = false, active = true, standalone = false }: {
  actor: CrmInternalActor;
  compact?: boolean;
  active?: boolean;
  standalone?: boolean;
}) {
  const [peers, setPeers] = useState<CrmInternalPeer[] | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [view, setView] = useState<"chats" | "people">("chats");
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<number, InternalDraft>>({});
  const [error, setError] = useState("");
  const [accessError, setAccessError] = useState("");
  const [removedNotice, setRemovedNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [manualRevision, setManualRevision] = useState(0);
  const blocked = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const directoryTitle = useRef<HTMLHeadingElement>(null);
  const searchId = useId();
  const visible = useSyncExternalStore(subscribeToVisibility, isVisible, serverVisibility) && active;
  const selected = peers?.find(peer => peer.id === selectedId);
  const backHref = actor.role === "seller" ? "/dashboard/crm" : "/dashboard";
  const Content = compact ? "div" : "main";

  const refreshDirectory = useCallback(() => setRevision(value => value + 1), []);
  const loseAccess = useCallback((message: string) => {
    blocked.current = true;
    setPeers(null);
    setDrafts({});
    setSelectedId(null);
    setAccessError(message);
  }, []);
  const losePeer = useCallback((peerId: number, message: string) => {
    setSelectedId(value => value === peerId ? null : value);
    setDrafts(value => { const next = { ...value }; delete next[peerId]; return next; });
    setPeers(value => value?.filter(peer => peer.id !== peerId) ?? null);
    setRemovedNotice(message);
    refreshDirectory();
  }, [refreshDirectory]);
  const changeDraft = useCallback((peerId: number, value: InternalDraft) => {
    if (!blocked.current) setDrafts(previous => ({ ...previous, [peerId]: value }));
  }, []);
  const loadPeers = useCallback(async (signal: AbortSignal) => {
    if (blocked.current) return;
    try {
      const result = await requestInternal<{ peers: CrmInternalPeer[] }>(actor.profileId, "", { signal });
      if (signal.aborted || blocked.current) return;
      setPeers(result.peers);
      setSelectedId(id => result.peers.some(peer => peer.id === id) ? id : null);
      setDrafts(previous => Object.fromEntries(result.peers.filter(peer => previous[peer.id]).map(peer => [peer.id, previous[peer.id]])));
      setError("");
    } catch (failure) {
      if (signal.aborted || blocked.current) return;
      if (denied(failure)) loseAccess(describeError(failure));
      else setError(describeError(failure));
    }
  }, [actor.profileId, loseAccess]);
  useRefreshWhileVisible(visible && !accessError, revision, loadPeers);

  const filtered = useMemo(() => {
    const key = searchKey(query.trim());
    return (peers ?? []).filter(peer => Boolean(peer.lastMessage) === (view === "chats")
      && searchKey(`${peer.name} ${peerContext(peer)}`).includes(key));
  }, [peers, query, view]);

  function showList(next: typeof view) {
    setView(next);
    setQuery("");
  }

  function onSent(message: CrmInternalMessage) {
    if (view === "people") showList("chats");
    if (selected) {
      const text = message.text || (message.attachment ? attachmentPreviews[message.attachment.kind] : "");
      setPeers(current => {
        const updated = current?.find(peer => peer.id === selected.id);
        if (!updated || !current || updated.lastMessage && updated.lastMessage.createdAt > message.createdAt) return current;
        return [{ ...updated, lastMessage: { text, createdAt: message.createdAt } }, ...current.filter(peer => peer.id !== selected.id)];
      });
    }
    refreshDirectory();
  }

  return <div className={styles.shell} data-compact={compact || undefined} data-standalone={standalone || undefined}>
    {!compact && !standalone && <header className={styles.topbar}>
      <Link className={styles.returnLink} href={backHref}><DashboardIcon name="arrow" />{actor.role === "seller" ? "Volver al CRM" : "Volver al inicio"}</Link>
      <p><DashboardIcon name="message" /><strong>CONECTAMOS</strong><span>CRM</span></p>
    </header>}

    <Content className={styles.main}>
      {!compact && !standalone && <div className={styles.heading}>
        <div><h1>Mensajes internos</h1><p>Conversaciones privadas de CONECTAMOS.</p></div>
        {!accessError && <Button variant="secondary" onClick={() => { refreshDirectory(); setManualRevision(value => value + 1); }}><DashboardIcon name="refresh" />Actualizar</Button>}
      </div>}

      {accessError ? <div className={styles.notice} role="alert"><DashboardIcon name="lock" />{accessError}</div> : <>
        {removedNotice && <p className={styles.notice} role="status">{removedNotice}</p>}
        <div className={styles.workspace} data-selected={Boolean(selected)}>
          <aside className={styles.directory} aria-label="Bandeja de mensajes internos">
            <div className={styles.directoryHeading}>
              <h2 ref={directoryTitle} tabIndex={-1}>{view === "chats" ? "Chats" : "Nuevo chat"}</h2>
              <div className={styles.directorySwitch} role="group" aria-label="Vista de mensajes internos">
                <button type="button" aria-pressed={view === "chats"} onClick={() => showList("chats")}><DashboardIcon name="message" /> Chats</button>
                <button type="button" aria-pressed={view === "people"} onClick={() => showList("people")}><DashboardIcon name="plus" /> Nuevo chat</button>
              </div>
              <label className={styles.screenReaderOnly} htmlFor={searchId}>{view === "chats" ? "Buscar chat" : "Buscar persona"}</label>
              <div className={styles.searchField}>
                <DashboardIcon name="search" />
                <input ref={searchInput} id={searchId} type="search" placeholder={view === "chats" ? "Buscar chat" : "Nombre, cargo o sede"} maxLength={120} value={query} onChange={event => setQuery(event.target.value)} />
              </div>
            </div>
            {error && <p className={styles.directoryNotice} role="alert">{error}</p>}
            {!peers && !error && <p className={styles.directoryNotice} role="status">Cargando…</p>}
            {peers && !filtered.length && (query.trim() || view === "people"
              ? <p className={styles.directoryNotice}>{query.trim() ? "No encontramos coincidencias." : peers.length ? "Ya tienes chats con todas las personas disponibles." : "No hay personas disponibles."}</p>
              : <div className={styles.directoryEmpty}>
                <p>Aún no tienes chats.</p>
                <Button variant="secondary" onClick={() => { showList("people"); searchInput.current?.focus({ preventScroll: true }); }}>Buscar a un compañero</Button>
              </div>)}
            {!!filtered.length && <ul className={styles.peerList}>
              {filtered.map(peer => <li key={peer.id}>
                <button type="button" className={styles.peer} aria-current={selectedId === peer.id ? "true" : undefined} onClick={() => { setSelectedId(peer.id); setRemovedNotice(""); }}>
                  <span className={styles.avatar} aria-hidden="true">{initials(peer.name)}</span>
                  <span className={styles.peerInfo}>
                    <span className={styles.peerFirstLine}><strong>{peer.name}</strong>{peer.lastMessage && <time dateTime={peer.lastMessage.createdAt}>{shortDateFormat.format(new Date(peer.lastMessage.createdAt))}</time>}</span>
                    <small>{peerContext(peer)}</small>
                    {peer.lastMessage && <span className={styles.snippet}>{peer.lastMessage.text}</span>}
                  </span>
                  {!!peer.unreadCount && <>
                    <span className={styles.badge} aria-hidden="true">{peer.unreadCount > 99 ? "99+" : peer.unreadCount}</span>
                    <span className={styles.screenReaderOnly}>{peer.unreadCount} {peer.unreadCount === 1 ? "mensaje sin leer" : "mensajes sin leer"}</span>
                  </>}
                </button>
              </li>)}
            </ul>}
          </aside>

          {selected ? <PrivateThread key={selected.id} actor={actor} peer={selected} draft={drafts[selected.id] ?? EMPTY_INTERNAL_DRAFT} visible={visible} revision={manualRevision}
            changeDraft={changeDraft} loseAccess={loseAccess} losePeer={losePeer} refreshDirectory={refreshDirectory} onSent={onSent}
            onBack={() => { setSelectedId(null); window.requestAnimationFrame(() => directoryTitle.current?.focus({ preventScroll: true })); }} /> : !compact && <div className={styles.placeholder}>
            <span><DashboardIcon name="message" /></span><h2>Abre un chat privado</h2><p>Elige un chat o busca a un compañero en Nuevo chat.</p>
          </div>}
        </div>
      </>}
    </Content>
  </div>;
}

function PrivateThread({ actor, peer, draft, visible, revision, changeDraft, loseAccess, losePeer, refreshDirectory, onSent, onBack }: {
  actor: CrmInternalActor;
  peer: CrmInternalPeer;
  draft: InternalDraft;
  visible: boolean;
  revision: number;
  changeDraft: (peerId: number, draft: InternalDraft) => void;
  loseAccess: (message: string) => void;
  losePeer: (peerId: number, message: string) => void;
  refreshDirectory: () => void;
  onSent: (message: CrmInternalMessage) => void;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<CrmInternalDetail | null>(null);
  const [error, setError] = useState("");
  const [sendError, setSendError] = useState("");
  const [olderError, setOlderError] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [atLatest, setAtLatest] = useState(true);
  const scrollArea = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const sendRequest = useRef<AbortController>(null);
  const historyRequest = useRef<AbortController>(null);
  const acknowledgedRead = useRef<string | null>(null);
  const scrollAnchor = useRef<{ height: number; top: number; oldestId: string } | null>(null);
  const threadId = useId();
  const threadTitleId = `${threadId}-title`;
  const query = `?peerId=${peer.id}`;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    return () => { sendRequest.current?.abort(); historyRequest.current?.abort(); };
  }, []);

  const handleFailure = useCallback((failure: unknown, missingPeer: boolean) => {
    if (denied(failure)) { loseAccess(describeError(failure)); return true; }
    if (failure instanceof RequestError && (failure.code === "INTERNAL_PEER_NOT_FOUND" || (missingPeer && failure.status === 404))) {
      losePeer(peer.id, describeError(failure));
      return true;
    }
    return false;
  }, [loseAccess, losePeer, peer.id]);

  const loadThread = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await requestInternal<CrmInternalDetail>(actor.profileId, query, { signal });
      if (signal.aborted) return;
      setDetail(current => mergeLatest(current, result));
      setError("");
    } catch (failure) {
      if (!signal.aborted && !handleFailure(failure, true)) setError(describeError(failure));
    }
  }, [actor.profileId, handleFailure, query]);
  useRefreshWhileVisible(visible, revision, loadThread);

  const oldestId = detail?.messages[0]?.id;
  const latestId = detail?.messages.at(-1)?.id;
  useLayoutEffect(() => {
    const area = scrollArea.current;
    if (!area || !visible) return;
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    if (anchor && anchor.oldestId === oldestId) area.scrollTop = anchor.top + area.scrollHeight - anchor.height;
    else if (atLatest) area.scrollTop = area.scrollHeight;
  }, [atLatest, latestId, oldestId, visible]);

  useEffect(() => {
    const area = scrollArea.current;
    if (!area || !visible || !atLatest || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (area.clientHeight > 0) area.scrollTop = area.scrollHeight;
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [atLatest, visible]);

  const unreadBoundary = detail?.messages.findLast(message => message.senderId !== actor.profileId && !message.readAt)?.id;
  useEffect(() => {
    if (!unreadBoundary || acknowledgedRead.current === unreadBoundary || !visible || !isVisible() || !atLatest || !scrollArea.current?.getClientRects().length) return;
    const operation = new AbortController();
    void requestInternal<{ ok: true }>(actor.profileId, "", {
      method: "PATCH", body: JSON.stringify({ peerId: peer.id, throughId: unreadBoundary }), signal: operation.signal,
    }).then(result => {
      if (operation.signal.aborted || !result.ok) return;
      acknowledgedRead.current = unreadBoundary;
      refreshDirectory();
    }).catch(failure => { if (!operation.signal.aborted) handleFailure(failure, false); });
    return () => operation.abort();
  }, [actor.profileId, atLatest, detail, handleFailure, peer.id, refreshDirectory, unreadBoundary, visible]);

  async function loadOlder() {
    const cursor = detail?.nextCursor;
    if (!cursor || historyRequest.current) return;
    const operation = new AbortController();
    historyRequest.current = operation;
    setLoadingOlder(true);
    setOlderError("");
    try {
      const result = await requestInternal<CrmInternalDetail>(actor.profileId, `${query}&before=${encodeURIComponent(cursor)}`, { signal: operation.signal });
      if (operation.signal.aborted) return;
      const area = scrollArea.current;
      if (area && result.messages[0]) scrollAnchor.current = { height: area.scrollHeight, top: area.scrollTop, oldestId: result.messages[0].id };
      setDetail(current => current?.nextCursor === cursor ? { messages: [...result.messages, ...current.messages], nextCursor: result.nextCursor } : current);
    } catch (failure) {
      if (!operation.signal.aborted && !handleFailure(failure, false)) setOlderError(describeError(failure));
    } finally {
      historyRequest.current = null;
      if (!operation.signal.aborted) setLoadingOlder(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.text.trim();
    if ((!text && !draft.attachment) || !detail || sendRequest.current) return;
    const operation = new AbortController();
    const requestId = draft.requestId ?? crypto.randomUUID();
    let body: FormData | string;
    if (draft.attachment && "file" in draft.attachment) {
      body = new FormData();
      body.set("peerId", String(peer.id));
      body.set("text", text);
      body.set("requestId", requestId);
      body.set("file", draft.attachment.file);
    } else {
      body = JSON.stringify({ peerId: peer.id, text, requestId, stickerId: draft.attachment?.stickerId });
    }
    sendRequest.current = operation;
    changeDraft(peer.id, { ...draft, requestId });
    setSending(true);
    setSendError("");
    try {
      const result = await requestInternal<{ message: CrmInternalMessage }>(actor.profileId, "", {
        method: "POST", body, signal: operation.signal,
      });
      if (operation.signal.aborted) return;
      setAtLatest(true);
      setDetail(current => current && !current.messages.some(message => message.id === result.message.id)
        ? { ...current, messages: [...current.messages, result.message] } : current);
      changeDraft(peer.id, EMPTY_INTERNAL_DRAFT);
      onSent(result.message);
    } catch (failure) {
      if (!operation.signal.aborted && !handleFailure(failure, true)) setSendError(describeError(failure));
    } finally {
      sendRequest.current = null;
      if (!operation.signal.aborted) setSending(false);
    }
  }

  return <section className={styles.thread} aria-labelledby={threadTitleId}>
    <header className={styles.threadHeader}>
      <Button className={styles.mobileBack} variant="ghost" aria-label="Volver a la lista" onClick={onBack}><DashboardIcon name="arrow" />Atrás</Button>
      <span className={styles.avatar} aria-hidden="true">{initials(peer.name)}</span>
      <div><h2 id={threadTitleId} ref={heading} tabIndex={-1}>{peer.name}</h2><p>{peerContext(peer)}</p></div>
    </header>
    {error && <p className={styles.threadNotice} role="alert">{error}</p>}

    <div className={styles.history} ref={scrollArea} aria-label="Historial de mensajes" tabIndex={0} onScroll={event => {
      const area = event.currentTarget;
      setAtLatest(area.scrollHeight - area.scrollTop - area.clientHeight < 72);
    }}>
      {detail?.nextCursor && <div className={styles.older}>
        <Button variant="secondary" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? "Cargando…" : "Cargar mensajes anteriores"}</Button>
        {olderError && <p role="alert">{olderError}</p>}
      </div>}
      {!detail && !error && <p className={styles.historyStatus} role="status">Cargando conversación…</p>}
      {detail && !detail.messages.length && <div className={styles.placeholder}><span><DashboardIcon name="lock" /></span><h3>Aún no hay mensajes</h3><p>Envía el primer mensaje a {peer.name}.</p></div>}
      {!!detail?.messages.length && <ol className={styles.messages}>
        {detail.messages.map((message, index, all) => {
          const own = message.senderId === actor.profileId;
          const day = dayFormat.format(new Date(message.createdAt));
          const previous = all[index - 1];
          return <li key={message.id} className={styles.messageItem}>
            {(!previous || dayFormat.format(new Date(previous.createdAt)) !== day) && <span className={styles.day}>{day}</span>}
            <article className={styles.bubble} data-own={own}>
              <strong>{own ? actor.name : peer.name}</strong>
              <InternalMessageBody message={message} onMediaLoad={() => {
                const area = scrollArea.current;
                if (area && visible && atLatest) area.scrollTop = area.scrollHeight;
              }} />
              <footer><time dateTime={message.createdAt}>{timeFormat.format(new Date(message.createdAt))}</time>{own && <span>{message.readAt ? "Leído" : "Enviado"}</span>}</footer>
            </article>
          </li>;
        })}
      </ol>}
    </div>

    <InternalComposer peerId={peer.id} peerName={peer.name} draft={draft} disabled={sending || !detail || !visible} sending={sending} sendError={sendError}
      onSubmit={send} onChange={value => { changeDraft(peer.id, value); setSendError(""); }} />
  </section>;
}
