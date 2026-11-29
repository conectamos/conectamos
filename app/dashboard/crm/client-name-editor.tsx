"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CrmConversation, CrmMutation } from "@/lib/crm-types";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

type Props = {
  conversation: CrmConversation;
  canManage: boolean;
  busy: boolean;
  mutate: (input: Omit<CrmMutation, "requestId" | "version">) => Promise<boolean>;
};

export default function ClientNameEditor({ conversation, canManage, busy, mutate }: Props) {
  const [editing, setEditing] = useState(false), [name, setName] = useState(conversation.name);
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const alive = useRef(true), lock = useRef(false);
  const latest = useRef({ id: conversation.id, canManage, busy });
  latest.current = { id: conversation.id, canManage, busy };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const disabled = busy || pending;

  async function save(next: string | null) {
    const current = latest.current;
    if (!alive.current || lock.current || current.busy || !current.canManage || current.id !== conversation.id) return;
    if (next !== null && (!next.trim() || next.trim().length > 160)) { setError("Escribe un nombre de entre 1 y 160 caracteres."); return; }
    lock.current = true; setPending(true); setError("");
    try {
      const confirmed = await mutate({ action: "rename", name: next === null ? null : next.trim() });
      if (!alive.current || latest.current.id !== current.id) return;
      if (confirmed) setEditing(false);
      else setError("No se confirmó el nombre. Revisa el aviso de la conversación y vuelve a intentarlo.");
    } catch { if (alive.current && latest.current.id === current.id) setError("No se pudo guardar el nombre. Conservamos tu edición para reintentar."); }
    finally { lock.current = false; if (alive.current && latest.current.id === current.id) setPending(false); }
  }
  function submit(event: FormEvent) { event.preventDefault(); void save(name); }
  if (!canManage) return null;

  return <div className={styles.clientNameEditor}>
    {editing ? <form onSubmit={submit} aria-label="Editar nombre del cliente" aria-busy={disabled}>
      <label htmlFor="crm-client-name">Nombre del cliente<input id="crm-client-name" name="clientName" type="text" value={name} maxLength={160} required disabled={disabled} aria-describedby={`crm-client-name-help${error ? " crm-client-name-error" : ""}`} aria-invalid={Boolean(error)} onChange={event => { if (!lock.current && !latest.current.busy) { setName(event.target.value); setError(""); } }} /></label>
      <div className={styles.clientNameActions}><Button type="submit" disabled={disabled || !name.trim() || name.trim().length > 160}>{pending ? "Guardando…" : "Guardar nombre"}</Button><Button variant="ghost" disabled={disabled} onClick={() => { if (!lock.current && !latest.current.busy) { setEditing(false); setError(""); } }}>Cancelar</Button></div>
    </form> : <Button variant="secondary" disabled={disabled} onClick={() => { if (!lock.current && latest.current.canManage && !latest.current.busy) { setName(conversation.name); setError(""); setEditing(true); } }}>Editar nombre</Button>}
    {conversation.customName != null && <Button variant="ghost" disabled={disabled} onClick={() => void save(null)}>Usar nombre de WhatsApp</Button>}
    <p id="crm-client-name-help" className={styles.muted}>El nombre se guarda sólo en el CRM; no cambia el perfil de WhatsApp ni el teléfono.</p>
    {error && <p id="crm-client-name-error" className={styles.errorText} role="alert">{error}</p>}
  </div>;
}
