"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CrmDetail } from "@/lib/crm-types";
import DashboardIcon from "../_components/dashboard-icon";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

type Attempt = { requestId: string; version: number };
type Phase = "confirm" | "uncertain" | "blocked";
type Props = { actorKey: string; detail: CrmDetail; disabled: boolean; canDelete: boolean;
  deleted: (id: string) => void; denied: (message: string, status: number) => void; checked: () => void; lockChanged: (locked: boolean) => void };
class DeleteError extends Error { constructor(message: string, readonly status: number, readonly code: string | null) { super(message); } }

export default function DeleteConversation({ actorKey, detail, disabled, canDelete, deleted, denied, checked, lockChanged }: Props) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [confirmation, setConfirmation] = useState("");
  const [phase, setPhase] = useState<Phase>("confirm"), [queried, setQueried] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null), alive = useRef(true), working = useRef(false), controller = useRef<AbortController | null>(null), attempt = useRef<Attempt | null>(null), reviewedVersion = useRef(detail.conversation.version);
  const id = detail.conversation.id, base = `/api/crm/${encodeURIComponent(id)}`, storageKey = `conectamos-crm-delete:${actorKey}:${id}`;
  const ownsLock = useRef(false);
  const setDeleteLock = useCallback((next: boolean) => {
    if (ownsLock.current === next) return;
    ownsLock.current = next;
    lockChanged(next);
  }, [lockChanged]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; controller.current?.abort(); setDeleteLock(false); };
  }, [setDeleteLock]);
  useEffect(() => { if (!open || !dialog.current) return; const element = dialog.current, previous = document.activeElement instanceof HTMLElement ? document.activeElement : null; element.showModal(); return () => { if (element.open) element.close(); if (previous?.isConnected) previous.focus(); }; }, [open]);
  function remember(value: Attempt | null) { attempt.current = value; try { if (value) sessionStorage.setItem(storageKey, JSON.stringify(value)); else sessionStorage.removeItem(storageKey); } catch { /* The exact intent remains in memory. */ } }
  function launch() {
    if (!canDelete || disabled) return;
    setOpen(true); setError(""); setNotice(""); setConfirmation(""); setQueried(false); reviewedVersion.current = detail.conversation.version;
    try { const raw = sessionStorage.getItem(storageKey), saved = raw && JSON.parse(raw); if (saved && /^[a-f\d-]{36}$/i.test(saved.requestId) && Number.isSafeInteger(saved.version) && saved.version > 0) { attempt.current = saved; setPhase("uncertain"); setNotice("Hay un intento de eliminación pendiente. Comprueba su estado antes de continuar."); setDeleteLock(true); return; } } catch { /* Storage may be unavailable. */ }
    setPhase("confirm");
  }
  async function request<T>(method: "GET" | "DELETE", body?: object): Promise<T> {
    const response = await fetch(base, { method, signal: controller.current?.signal, credentials: "same-origin", cache: "no-store", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new DeleteError(typeof result?.error === "string" ? result.error : "No se pudo confirmar la eliminación.", response.status, typeof result?.code === "string" ? result.code : null);
    return result as T;
  }
  async function run(callback: () => Promise<void>) {
    if (working.current) return; working.current = true; setBusy(true); setError("");
    const abort = new AbortController(); controller.current = abort; const timeout = setTimeout(() => abort.abort(), 30000);
    try { await callback(); }
    catch (failure) {
      if (!alive.current) return;
      if (failure instanceof DeleteError && [401,403].includes(failure.status)) { setOpen(false); denied(failure.message, failure.status); return; }
      if (failure instanceof DeleteError && failure.status === 409) {
        remember(null); setPhase("blocked"); setQueried(false); setConfirmation(""); setDeleteLock(true);
        setError(failure.code === "DELETE_SEND_IN_PROGRESS" ? "Hay un envío iniciado o pendiente de confirmación. Espera su confirmación y actualiza antes de eliminar." : `${failure.message} Actualiza y revisa la conversación antes de continuar.`);
      } else { setPhase("uncertain"); setQueried(false); setDeleteLock(true); setError(`${failure instanceof Error && failure.name !== "AbortError" ? failure.message : "No llegó una confirmación del servidor."} Comprueba el estado de este mismo intento; todavía no se confirma la eliminación.`); }
    } finally { clearTimeout(timeout); controller.current = null; working.current = false; if (alive.current) setBusy(false); }
  }
  function remove(retry = false) {
    if (working.current || !canDelete || retry && (phase !== "uncertain" || !queried || !attempt.current) || !retry && (phase !== "confirm" || confirmation !== "ELIMINAR")) return;
    const current = retry ? attempt.current! : { requestId: crypto.randomUUID(), version: reviewedVersion.current };
    remember(current); setPhase("uncertain"); setQueried(false); setDeleteLock(true);
    void run(async () => {
      let result: { ok: boolean; deleted: boolean };
      try { result = await request("DELETE", { version: current.version, requestId: current.requestId, confirmation: "ELIMINAR" }); }
      catch (failure) { if (failure instanceof DeleteError && failure.status === 404) { remember(null); if (alive.current) { setDeleteLock(false); setOpen(false); denied("No se confirmó esta eliminación; la conversación ya no está disponible.", 404); } return; } throw failure; }
      if (result.ok !== true || result.deleted !== true) throw new Error("El servidor no confirmó el borrado.");
      if (!alive.current) return;
      remember(null); setDeleteLock(false); setOpen(false); deleted(id);
    });
  }
  function check() {
    void run(async () => {
      try {
        const result = await request<CrmDetail>("GET");
        if (!alive.current) return;
        if (result.conversation.id !== id || !result.permissions.canDelete) throw new DeleteError("Tu perfil ya no puede eliminar esta conversación.", 403, "FORBIDDEN");
        if (attempt.current) { setQueried(true); setNotice("La conversación sigue disponible. Puedes reintentar la misma solicitud de eliminación para confirmar su resultado."); }
        else { reviewedVersion.current = result.conversation.version; setPhase("confirm"); setQueried(false); setNotice("Conversación actualizada. Revisa el contenido y vuelve a confirmar si deseas eliminarlo."); setDeleteLock(false); checked(); }
      } catch (failure) {
        if (!alive.current) return;
        if (failure instanceof DeleteError && failure.status === 404 && attempt.current) { setQueried(true); setNotice("La conversación ya no está disponible. Reintenta la misma solicitud para confirmar si este intento realizó la eliminación."); return; }
        if (failure instanceof DeleteError && failure.status === 404) { setOpen(false); setDeleteLock(false); denied(failure.message, 404); return; }
        throw failure;
      }
    });
  }
  return <><Button variant="secondary" className={styles.deleteConversation} disabled={disabled || !canDelete} aria-label="Eliminar definitivamente el historial de esta conversación" onClick={launch}><DashboardIcon name="close" />Eliminar</Button>{open && <dialog ref={dialog} className={styles.deleteDialog} aria-labelledby="crm-delete-title" aria-describedby="crm-delete-effect" onCancel={event => { event.preventDefault(); if (!busy && phase === "confirm") { setOpen(false); setDeleteLock(false); } }}><div className={styles.deleteDialogBody}><h2 id="crm-delete-title">Eliminar definitivamente esta conversación</h2><dl><div><dt>Cliente</dt><dd>{detail.conversation.name}</dd></div><div><dt>Teléfono</dt><dd>{detail.conversation.phone || "No disponible"}</dd></div></dl><p id="crm-delete-effect">Se eliminarán de CONECTAMOS los mensajes, archivos y registros de gestión de este chat. Esta acción es irreversible. Las copias existentes en WhatsApp o en dispositivos externos no se eliminan.</p><p>Un mensaje nuevo de este contacto iniciará una conversación nueva, sin recuperar el historial eliminado.</p>{error && <p role="alert" className={styles.errorText}>{error}</p>}{notice && <p role="status" className={styles.setup}>{notice}</p>}{phase === "confirm" && <label>Escribe ELIMINAR para continuar<input value={confirmation} autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setConfirmation(event.target.value)} /></label>}<div className={styles.deleteDialogActions}><Button variant="secondary" disabled={busy || phase !== "confirm"} onClick={() => { setOpen(false); setDeleteLock(false); }}>Cancelar</Button>{phase === "confirm" ? <Button disabled={busy || !canDelete || confirmation !== "ELIMINAR"} onClick={() => remove()}>Eliminar definitivamente</Button> : <><Button variant="secondary" disabled={busy} onClick={check}>Comprobar estado</Button>{phase === "uncertain" && queried && attempt.current && <Button disabled={busy || !canDelete} onClick={() => remove(true)}>Reintentar misma eliminación</Button>}</>}</div>{busy && <p className={styles.muted} role="status">Comprobando la solicitud…</p>}</div></dialog>}</>;
}
