"use client";

// Uses the existing CRM's scoped reads, versioned mutations and request recovery.
// Each column keeps its own page; totals always come from the board API.
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { CRM_STAGES, type CrmAdvisor, type CrmBoard, type CrmBoardColumn, type CrmConversation, type CrmStage } from "@/lib/crm-types";
import DashboardIcon from "../_components/dashboard-icon";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

type Props = { actorKey: string; central: boolean; canMove: boolean; enabled: boolean; team: CrmAdvisor[]; refreshToken: unknown;
  openChat: (id: string, status: CrmConversation["status"]) => void; changed: () => void; denied: (message: string, status: number) => void };
type Pages = Record<CrmStage, number>;
type CardDrag = { uuid: string; id: string; version: number; fromStage: CrmStage; actorKey: string; query: string; generation: number; refreshToken: unknown };
type DragContext = { actorKey: string; query: string; refreshToken: unknown; canMove: boolean; enabled: boolean; loading: boolean; moving: string | null; paging: CrmStage | null };
const CARD_DRAG_MIME = "application/x-conectamos-crm-card";
const stages = Object.keys(CRM_STAGES) as CrmStage[];
const firstPages = () => Object.fromEntries(stages.map(stage => [stage, 1])) as Pages;
const attention = { pending: "Pendiente de asignación", open: "En atención", closed: "Cerrada" };
const dateFormat = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
class BoardError extends Error { constructor(message: string, readonly status: number) { super(message); } }
async function request<T>(url: string, signal: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(url, { method: body ? "PATCH" : "GET", body: body ? JSON.stringify(body) : undefined, signal, credentials: "same-origin", cache: "no-store", ...(body ? { headers: { "Content-Type": "application/json" } } : {}) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new BoardError(typeof result?.error === "string" ? result.error : "No se pudo actualizar el tablero.", response.status);
  return result as T;
}
function uniqueColumns(columns: CrmBoardColumn[]) {
  const latest = new Map<string, { version: number; stage: CrmStage }>();
  for (const column of columns) for (const item of column.conversations) if (!latest.has(item.id) || latest.get(item.id)!.version < item.version) latest.set(item.id, { version: item.version, stage: column.stage });
  return columns.map(column => { const seen = new Set<string>(); return { ...column, conversations: column.conversations.filter(item => { const keep = !seen.has(item.id) && latest.get(item.id)?.stage === column.stage && latest.get(item.id)?.version === item.version; if (keep) seen.add(item.id); return keep; }) }; });
}

export default function CommercialBoard({ actorKey, central, canMove, enabled, team, refreshToken, openChat, changed, denied }: Props) {
  const [board, setBoard] = useState<CrmBoard | null>(null), [search, setSearch] = useState(""), [assignee, setAssignee] = useState("");
  const [filter, setFilter] = useState("all"), [loading, setLoading] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [moving, setMoving] = useState<string | null>(null), [paging, setPaging] = useState<CrmStage | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null), [dropStage, setDropStage] = useState<CrmStage | null>(null);
  const alive = useRef(true), generation = useRef(0), controllers = useRef(new Set<AbortController>()), pages = useRef<Pages>(firstPages());
  const boardRef = useRef(board), writeLock = useRef(false), mutation = useRef<{ payload: string; requestId: string } | null>(null), previousQuery = useRef("");
  const cardDrag = useRef<CardDrag | null>(null), dragContext = useRef<DragContext | null>(null), suppressedOpen = useRef<{ id: string; until: number } | null>(null);
  boardRef.current = board;
  const query = new URLSearchParams({ search, filter, ...(central && assignee ? { assigneeProfileId: assignee } : {}) }).toString();
  dragContext.current = { actorKey, query, refreshToken, canMove, enabled, loading, moving, paging };
  function canDragNow() {
    const current = dragContext.current;
    return Boolean(alive.current && current?.enabled && current.canMove && !current.loading && !current.moving && !current.paging && !writeLock.current && controllers.current.size === 0 && boardRef.current?.schemaReady && boardRef.current.actor.key === current.actorKey);
  }
  function draggedCard() {
    const snapshot = cardDrag.current, current = dragContext.current;
    if (!snapshot || !current || !canDragNow() || snapshot.actorKey !== current.actorKey || snapshot.query !== current.query || snapshot.refreshToken !== current.refreshToken || snapshot.generation !== generation.current) return null;
    const item = boardRef.current?.columns.flatMap(column => column.conversations).find(item => item.id === snapshot.id);
    return item && item.version === snapshot.version && item.stage === snapshot.fromStage ? { snapshot, item } : null;
  }
  // Invalidate before effects/debounce run, including permission changes that
  // arrive while a native drag is already in progress.
  if (cardDrag.current && !draggedCard()) {
    suppressedOpen.current = { id: cardDrag.current.id, until: Date.now() + 400 }; cardDrag.current = null;
  }
  const cancelDrag = useCallback(() => {
    if (cardDrag.current || suppressedOpen.current?.until === Infinity) suppressedOpen.current = { id: cardDrag.current?.id || suppressedOpen.current!.id, until: Date.now() + 400 };
    cardDrag.current = null; setDraggingId(null); setDropStage(null);
  }, []);
  const deny = useCallback((failure: unknown) => {
    if (!(failure instanceof BoardError) || ![401,403,404].includes(failure.status)) return false;
    cancelDrag(); setBoard(null); boardRef.current = null; denied(failure.message, failure.status); return true;
  }, [denied, cancelDrag]);
  const loadAll = useCallback(async (resetPages = false) => {
    if (!enabled || writeLock.current) return false;
    cancelDrag();
    const ticket = ++generation.current; controllers.current.forEach(item => item.abort()); controllers.current.clear();
    const controller = new AbortController(); controllers.current.add(controller);
    if (resetPages) { pages.current = firstPages(); setBoard(null); }
    setLoading(true); setPaging(null); setError("");
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const result = await request<CrmBoard>(`/api/crm/board?${query}`, controller.signal);
      if (result.actor.key !== actorKey) throw new BoardError("La sesión cambió. Vuelve a abrir el CRM.", 403);
      const nextPages = { ...pages.current };
      for (const stage of stages) nextPages[stage] = Math.min(nextPages[stage], Math.max(1, Math.ceil(result.totals[stage] / result.pageSize)));
      const extra = await Promise.all(stages.filter(stage => nextPages[stage] > 1).map(async stage => {
        const response = await request<CrmBoard>(`/api/crm/board?${query}&stage=${stage}&page=${nextPages[stage]}`, controller.signal);
        if (response.actor.key !== actorKey) throw new BoardError("La sesión cambió. Vuelve a abrir el CRM.", 403);
        return response.columns.find(column => column.stage === stage)!;
      }));
      if (!alive.current || controller.signal.aborted || ticket !== generation.current) return false;
      const next = { ...result, columns: uniqueColumns(result.columns.map(column => extra.find(item => item?.stage === column.stage) || column)) };
      pages.current = nextPages; boardRef.current = next; setBoard(next); return true;
    } catch (failure) {
      if (alive.current && !controller.signal.aborted && ticket === generation.current && !deny(failure)) setError(failure instanceof Error ? failure.message : "No se pudo cargar el tablero.");
      else if (alive.current && ticket === generation.current && controller.signal.aborted) setError("La consulta tardó demasiado. Actualiza el tablero.");
      return false;
    } finally { clearTimeout(timeout); controllers.current.delete(controller); if (alive.current && ticket === generation.current) setLoading(false); }
  }, [enabled, query, actorKey, deny, cancelDrag]);
  useEffect(() => { alive.current = true; const pending = controllers.current, lifecycleGeneration = generation, lifecycleDrag = cardDrag; return () => { alive.current = false; lifecycleDrag.current = null; ++lifecycleGeneration.current; pending.forEach(item => item.abort()); }; }, []);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden") cancelDrag(); };
    window.addEventListener("blur", cancelDrag); document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("blur", cancelDrag); document.removeEventListener("visibilitychange", hidden); };
  }, [cancelDrag]);
  useEffect(() => {
    const reset = previousQuery.current !== query; previousQuery.current = query;
    const timer = setTimeout(() => { if (enabled) void loadAll(reset); else { ++generation.current; controllers.current.forEach(item => item.abort()); setBoard(null); boardRef.current = null; } }, reset ? 250 : 0);
    return () => clearTimeout(timer);
  }, [loadAll, refreshToken, enabled, query]);
  async function loadColumn(stage: CrmStage, page: number) {
    if (!enabled || loading || paging || writeLock.current) return;
    cancelDrag();
    const ticket = ++generation.current; controllers.current.forEach(item => item.abort()); controllers.current.clear();
    const controller = new AbortController(); controllers.current.add(controller); const timeout = setTimeout(() => controller.abort(), 30000);
    pages.current[stage] = page; setPaging(stage); setError("");
    try {
      let result = await request<CrmBoard>(`/api/crm/board?${query}&stage=${stage}&page=${page}`, controller.signal);
      const last = Math.max(1, Math.ceil(result.totals[stage] / result.pageSize));
      if (page > last) { page = last; result = await request<CrmBoard>(`/api/crm/board?${query}&stage=${stage}&page=${last}`, controller.signal); }
      if (result.actor.key !== actorKey) throw new BoardError("La sesión cambió. Vuelve a abrir el CRM.", 403);
      if (!alive.current || controller.signal.aborted || ticket !== generation.current) return;
      const incoming = result.columns.find(column => column.stage === stage);
      if (!incoming) throw new Error("No se recibió la etapa solicitada. Actualiza el tablero.");
      pages.current[stage] = page;
      setBoard(current => current ? { ...current, totals: result.totals, totalAll: result.totalAll, columns: uniqueColumns(current.columns.map(column => column.stage === stage ? incoming : { ...column, total: result.totals[column.stage] })) } : result);
    } catch (failure) { if (alive.current && !controller.signal.aborted && ticket === generation.current && !deny(failure)) setError(failure instanceof Error ? failure.message : "No se pudo cambiar de página."); }
    finally { clearTimeout(timeout); controllers.current.delete(controller); if (alive.current && ticket === generation.current) setPaging(null); }
  }
  async function move(item: CrmConversation, stage: CrmStage, dragRequestId?: string) {
    if (!canMove || !enabled || writeLock.current || loading || paging || stage === item.stage || !Object.hasOwn(CRM_STAGES, stage)) return;
    cancelDrag();
    const payload = JSON.stringify({ id: item.id, stage, version: item.version });
    if (mutation.current?.payload !== payload) mutation.current = { payload, requestId: dragRequestId || crypto.randomUUID() };
    ++generation.current; controllers.current.forEach(item => item.abort()); controllers.current.clear();
    writeLock.current = true; setMoving(item.id); setError(""); setNotice("");
    const controller = new AbortController(); controllers.current.add(controller); const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const result = await request<{ ok?: boolean } | null>(`/api/crm/${encodeURIComponent(item.id)}`, controller.signal, { action: "stage", stage, version: item.version, requestId: mutation.current.requestId });
      if (result?.ok !== true) throw new Error("El servidor no confirmó el cambio de etapa. Actualiza o reintenta el mismo cambio.");
      if (!alive.current) return;
      mutation.current = null; setNotice(`Etapa guardada: ${CRM_STAGES[stage]}.`); writeLock.current = false;
      await loadAll(); changed();
    } catch (failure) {
      if (alive.current && !deny(failure)) { setError(failure instanceof Error ? failure.message : "No se pudo guardar la etapa."); if (failure instanceof BoardError && failure.status === 409) { writeLock.current = false; await loadAll(); setError("La conversación cambió. Revisa la etapa actual antes de moverla."); } }
    } finally { clearTimeout(timeout); controllers.current.delete(controller); writeLock.current = false; if (alive.current) setMoving(null); }
  }
  function startDrag(event: DragEvent<HTMLButtonElement>, item: CrmConversation) {
    const current = dragContext.current, record = boardRef.current?.columns.flatMap(column => column.conversations).find(value => value.id === item.id);
    if (!current || !canDragNow() || !record || record.version !== item.version || record.stage !== item.stage) { event.preventDefault(); cancelDrag(); return; }
    const snapshot: CardDrag = { uuid: crypto.randomUUID(), id: record.id, version: record.version, fromStage: record.stage, actorKey: current.actorKey, query: current.query, generation: generation.current, refreshToken: current.refreshToken };
    try { event.dataTransfer.setData(CARD_DRAG_MIME, snapshot.uuid); event.dataTransfer.effectAllowed = "move"; }
    catch { event.preventDefault(); cancelDrag(); return; }
    cardDrag.current = snapshot; suppressedOpen.current = { id: record.id, until: Infinity }; setDraggingId(record.id); setDropStage(null);
  }
  function dragOver(event: DragEvent<HTMLElement>, stage: CrmStage) {
    const current = draggedCard();
    if (!current || current.snapshot.fromStage === stage || !Array.from(event.dataTransfer.types).includes(CARD_DRAG_MIME)) { event.dataTransfer.dropEffect = "none"; return; }
    event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDropStage(stage);
  }
  function dragLeave(event: DragEvent<HTMLElement>, stage: CrmStage) {
    if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget as Node)) return;
    setDropStage(current => current === stage ? null : current);
  }
  function drop(event: DragEvent<HTMLElement>, stage: CrmStage) {
    event.preventDefault(); event.stopPropagation();
    const current = draggedCard();
    let matches = false;
    try { matches = Boolean(current && Array.from(event.dataTransfer.types).includes(CARD_DRAG_MIME) && event.dataTransfer.getData(CARD_DRAG_MIME) === current.snapshot.uuid); } catch { /* External transfers never supply a record to mutate. */ }
    cancelDrag();
    if (!current || !matches || current.snapshot.fromStage === stage) return;
    void move(current.item, stage, current.snapshot.uuid);
  }
  function openCard(item: CrmConversation) {
    if (cardDrag.current?.id === item.id || suppressedOpen.current?.id === item.id && suppressedOpen.current.until > Date.now()) return;
    openChat(item.id, item.status);
  }
  const activeDraggingId = cardDrag.current ? draggingId : null, activeDropStage = activeDraggingId ? dropStage : null;
  return <section className={styles.boardPanel} aria-label="Tablero comercial">
    <div className={styles.boardToolbar}><div><h2>Etapas comerciales</h2><p>{central ? "Todas las conversaciones de tu cobertura." : "Las conversaciones que tienes asignadas."} {board ? `${board.totalAll} clientes en el tablero.` : ""}</p></div><Button variant="secondary" disabled={!enabled || loading || Boolean(moving)} onClick={() => void loadAll()}><DashboardIcon name="refresh" />Actualizar tablero</Button></div>
    <div className={styles.boardFilters}><label>Buscar cliente<input value={search} disabled={Boolean(moving)} maxLength={120} placeholder="Nombre o teléfono" onChange={event => setSearch(event.target.value)} /></label><label>Estado de atención<select value={filter} disabled={Boolean(moving)} onChange={event => setFilter(event.target.value)}><option value="all">Todos los estados</option><option value="pending">Pendientes</option><option value="open">En atención</option><option value="closed">Cerradas</option></select></label>{central && <label>Asesor asignado<select value={assignee} disabled={Boolean(moving)} onChange={event => setAssignee(event.target.value)}><option value="">Todo el equipo y pendientes</option>{team.map(item => <option key={item.profileId} value={item.profileId}>{item.name}</option>)}</select></label>}</div>
    {!enabled && <p className={styles.setup}>El tablero estará disponible cuando se confirme el acceso al CRM.</p>}
    {error && <p className={styles.errorText} role="alert">{error}</p>}{notice && <p className={styles.boardNotice} role="status">{notice}</p>}
    {loading && !board && <p className={styles.empty} role="status">Cargando etapas comerciales…</p>}
    {enabled && board && <><p id="crm-board-drag-help" className={styles.muted}>{canMove ? "Arrastra desde el asa Arrastrar hasta otra etapa o usa el selector Mover a etapa. La asignación del asesor y el estado de atención se conservan." : "Historial de consulta. Tu perfil no tiene permiso para cambiar etapas."}</p><div className={styles.boardColumns} aria-busy={loading || Boolean(paging)}>{stages.map(stage => {
      const column = board.columns.find(item => item.stage === stage), total = board.totals[stage], page = column?.page || 1, pageSize = column?.pageSize || board.pageSize, last = Math.max(1, Math.ceil(total / pageSize));
      return <section key={stage} className={`${styles.boardColumn} ${activeDropStage === stage ? styles.boardColumnDrop : ""}`} data-crm-drop-stage={stage} data-crm-drop-active={activeDropStage === stage || undefined} aria-labelledby={`crm-board-${stage}`} onDragOver={event => dragOver(event, stage)} onDragLeave={event => dragLeave(event, stage)} onDrop={event => drop(event, stage)}><header><h3 id={`crm-board-${stage}`}>{CRM_STAGES[stage]}</h3><span aria-label={`${total} clientes`}>{total}</span></header>{activeDropStage === stage && <p className={styles.boardDropHint} role="status">Suelta para mover a {CRM_STAGES[stage]}</p>}<div className={styles.boardCards}>{!column?.conversations.length ? <p className={styles.boardEmpty}>Sin clientes en esta etapa.</p> : column.conversations.map(item => <article key={item.id} className={`${styles.boardCard} ${activeDraggingId === item.id ? styles.boardCardDragging : ""}`}>{canMove && <button type="button" className={styles.boardDragHandle} data-crm-drag-handle={item.id} draggable={canDragNow()} disabled={!canDragNow()} aria-label={`Arrastrar conversación de ${item.name}`} aria-describedby="crm-board-drag-help" title="Arrastra para mover a otra etapa" onDragStart={event => startDrag(event, item)} onDragEnd={cancelDrag} onClick={event => { event.preventDefault(); event.stopPropagation(); }}><DashboardIcon name="menu" /><span>Arrastrar</span></button>}<button type="button" className={styles.boardOpen} onClick={() => openCard(item)} aria-label={`Abrir conversación de ${item.name}`}><strong>{item.name}</strong>{item.phone && <span>{item.phone}</span>}<p>{item.preview || "Sin mensajes"}</p></button><div className={styles.boardCardMeta}><span>{attention[item.status]}</span><span>{item.assigneeName || "Sin asignar"}</span>{item.lastContactAt && <time dateTime={item.lastContactAt}>{dateFormat.format(new Date(item.lastContactAt))}</time>}</div><label className={styles.boardMove}>Mover a etapa<select aria-label={`Mover a etapa a ${item.name}`} value={item.stage} disabled={!canMove || loading || Boolean(moving) || Boolean(paging)} onChange={event => void move(item, event.target.value as CrmStage)}>{stages.map(value => <option key={value} value={value}>{CRM_STAGES[value]}</option>)}</select></label>{moving === item.id && <p className={styles.muted} role="status">Guardando etapa…</p>}</article>)}</div><footer className={styles.boardPagination}><Button variant="ghost" aria-label={`Página anterior de ${CRM_STAGES[stage]}`} disabled={loading || Boolean(moving) || Boolean(paging) || page <= 1} onClick={() => void loadColumn(stage, page - 1)}>‹</Button><span>{page} / {last} · {total} clientes</span><Button variant="ghost" aria-label={`Página siguiente de ${CRM_STAGES[stage]}`} disabled={loading || Boolean(moving) || Boolean(paging) || page >= last} onClick={() => void loadColumn(stage, page + 1)}>›</Button></footer></section>;
    })}</div></>}
  </section>;
}
