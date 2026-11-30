"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import { CRM_INTERNAL_SEARCH_MAX_LENGTH, type CrmInternalDetail } from "@/lib/crm-internal-types";
import { Button } from "../crm-ui";
import styles from "./internal-message-search.module.css";

const date = new Intl.DateTimeFormat("es-CO", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota",
});

function folded(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es-CO");
}

function snippet(text: string, phrase: string) {
  const match = folded(text).indexOf(folded(phrase));
  const start = Math.max(0, match - 36);
  const end = Math.max(start + 160, match + phrase.length + 36);
  return `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export default function InternalMessageSearch({ id, viewer, peer, visible, onSearch, onOpen }: {
  id: string;
  viewer: { id: number; name: string };
  peer: string;
  visible: boolean;
  onSearch: (term: string, before: string | null, signal: AbortSignal) => Promise<CrmInternalDetail>;
  onOpen: (id: string, signal: AbortSignal) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [detail, setDetail] = useState<CrmInternalDetail | null>(null);
  const [busy, setBusy] = useState<"search" | "more" | "open" | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController>(null);
  const term = query.trim();

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    return () => operation.current?.abort();
  }, []);

  useEffect(() => {
    if (!visible) operation.current?.abort();
  }, [visible]);

  async function runSearch(nextTerm: string, before: string | null) {
    if (operation.current || !folded(nextTerm).trim() || !visible) return;
    const request = new AbortController();
    operation.current = request;
    setBusy(before ? "more" : "search");
    setError("");
    if (!before) { setSubmitted(nextTerm); setDetail(null); }
    try {
      const page = await onSearch(nextTerm, before, request.signal);
      if (request.signal.aborted) return;
      setDetail(previous => before && previous
        ? { ...page, messages: [...previous.messages, ...page.messages] }
        : page);
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : "No pudimos buscar mensajes.");
    } finally {
      operation.current = null;
      setBusy(null);
    }
  }

  async function select(id: string) {
    if (operation.current || !visible) return;
    const request = new AbortController();
    operation.current = request;
    setBusy("open");
    setError("");
    try {
      await onOpen(id, request.signal);
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : "No pudimos abrir el mensaje.");
    } finally {
      operation.current = null;
      setBusy(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (input.current && folded(term).trim() && window.matchMedia("(pointer: coarse)").matches) input.current.blur();
    void runSearch(term, null);
  }

  return <section id={id} className={styles.panel} aria-label="Buscar mensajes">
    <form className={styles.form} role="search" aria-label="Buscar en esta conversación" onSubmit={submit}>
      <label className={styles.screenReaderOnly} htmlFor={`${id}-input`}>Buscar en esta conversación</label>
      <input ref={input} id={`${id}-input`} type="search" value={query} maxLength={CRM_INTERNAL_SEARCH_MAX_LENGTH}
        placeholder="Palabra o frase" enterKeyHint="search" autoComplete="off" onChange={event => setQuery(event.target.value)} />
      <Button type="submit" variant="secondary" disabled={!!busy || !folded(term).trim()}>Buscar</Button>
    </form>
    <div className={styles.results} aria-busy={!!busy}>
      {busy === "search" && <p className={styles.status} role="status">Buscando mensajes…</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {detail && !detail.messages.length && <p className={styles.status} role="status">No se encontraron mensajes para «{submitted}».</p>}
      {!!detail?.messages.length && <>
        <p className={styles.status} role="status">{detail.messages.length} {detail.messages.length === 1 ? "resultado" : "resultados"}{detail.nextCursor ? " mostrados" : ""}</p>
        <ol className={styles.list}>
          {detail.messages.map(message => {
            const attachment = message.attachment;
            return <li key={message.id}>
              <button type="button" className={styles.hit} disabled={!!busy} onClick={() => void select(message.id)}>
                <span className={styles.hitHeader}><strong>{message.senderId === viewer.id ? viewer.name : peer}</strong><time dateTime={message.createdAt}>{date.format(new Date(message.createdAt))}</time></span>
                {!!message.text && <span className={styles.snippet}>{snippet(message.text, submitted)}</span>}
                {attachment && <span className={styles.file}><DashboardIcon name="document" />{attachment.kind === "sticker" ? "Sticker" : attachment.name}</span>}
              </button>
            </li>;
          })}
        </ol>
        {busy === "open" && <p className={styles.status} role="status">Abriendo mensaje…</p>}
        {detail.nextCursor && <div className={styles.more}>
          <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void runSearch(submitted, detail.nextCursor)}>
            {busy === "more" ? "Buscando…" : "Mostrar más resultados"}
          </Button>
        </div>}
      </>}
    </div>
  </section>;
}
