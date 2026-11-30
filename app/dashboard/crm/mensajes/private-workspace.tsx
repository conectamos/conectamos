"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { CRM_INTERNAL_MOBILE_PATH } from "@/lib/crm-internal-links";
import { CRM_INTERNAL_ROLE_LABELS, type CrmInternalActor, type CrmInternalDetail, type CrmInternalHistory, type CrmInternalMessage, type CrmInternalPeer } from "@/lib/crm-internal-types";
import { Button } from "../crm-ui";
import InternalComposer, { EMPTY_INTERNAL_DRAFT, InternalMessageBody, type InternalDraft } from "./internal-composer";
import InternalMessageSearch from "./internal-message-search";
import ThreadWatermark from "./thread-watermark";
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

export function PrivateThread({ actor, peer, draft, visible, revision, changeDraft, loseAccess, losePeer, refreshDirectory, onSent, onBack }: {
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
  const [historyError, setHistoryError] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState<"older" | "newer" | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [archive, setArchive] = useState<CrmInternalHistory | null>(null);
  const [searchHit, setSearchHit] = useState<string | null>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const sendRequest = useRef<AbortController>(null);
  const historyRequest = useRef<AbortController>(null);
  const acknowledgedRead = useRef<string | null>(null);
  const scrollAnchor = useRef<{ height: number; top: number; oldestId: string } | null>(null);
  const searchScroll = useRef<number | null>(null);
  const resumeScroll = useRef<number | null>(null);
  const jumpTarget = useRef<string | null>(null);
  const threadId = useId();
  const threadTitleId = `${threadId}-title`;
  const searchId = `${threadId}-search`;
  const query = `?peerId=${peer.id}`;
  const shown = archive ?? detail;
  const followingLive = visible && !archive && !searchOpen;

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

  const oldestId = shown?.messages[0]?.id;
  const latestId = shown?.messages.at(-1)?.id;
  useLayoutEffect(() => {
    const area = scrollArea.current;
    if (!area || !visible || searchOpen) return;
    const targetId = jumpTarget.current;
    if (targetId) {
      const target = Array.from(area.querySelectorAll<HTMLElement>("[data-message-id]")).find(node => node.dataset.messageId === targetId);
      if (target) {
        jumpTarget.current = null;
        const message = target.getBoundingClientRect();
        area.scrollTop += message.top - area.getBoundingClientRect().top - Math.max(0, (area.clientHeight - message.height) / 2);
        target.focus({ preventScroll: true });
      }
      return;
    }
    if (resumeScroll.current !== null) {
      area.scrollTop = resumeScroll.current;
      resumeScroll.current = null;
      return;
    }
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    if (anchor && anchor.oldestId === oldestId) area.scrollTop = anchor.top + area.scrollHeight - anchor.height;
    else if (!archive && atLatest) area.scrollTop = area.scrollHeight;
  }, [archive, atLatest, latestId, oldestId, searchOpen, visible]);

  useEffect(() => {
    const area = scrollArea.current;
    if (!area || !followingLive || !atLatest || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (area.clientHeight > 0) area.scrollTop = area.scrollHeight;
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [atLatest, followingLive]);

  const unreadBoundary = detail?.messages.findLast(message => message.senderId !== actor.profileId && !message.readAt)?.id;
  useEffect(() => {
    if (!unreadBoundary || acknowledgedRead.current === unreadBoundary || !followingLive || !isVisible() || !atLatest || !scrollArea.current?.getClientRects().length) return;
    const operation = new AbortController();
    void requestInternal<{ ok: true }>(actor.profileId, "", {
      method: "PATCH", body: JSON.stringify({ peerId: peer.id, throughId: unreadBoundary }), signal: operation.signal,
    }).then(result => {
      if (operation.signal.aborted || !result.ok) return;
      acknowledgedRead.current = unreadBoundary;
      refreshDirectory();
    }).catch(failure => { if (!operation.signal.aborted) handleFailure(failure, false); });
    return () => operation.abort();
  }, [actor.profileId, atLatest, detail, followingLive, handleFailure, peer.id, refreshDirectory, unreadBoundary]);

  function cancelHistoryPage() {
    historyRequest.current?.abort();
    historyRequest.current = null;
    scrollAnchor.current = null;
    setLoadingHistory(null);
    setHistoryError("");
  }

  async function loadHistory(direction: "older" | "newer") {
    const cursor = direction === "older" ? shown?.nextCursor : archive?.newerCursor;
    if (!cursor || historyRequest.current) return;
    const operation = new AbortController();
    historyRequest.current = operation;
    setLoadingHistory(direction);
    setHistoryError("");
    try {
      const boundary = direction === "older" ? "before" : "after";
      const result = await requestInternal<CrmInternalHistory>(actor.profileId, `${query}&${boundary}=${encodeURIComponent(cursor)}`, { signal: operation.signal });
      if (operation.signal.aborted) return;
      if (direction === "newer") {
        setArchive(current => current?.newerCursor === cursor
          ? { ...current, messages: [...current.messages, ...result.messages], newerCursor: result.newerCursor }
          : current);
        return;
      }
      const area = scrollArea.current;
      if (area && result.messages[0]) scrollAnchor.current = { height: area.scrollHeight, top: area.scrollTop, oldestId: result.messages[0].id };
      const prepend = <T extends CrmInternalDetail,>(current: T | null) => current?.nextCursor === cursor
        ? { ...current, messages: [...result.messages, ...current.messages], nextCursor: result.nextCursor }
        : current;
      if (archive) setArchive(prepend);
      else setDetail(prepend);
    } catch (failure) {
      if (!operation.signal.aborted && !handleFailure(failure, false)) setHistoryError(describeError(failure));
    } finally {
      if (historyRequest.current === operation) {
        historyRequest.current = null;
        setLoadingHistory(null);
      }
    }
  }

  function closeSearch() {
    resumeScroll.current = archive || !atLatest ? searchScroll.current : null;
    setSearchOpen(false);
    searchButton.current?.focus({ preventScroll: true });
  }

  function toggleSearch() {
    if (searchOpen) { closeSearch(); return; }
    cancelHistoryPage();
    searchScroll.current = scrollArea.current?.scrollTop ?? null;
    setSearchOpen(true);
  }

  async function searchMessages(term: string, before: string | null, signal: AbortSignal) {
    try {
      return await requestInternal<CrmInternalDetail>(actor.profileId, "", {
        method: "POST", body: JSON.stringify({ peerId: peer.id, search: term, ...(before ? { before } : {}) }), signal,
      });
    } catch (failure) {
      if (!signal.aborted) handleFailure(failure, false);
      throw failure;
    }
  }

  async function openSearchHit(id: string, signal: AbortSignal) {
    try {
      const result = await requestInternal<CrmInternalHistory>(actor.profileId, `${query}&around=${encodeURIComponent(id)}`, { signal });
      if (signal.aborted) return;
      if (!result.messages.some(message => message.id === id)) throw new Error("Este mensaje ya no está disponible.");
      jumpTarget.current = id;
      resumeScroll.current = null;
      setSearchHit(id);
      setArchive(result);
      setSearchOpen(false);
    } catch (failure) {
      if (!signal.aborted) handleFailure(failure, false);
      throw failure;
    }
  }

  function returnToLatest() {
    cancelHistoryPage();
    jumpTarget.current = null;
    resumeScroll.current = null;
    setArchive(null);
    setSearchHit(null);
    setSearchOpen(false);
    setAtLatest(true);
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
      if (archive || searchOpen) returnToLatest();
      else setAtLatest(true);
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

  return <section className={styles.thread} aria-labelledby={threadTitleId} onKeyDown={event => {
    if (searchOpen && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    }
  }}>
    <header className={styles.threadHeader}>
      <Button className={styles.mobileBack} variant="ghost" aria-label="Volver a la lista" onClick={onBack}><DashboardIcon name="arrow" />Atrás</Button>
      <span className={styles.avatar} aria-hidden="true">{initials(peer.name)}</span>
      <div className={styles.threadIdentity}><h2 id={threadTitleId} ref={heading} tabIndex={-1}>{peer.name}</h2><p>{peerContext(peer)}</p></div>
      <button ref={searchButton} type="button" className={styles.threadSearch} aria-expanded={searchOpen}
        aria-controls={searchOpen ? searchId : undefined} aria-label={searchOpen ? "Cerrar búsqueda" : "Buscar mensajes"}
        title={searchOpen ? "Cerrar búsqueda" : "Buscar mensajes"} onClick={toggleSearch}>
        <DashboardIcon name={searchOpen ? "close" : "search"} />
      </button>
    </header>
    {error && <p className={styles.threadNotice} role="alert">{error}</p>}
    {archive && !searchOpen && <div className={styles.archiveToolbar}>
      <span>Resultado de búsqueda</span>
      <Button type="button" variant="ghost" onClick={() => { returnToLatest(); heading.current?.focus({ preventScroll: true }); }}>Volver a recientes</Button>
    </div>}

    <div className={styles.historyRegion}>
      <div className={styles.history} ref={scrollArea} aria-label="Historial de mensajes" tabIndex={0} hidden={searchOpen} onScroll={event => {
        if (!followingLive) return;
        const area = event.currentTarget;
        setAtLatest(area.scrollHeight - area.scrollTop - area.clientHeight < 72);
      }}>
        {shown?.nextCursor && <div className={styles.older}>
          <Button variant="secondary" disabled={!!loadingHistory} onClick={() => void loadHistory("older")}>{loadingHistory === "older" ? "Cargando…" : "Cargar mensajes anteriores"}</Button>
        </div>}
        {historyError && <p className={styles.threadNotice} role="alert">{historyError}</p>}
        {!shown && !error && <p className={styles.historyStatus} role="status">Cargando conversación…</p>}
        {shown && !shown.messages.length && <div className={styles.placeholder}><span><DashboardIcon name="lock" /></span><h3>Aún no hay mensajes</h3><p>Envía el primer mensaje a {peer.name}.</p></div>}
        {!!shown?.messages.length && <ol className={styles.messages}>
          {shown.messages.map((message, index, all) => {
            const own = message.senderId === actor.profileId;
            const day = dayFormat.format(new Date(message.createdAt));
            const previous = all[index - 1];
            return <li key={message.id} className={styles.messageItem} data-message-id={message.id}
              data-search-hit={message.id === searchHit || undefined} tabIndex={message.id === searchHit ? -1 : undefined}>
              {(!previous || dayFormat.format(new Date(previous.createdAt)) !== day) && <span className={styles.day}>{day}</span>}
              <article className={styles.bubble} data-own={own}>
                <strong>{own ? actor.name : peer.name}</strong>
                <InternalMessageBody message={message} onMediaLoad={() => {
                  const area = scrollArea.current;
                  if (area && followingLive && atLatest) area.scrollTop = area.scrollHeight;
                }} />
                <footer><time dateTime={message.createdAt}>{timeFormat.format(new Date(message.createdAt))}</time>{own && <span>{message.readAt ? "Leído" : "Enviado"}</span>}</footer>
              </article>
            </li>;
          })}
        </ol>}
        {archive?.newerCursor && <div className={styles.older}>
          <Button variant="secondary" disabled={!!loadingHistory} onClick={() => void loadHistory("newer")}>{loadingHistory === "newer" ? "Cargando…" : "Cargar mensajes posteriores"}</Button>
        </div>}
      </div>
      {searchOpen && <InternalMessageSearch id={searchId} viewer={{ id: actor.profileId, name: actor.name }} peer={peer.name}
        visible={visible} onSearch={searchMessages} onOpen={openSearchHit} />}
      <ThreadWatermark profileName={actor.name} active={visible} />
    </div>

    <InternalComposer peerId={peer.id} peerName={peer.name} draft={draft} disabled={sending || !detail || !visible} sending={sending} sendError={sendError}
      onSubmit={send} onChange={value => { changeDraft(peer.id, value); setSendError(""); }} />
  </section>;
}
