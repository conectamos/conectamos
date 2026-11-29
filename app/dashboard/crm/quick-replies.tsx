"use client";

// Adapted from FINSERPAY's approved quick reply management.
import { useRef, useState, type FormEvent } from "react";
import type { CrmQuickReply } from "@/lib/crm-types";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

export default function QuickReplies({ items, disabled, saved, denied }: { items: CrmQuickReply[]; disabled: boolean; saved: () => void; denied: (message: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null), [title, setTitle] = useState(""), [text, setText] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const intent = useRef<{ payload: string; requestId: string } | null>(null), working = useRef(false);
  async function request(method: "POST" | "DELETE", input: Record<string, unknown>) {
    if (disabled || working.current) return false;
    const payload = JSON.stringify({ method, ...input });
    if (intent.current?.payload !== payload) intent.current = { payload, requestId: crypto.randomUUID() };
    working.current = true; setBusy(true); setError("");
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch("/api/crm/quick-replies", { method, cache: "no-store", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, requestId: intent.current.requestId }), signal: controller.signal });
      const data = await response.json().catch(() => null);
      if (!response.ok) { if ([401, 403].includes(response.status)) denied(data?.error || "Tu perfil ya no tiene acceso."); throw new Error(data?.error || "No se pudo guardar la respuesta rápida."); }
      intent.current = null; saved(); return true;
    } catch (failure) { setError(failure instanceof Error ? failure.message : "No se pudo completar la solicitud."); return false; }
    finally { clearTimeout(timeout); working.current = false; setBusy(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await request("POST", { ...(editing ? { id: editing } : {}), title: title.trim(), text: text.trim() })) { setEditing(null); setTitle(""); setText(""); }
  }
  return <section className={styles.quickRepliesPanel} aria-labelledby="crm-quick-replies"><div className={styles.sectionTitle}><h2 id="crm-quick-replies">Respuestas rápidas</h2><p>El equipo podrá insertar estos textos en sus conversaciones antes de enviarlos.</p></div>{error && <p className={styles.errorText} role="alert">{error}</p>}<div className={styles.replyManagement}><div>{!items.length && <p className={styles.muted}>Todavía no hay respuestas rápidas guardadas.</p>}{items.map(item => <article className={styles.savedReply} key={item.id}><h3>{item.title}</h3><p>{item.text}</p><small>{item.approvedBy}</small><div className={styles.rowActions}><Button variant="secondary" disabled={busy || disabled} onClick={() => { setEditing(item.id); setTitle(item.title); setText(item.text); intent.current = null; }}>Editar</Button><Button variant="ghost" disabled={busy || disabled} onClick={() => void request("DELETE", { id: item.id })}>Archivar</Button></div></article>)}</div><form className={styles.replyForm} onSubmit={submit}><h3>{editing ? "Editar respuesta" : "Crear respuesta"}</h3><label>Título<input value={title} required maxLength={100} disabled={busy || disabled} onChange={event => setTitle(event.target.value)} /></label><label>Texto de la respuesta<textarea value={text} required rows={5} maxLength={4096} aria-describedby="crm-quick-reply-variable" disabled={busy || disabled} onChange={event => setText(event.target.value)} /></label><p id="crm-quick-reply-variable" className={styles.muted}>Usa {"{nombre_asesor}"} para insertar el nombre del asesor que utilice esta respuesta.</p><Button variant="ghost" disabled={busy || disabled || text.length + "{nombre_asesor}".length > 4096} onClick={() => { if (!working.current && !disabled) setText(current => `${current}{nombre_asesor}`); }}>Insertar nombre del asesor</Button><div className={styles.rowActions}><Button type="submit" disabled={busy || disabled || !title.trim() || !text.trim()}>{busy ? "Guardando…" : "Guardar respuesta"}</Button>{editing && <Button variant="ghost" disabled={busy} onClick={() => { setEditing(null); setTitle(""); setText(""); intent.current = null; }}>Cancelar edición</Button>}</div></form></div></section>;
}
