"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CrmCapturedPhoto, CrmPhotoLink, CrmPhotoTarget } from "@/lib/crm-photo-capture-types";
import { Button } from "./crm-ui";
import styles from "./photo-capture.module.css";

const captureEndpoint = "/api/crm/photo-capture";
const time = new Intl.DateTimeFormat("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
const noPhotos: CrmCapturedPhoto[] = [];
type PhotoSession = { ticket: CrmPhotoLink; attached: Set<string> };
export type PhotoSessions = Map<string, PhotoSession>;

async function captureJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.error || "No se pudo abrir la cámara del CRM.");
  return value;
}

export default function PhotoCapture({ kind, targetId, sessions, disabled, onUse, onRecovery }: CrmPhotoTarget & {
  sessions: PhotoSessions; disabled: boolean; onUse: (photo: File) => string | null; onRecovery?:()=>void;
}) {
  const key = `${kind}:${targetId}`;
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef(new Set<AbortController>()), currentPhotoRequest = useRef(false), currentQrRequest = useRef(false);
  const latest = useRef({ disabled, onUse }), focusAfterClose = useRef(false);
  latest.current = { disabled, onUse };
  const [open, setOpen] = useState(false), [session, setSession] = useState(() => sessions.get(key));
  const [received, setReceived] = useState<{ captureId: string; photos: CrmCapturedPhoto[] }>();
  const [previous, setPrevious] = useState<CrmCapturedPhoto[] | null>(null);
  const [loading, setLoading] = useState(false), [useId, setUseId] = useState<string | null>(null);
  const [failedPhoto, setFailedPhoto] = useState<CrmCapturedPhoto | null>(null), [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const ticket = session?.ticket;
  const photos = received && received.captureId === ticket?.captureId ? received.photos : noPhotos;
  const previousPhotos = previous?.filter(photo => !session?.attached.has(photo.id) && !photos.some(current => current.id === photo.id));

  const run = useCallback(async <T,>(action: (signal: AbortSignal) => Promise<T>) => {
    const controller = new AbortController(), controllers = pending.current;
    controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try { return await action(controller.signal); }
    finally { clearTimeout(timeout); controllers.delete(controller); }
  }, []);

  const readPhotos = useCallback((signal: AbortSignal, captureId?: string) => {
    const query = new URLSearchParams({ kind, targetId });
    if (captureId) query.set("captureId", captureId);
    return captureJson<{ photos: CrmCapturedPhoto[] }>(`${captureEndpoint}?${query}`, { signal });
  }, [kind, targetId]);

  useEffect(() => {
    const controllers = pending.current;
    return () => controllers.forEach(controller => controller.abort());
  }, []);

  useEffect(() => {
    if (!ticket) return;
    let active = true, reading = false;
    const poll = async () => {
      if (reading || document.visibilityState !== "visible") return;
      reading = true;
      try {
        await run(async signal => {
          const result = await readPhotos(signal, ticket.captureId);
          if (active && !signal.aborted) { setReceived({ captureId: ticket.captureId, photos: result.photos }); setPollError(""); }
        });
      } catch (failure) {
        if (active && !(failure instanceof DOMException && failure.name === "AbortError")) {
          setReceived(undefined);
          setPollError(failure instanceof Error ? failure.message : "No se pudieron consultar las fotos.");
        }
      } finally { reading = false; }
    };
    const pollWhileValid = () => {
      if (Date.now() <= Date.parse(ticket.uploadUntil) + 15_000) void poll();
      else clearInterval(timer);
    };
    const timer = setInterval(pollWhileValid, 2_000);
    void poll();
    document.addEventListener("visibilitychange", poll);
    return () => { active = false; clearInterval(timer); document.removeEventListener("visibilitychange", poll); };
  }, [readPhotos, run, ticket]);

  const createQr = async () => {
    if (latest.current.disabled || currentQrRequest.current) return;
    currentQrRequest.current = true;
    setLoading(true); setError(""); setPollError("");
    try {
      await run(async signal => {
        const result = await captureJson<CrmPhotoLink>(captureEndpoint, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, targetId }), signal,
        });
        if (signal.aborted) return;
        if (!result.qrImage?.startsWith("data:image/png;base64,") || !result.captureId) throw new Error("El CRM no confirmó el código QR. Genera otro para continuar.");
        const next = { ticket: result, attached: session?.attached ?? new Set<string>() };
        sessions.set(key, next); setSession(next); setReceived(undefined); setPrevious(null); setFailedPhoto(null);
      });
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(failure instanceof Error ? failure.message : "No se pudo generar el código QR.");
    } finally { currentQrRequest.current = false; setLoading(false); }
  };

  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal(); }, [open]);

  const attachPhoto = useCallback(async (photo: CrmCapturedPhoto) => {
    if (!session || latest.current.disabled || currentQrRequest.current || currentPhotoRequest.current || session.attached.has(photo.id)) return;
    currentPhotoRequest.current = true;
    setUseId(photo.id); setError("");
    try {
      await run(async signal => {
        const response = await fetch(`${captureEndpoint}/attachments/${encodeURIComponent(photo.id)}`, { signal, credentials: "same-origin", cache: "no-store" });
        if (!response.ok || response.headers.get("content-type") !== photo.mimeType) throw new Error("La foto ya no está disponible.");
        const blob = await response.blob();
        if (signal.aborted || latest.current.disabled || sessions.get(key) !== session) return;
        const extension = photo.mimeType === "image/png" ? "png" : "jpg";
        const rejected = latest.current.onUse(new File([blob], `foto-crm.${extension}`, { type: photo.mimeType }));
        if (rejected) throw new Error(rejected);
        session.attached.add(photo.id);
        setFailedPhoto(null);
        if (dialog.current?.open) { focusAfterClose.current = true; dialog.current.close(); }
      });
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) {
        setFailedPhoto(photo);
        setError(failure instanceof Error ? failure.message : "No se pudo adjuntar la foto.");
      }
    } finally { currentPhotoRequest.current = false; setUseId(null); }
  }, [key, run, session, sessions]);

  useEffect(() => {
    if (disabled || loading || useId || failedPhoto || !session) return;
    const next = [...photos].reverse().find(photo => !session.attached.has(photo.id));
    if (next) {
      const timer = setTimeout(() => void attachPhoto(next), 0);
      return () => clearTimeout(timer);
    }
  }, [attachPhoto, disabled, failedPhoto, loading, photos, session, useId]);

  async function readPrevious() {
    try {
      await run(async signal => {
        const result = await readPhotos(signal);
        if (!signal.aborted && sessions.get(key) === session) setPrevious(result.photos);
      });
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(failure instanceof Error ? failure.message : "No se pudieron recuperar las fotos.");
    }
  }

  useEffect(()=>{if(failedPhoto&&!open&&!disabled)onRecovery?.();},[failedPhoto,open,disabled,onRecovery]);

  return <>
    <button ref={trigger} type="button" className={styles.trigger} disabled={disabled} onClick={() => { setOpen(true); if (!ticket || Date.parse(ticket.uploadUntil) <= Date.now()) void createQr(); }}>Fotos por QR</button>
    {!open && failedPhoto && !disabled && <><span className={styles.error} role="alert">{error}</span><Button variant="secondary" disabled={Boolean(useId)} onClick={() => void attachPhoto(failedPhoto)}>Reintentar foto</Button></>}
    <dialog ref={dialog} className={styles.dialog} aria-label="Fotos por QR" onClose={() => {
      setOpen(false);
      if (focusAfterClose.current) trigger.current?.form?.querySelector("textarea")?.focus();
      else trigger.current?.focus();
      focusAfterClose.current = false;
    }}>
      <header><h2>Fotos por QR</h2><Button variant="ghost" onClick={() => dialog.current?.close()}>Cerrar</Button></header>
      <p>Escanea el código y toma la foto. Quedará lista en este chat.</p>
      {(error || pollError) && <p className={styles.error} role="alert">{error || pollError}</p>}
      {failedPhoto && <Button variant="secondary" disabled={disabled || Boolean(useId)} onClick={() => void attachPhoto(failedPhoto)}>Reintentar foto</Button>}
      {useId && <p role="status">Adjuntando la foto al borrador…</p>}
      {ticket && Date.parse(ticket.uploadUntil) > Date.now() && <div className={styles.code}>
        <Image src={ticket.qrImage} alt="Código QR para tomar fotos desde un celular" width={240} height={240} unoptimized />
        <span>Vence a las {time.format(new Date(ticket.uploadUntil))}</span>
      </div>}
      <Button variant="secondary" disabled={disabled || loading || Boolean(useId)} onClick={() => void createQr()}>{loading ? "Generando QR…" : "Generar otro QR"}</Button>
      {session && <section aria-label="Fotos anteriores" className={styles.photos}>
        {previousPhotos === undefined ? <Button variant="ghost" disabled={loading} onClick={() => void readPrevious()}>Buscar fotos anteriores</Button> : <>
          <h3>Fotos anteriores</h3>
          {!previousPhotos.length ? <p>Sin fotos anteriores para recuperar.</p> : <ul>{previousPhotos.map(photo => <li key={photo.id}>
            <span>Foto de las {time.format(new Date(photo.createdAt))}</span>
            <Button variant="secondary" disabled={disabled || loading || Boolean(useId)} onClick={() => void attachPhoto(photo)}>Recuperar</Button>
          </li>)}</ul>}
        </>}
      </section>}
    </dialog>
  </>;
}
