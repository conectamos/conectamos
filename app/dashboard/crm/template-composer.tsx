"use client";

// Reuses the FINSERPAY approved-template review and durable outbox pattern.
// Its financial candidates, template names and account bindings are excluded.
import { useEffect, useRef, useState } from "react";
import type { CrmDetail, CrmMessage } from "@/lib/crm-types";
import { renderCrmTemplatePreview, type CrmTemplateCatalogue, type CrmTemplateIntent } from "@/lib/crm-template-types";
import { Button } from "./crm-ui";
import DashboardIcon from "../_components/dashboard-icon";
import styles from "./crm.module.css";

const accepted = new Set(["accepted", "sent", "delivered", "read"]);
type Outcome = "missing" | "pending" | "failed" | null;
type SendResult = { message: CrmMessage | null; uncertain?: boolean; canResume?: boolean; canCancel?: boolean };
export default function TemplateComposer({ actorKey, detail, disabled, sent, denied, busyChanged }: { actorKey: string; detail: CrmDetail; disabled: boolean; sent: () => void; denied: (message: string) => void; busyChanged: (busy: boolean) => void }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [catalogue, setCatalogue] = useState<CrmTemplateCatalogue | null>(null);
  const [selected, setSelected] = useState(""), [parameters, setParameters] = useState<Record<string, string>>({}), [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [pending, setPending] = useState<string | null>(null), [outcome, setOutcome] = useState<Outcome>(null);
  const [recovery, setRecovery] = useState({ canResume: false, canCancel: false });
  const dialog = useRef<HTMLDialogElement>(null), working = useRef(false), alive = useRef(true), controller = useRef<AbortController | null>(null), intent = useRef<CrmTemplateIntent | null>(null);
  const storageKey = `conectamos-crm-template:${actorKey}:${detail.conversation.id}`;
  const base = `/api/crm/${encodeURIComponent(detail.conversation.id)}`;
  const template = catalogue?.templates.find(item => item.key === selected);
  const effectiveParameters = { ...parameters, ...Object.fromEntries(template?.parameters.filter(item => item.autoFill === "advisor").map(item => [item.key, item.value || ""]) || []) };
  const preview = template ? renderCrmTemplatePreview(template, effectiveParameters) : "";
  const valid = template?.available && catalogue?.canSend && confirmed && !pending && template.parameters.every(item => effectiveParameters[item.key]?.trim() && effectiveParameters[item.key].length <= item.maxLength);
  useEffect(() => { alive.current = true; return () => { alive.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => { if (!open || !dialog.current) return; const element = dialog.current, focus = document.activeElement instanceof HTMLElement ? document.activeElement : null; element.showModal(); return () => { if (element.open) element.close(); if (focus?.isConnected) focus.focus(); }; }, [open]);
  async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(url, { ...init, signal: controller.current?.signal, cache: "no-store", credentials: "same-origin", headers: { ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}) } });
    const result = await response.json().catch(() => null);
    if (!response.ok) { if ([401,403,404].includes(response.status)) { setOpen(false); denied(result?.error || "La conversación ya no está disponible."); } throw new Error(result?.error || "No se pudo completar la solicitud de plantilla."); }
    return result as T;
  }
  async function run(callback: () => Promise<void>) {
    if (working.current) return; working.current = true; setBusy(true); setError(""); busyChanged(true);
    const abort = new AbortController(); controller.current = abort; const timeout = setTimeout(() => abort.abort(), 60000);
    try { await callback(); }
    catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : "No se pudo completar el envío."); }
    finally { clearTimeout(timeout); controller.current = null; working.current = false; if (alive.current) setBusy(false); busyChanged(false); }
  }
  function remember(id: string | null) { setPending(id); try { if (id) sessionStorage.setItem(storageKey, id); else sessionStorage.removeItem(storageKey); } catch { /* The current attempt remains recoverable in memory. */ } }
  function result(response: SendResult) {
    if (!alive.current) return;
    const { message } = response;
    setRecovery({ canResume: response.canResume === true, canCancel: response.canCancel === true });
    if (message && !response.uncertain && accepted.has(message.deliveryStatus)) { remember(null); intent.current = null; setOutcome(null); setNotice("WhatsApp aceptó la plantilla. La entrega se actualizará en la conversación."); setConfirmed(false); sent(); }
    else { setOutcome(!message ? "missing" : message.deliveryStatus === "failed" ? "failed" : "pending"); setNotice(!message ? "Aún no hay registro de este intento. Consulta de nuevo o cancélalo antes de crear otro." : message.deliveryStatus === "failed" ? message.deliveryError || "La plantilla no se envió." : "El envío sigue pendiente de confirmación."); }
  }
  function launch() {
    setOpen(true); setNotice(""); setConfirmed(false);
    void run(async () => {
      const next = await request<CrmTemplateCatalogue>(`${base}/templates`); if (!alive.current) return; setCatalogue(next);
      let saved: string | null = null; try { saved = sessionStorage.getItem(storageKey); } catch { /* Storage may be unavailable. */ }
      if (saved && /^[0-9a-f-]{36}$/i.test(saved)) { setPending(saved); result(await request<SendResult>(`${base}/messages?requestId=${encodeURIComponent(saved)}`)); }
    });
  }
  function send(retry = false) {
    if (!retry && (!valid || !template || !catalogue)) return;
    if (retry && !intent.current) return;
    const attempt = retry ? intent.current! : { requestId: crypto.randomUUID(), version: catalogue!.conversationVersion, templateKey: template!.key, revision: template!.revision, parameters: Object.fromEntries(template!.parameters.filter(item => !item.autoFill).map(item => [item.key, parameters[item.key] || ""])), confirmed: true as const };
    void run(async () => { intent.current = attempt; remember(attempt.requestId); setOutcome("pending"); setRecovery({ canResume: false, canCancel: false }); result(await request<SendResult>(`${base}/templates`, { method: "POST", body: JSON.stringify(attempt) })); });
  }
  function resolve(action: "query" | "resume" | "cancel") {
    if (!pending || action === "resume" && !recovery.canResume || action === "cancel" && !recovery.canCancel) return;
    void run(async () => {
      if (action !== "query") setRecovery({ canResume: false, canCancel: false });
      if (action === "cancel") { const response = await request<{ cancelled?: boolean; ok?: boolean }>(`${base}/messages`, { method: "DELETE", body: JSON.stringify({ requestId: pending }) }); if (response.cancelled !== true && response.ok !== true) throw new Error("No se confirmó la cancelación."); remember(null); intent.current = null; setOutcome(null); setNotice("Intento cancelado."); sent(); }
      else result(await request<SendResult>(action === "resume" ? `${base}/messages` : `${base}/messages?requestId=${encodeURIComponent(pending)}`, action === "resume" ? { method: "POST", body: JSON.stringify({ action: "resume", requestId: pending }) } : {}));
    });
  }
  return <><Button variant="secondary" disabled={disabled || !detail.permissions.manage || detail.conversation.status === "closed"} onClick={launch}><DashboardIcon name="document" />Plantilla aprobada</Button>{open && <dialog ref={dialog} className={styles.templateDialog} aria-labelledby="crm-template-heading" onCancel={event => { event.preventDefault(); if (!busy) setOpen(false); }}><header><div><h2 id="crm-template-heading">Enviar plantilla de WhatsApp</h2><p>Para {detail.conversation.name} · {detail.conversation.phone || "Contacto del canal"}</p></div><Button variant="ghost" disabled={busy} aria-label="Cerrar plantillas" onClick={() => setOpen(false)}><DashboardIcon name="close" /></Button></header><div className={styles.templateBody}>{error && <p role="alert" className={styles.errorText}>{error}</p>}{notice && <p role="status" className={styles.setup}>{notice}</p>}{busy && !catalogue && <p role="status">Consultando las plantillas del canal…</p>}{catalogue && <><p className={styles.muted}>{catalogue.reason || "Elige una plantilla aprobada para este canal. Se puede utilizar fuera de la ventana de respuesta."}</p><label>Plantilla aprobada<select value={selected} disabled={busy || Boolean(pending)} onChange={event => { setSelected(event.target.value); setParameters({}); setConfirmed(false); }}><option value="">Seleccionar plantilla</option>{catalogue.templates.map(item => <option key={item.key} value={item.key}>{item.name} · {item.language}{!item.available ? " · no disponible" : ""}</option>)}</select></label>{!catalogue.templates.length && <p className={styles.muted}>No hay plantillas disponibles en la configuración actual de CONECTAMOS.</p>}{template && <>{!template.available && <p className={styles.setup}>{template.reason || "La plantilla no está disponible."}</p>}{template.parameters.map(item => <label key={item.key}>{item.label}<input value={effectiveParameters[item.key] || ""} readOnly={item.autoFill === "advisor"} aria-describedby={item.autoFill === "advisor" ? `crm-template-param-${item.key}` : undefined} maxLength={item.maxLength} disabled={busy || Boolean(pending)} onChange={event => { if (item.autoFill) return; setParameters(current => ({ ...current, [item.key]: event.target.value })); setConfirmed(false); }} />{item.autoFill === "advisor" && <small id={`crm-template-param-${item.key}`} className={styles.muted}>Se completa con el nombre del asesor de esta sesión.</small>}</label>)}<h3>Vista previa del mensaje</h3><pre className={styles.templatePreview}>{preview}</pre><label className={styles.templateConfirm}><input type="checkbox" checked={confirmed} disabled={busy || Boolean(pending)} onChange={event => setConfirmed(event.target.checked)} />Revisé el destinatario y el contenido de esta plantilla.</label></>}</>}{pending ? <div className={styles.recovery}><Button variant="secondary" disabled={busy} onClick={() => resolve("query")}>Consultar envío</Button>{recovery.canResume && <Button variant="secondary" disabled={busy} onClick={() => resolve("resume")}>Continuar envío</Button>}{recovery.canCancel && <Button variant="ghost" disabled={busy} onClick={() => resolve("cancel")}>Cancelar intento</Button>}{outcome === "missing" && intent.current && <Button variant="secondary" disabled={busy} onClick={() => send(true)}>Reintentar mismo envío</Button>}{outcome === "failed" && <Button variant="ghost" disabled={busy} onClick={() => { remember(null); intent.current = null; setOutcome(null); setConfirmed(false); }}>Revisar plantilla</Button>}</div> : <Button disabled={busy || !valid} onClick={() => send()}>Enviar plantilla</Button>}</div></dialog>}</>;
}
