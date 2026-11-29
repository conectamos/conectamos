"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CrmConversation, CrmInbox, CrmMutation } from "@/lib/crm-types";
import DashboardIcon from "../_components/dashboard-icon";
import { Button } from "./crm-ui";
import styles from "./crm.module.css";

type Props = {
  conversation: CrmConversation;
  options: CrmInbox["tagOptions"];
  optionsError: string | null;
  loading: boolean;
  canManage: boolean;
  busy: boolean;
  retry: () => void;
  mutate: (input: Omit<CrmMutation, "requestId" | "version">) => Promise<boolean>;
};

export default function FinancialTags({ conversation, options, optionsError, loading, canManage, busy, retry, mutate }: Props) {
  const [selected, setSelected] = useState(""), [pending, setPending] = useState(false), [error, setError] = useState("");
  const alive = useRef(true), lock = useRef(false);
  const latest = useRef({ conversation, options, optionsError, loading, canManage, busy });
  latest.current = { conversation, options, optionsError, loading, canManage, busy };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const names = new Set<string>();
  const choices = optionsError ? [] : options.filter(option => { if (names.has(option.name)) return false; names.add(option.name); return true; });
  const choice = choices.find(option => String(option.id) === selected && !conversation.tags.includes(option.name));
  const disabled = busy || pending || !canManage;
  const catalogDisabled = disabled || loading || Boolean(optionsError) || !choices.length || conversation.tags.length >= 15;

  async function save(tags: string[]) {
    const current = latest.current;
    if (!alive.current || lock.current || current.busy || !current.canManage || current.conversation.id !== conversation.id) return;
    lock.current = true; setPending(true); setError("");
    try {
      const confirmed = await mutate({ action: "tags", tags });
      if (!alive.current || latest.current.conversation.id !== current.conversation.id) return;
      if (confirmed) setSelected("");
      else setError("No se confirmó el cambio de etiquetas. Revisa el aviso de la conversación y vuelve a intentarlo.");
    } catch { if (alive.current && latest.current.conversation.id === current.conversation.id) setError("No se pudieron guardar las etiquetas. Puedes reintentar."); }
    finally { lock.current = false; if (alive.current && latest.current.conversation.id === current.conversation.id) setPending(false); }
  }
  function add(event: FormEvent) {
    event.preventDefault();
    const current = latest.current;
    if (current.loading || current.optionsError || !current.canManage || current.busy || lock.current) return;
    const option = current.options.find(item => String(item.id) === selected);
    if (!option || current.conversation.tags.includes(option.name) || current.conversation.tags.length >= 15) return;
    void save([...current.conversation.tags, option.name]);
  }
  function remove(tag: string) {
    const tags = latest.current.conversation.tags;
    if (tags.includes(tag)) void save(tags.filter(item => item !== tag));
  }

  return <section>
    <h3><DashboardIcon name="tag" />Etiquetas</h3>
    <div className={styles.tags}>{conversation.tags.length ? conversation.tags.map(tag => <span key={tag}><span className={styles.tagName}>{tag}</span><button type="button" aria-label={`Quitar etiqueta ${tag}`} disabled={disabled} onClick={() => remove(tag)}>×</button></span>) : <p className={styles.muted}>Sin etiquetas</p>}</div>
    {canManage && <>
      <form onSubmit={add} aria-label="Añadir etiqueta de financiera" aria-busy={pending || loading}>
        <label htmlFor="crm-financial-tag">Financiera<select id="crm-financial-tag" value={choice ? selected : ""} disabled={catalogDisabled} aria-describedby="crm-financial-tag-help" onChange={event => { if (!lock.current && latest.current.canManage && !latest.current.busy) { setSelected(event.target.value); setError(""); } }}>
          <option value="">Selecciona una financiera</option>
          {choices.map(option => <option key={option.id} value={option.id} disabled={conversation.tags.includes(option.name)}>{option.name}{conversation.tags.includes(option.name) ? " · ya añadida" : ""}</option>)}
        </select></label>
        <Button type="submit" variant="secondary" disabled={catalogDisabled || !choice}>{pending ? "Guardando…" : "Añadir etiqueta"}</Button>
      </form>
      <p id="crm-financial-tag-help" className={styles.muted}>Selecciona una financiera del catálogo disponible.</p>
      {loading ? <p role="status" className={styles.muted}>Cargando financieras…</p> : optionsError ? <div className={styles.tagCatalogError}><p role="alert" className={styles.errorText}>{optionsError}</p><Button variant="secondary" disabled={disabled} onClick={retry}>Reintentar catálogo</Button></div> : !choices.length ? <p role="status" className={styles.muted}>El catálogo no tiene financieras disponibles.</p> : conversation.tags.length >= 15 ? <p role="status" className={styles.muted}>Se permiten hasta 15 etiquetas. Quita una para añadir otra.</p> : null}
    </>}
    {error && <p role="alert" className={styles.errorText}>{error}</p>}
  </section>;
}
