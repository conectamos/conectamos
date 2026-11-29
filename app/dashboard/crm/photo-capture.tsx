"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CrmCapturedPhoto, CrmPhotoLink, CrmPhotoTarget } from "@/lib/crm-photo-capture-types";
import { Button } from "./crm-ui";
import styles from "./photo-capture.module.css";

const captureEndpoint = "/api/crm/photo-capture";
const time = new Intl.DateTimeFormat("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });

async function captureJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.error || "No se pudo abrir la cámara del CRM.");
  return value;
}

export default function PhotoCapture({ kind, targetId, disabled, onUse }: CrmPhotoTarget & {
  disabled: boolean; onUse: (photo: File) => string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef(new Set<AbortController>()), currentPhotoRequest = useRef(false), currentQrRequest = useRef(false);
  const reading = useRef(false), usable = useRef(!disabled);
  usable.current = !disabled;
  const [open, setOpen] = useState(false), [ticket, setTicket] = useState<CrmPhotoLink | null>(null);
  const [photos, setPhotos] = useState<CrmCapturedPhoto[]>([]), [loading, setLoading] = useState(false);
  const [useId, setUseId] = useState<string | null>(null), [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const run = useCallback(async <T,>(action: (signal: AbortSignal) => Promise<T>) => {
    const controller = new AbortController(), controllers = pending.current;
    controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try { return await action(controller.signal); }
    finally { clearTimeout(timeout); controllers.delete(controller); }
  }, []);

  const refresh = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    try {
      await run(async signal => {
        const query = new URLSearchParams({ kind, targetId });
        const result = await captureJson<{ photos: CrmCapturedPhoto[] }>(`${captureEndpoint}?${query}`, { signal });
        if (!signal.aborted) setPhotos(result.photos);
      });
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) {
        setPhotos([]);
        setError(failure instanceof Error ? failure.message : "No se pudieron consultar las fotos.");
      }
    } finally { reading.current = false; }
  }, [kind, run, targetId]);

  const createQr = async () => {
    if (!usable.current || currentQrRequest.current) return;
    currentQrRequest.current = true;
    setLoading(true); setError(""); setNotice("");
    try {
      await run(async signal => {
        const result = await captureJson<CrmPhotoLink>(captureEndpoint, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, targetId }), signal,
        });
        if (!signal.aborted && result.qrImage.startsWith("data:image/png;base64,")) setTicket(result);
      });
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(failure instanceof Error ? failure.message : "No se pudo generar el código QR.");
    } finally { currentQrRequest.current = false; setLoading(false); }
  };

  useEffect(() => {
    if (!open) return;
    const modal = dialog.current, controllers = pending.current;
    modal?.showModal();
    const poll = () => { if (document.visibilityState === "visible") void refresh(); };
    const timer = setInterval(poll, 2_000);
    poll();
    document.addEventListener("visibilitychange", poll);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", poll); controllers.forEach(controller => controller.abort()); };
  }, [open, refresh]);

  async function attachPhoto(photo: CrmCapturedPhoto) {
    if (!usable.current || currentPhotoRequest.current) return;
    currentPhotoRequest.current = true;
    setUseId(photo.id); setError(""); setNotice("");
    try {
      await run(async signal => {
        const response = await fetch(`${captureEndpoint}/attachments/${encodeURIComponent(photo.id)}`, { signal, credentials: "same-origin", cache: "no-store" });
        if (!response.ok || response.headers.get("content-type") !== photo.mimeType) throw new Error("La foto ya no está disponible.");
        const blob = await response.blob();
        if (signal.aborted || !usable.current) return;
        const extension = photo.mimeType === "image/png" ? "png" : "jpg";
        const rejected = onUse(new File([blob], `foto-crm.${extension}`, { type: photo.mimeType }));
        if (rejected) setError(rejected);
        else { setNotice("Foto adjunta al borrador."); dialog.current?.close(); }
      });
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(failure instanceof Error ? failure.message : "No se pudo adjuntar la foto.");
    } finally { currentPhotoRequest.current = false; setUseId(null); }
  }

  return <>
    <button ref={trigger} type="button" className={styles.trigger} disabled={disabled} onClick={() => { setOpen(true); if (!ticket || Date.parse(ticket.uploadUntil) <= Date.now()) void createQr(); }}>Fotos por QR</button>
    {notice && !open && <span className={styles.confirmed} role="status">{notice}</span>}
    <dialog ref={dialog} className={styles.dialog} aria-label="Fotos por QR" onClose={() => { setOpen(false); trigger.current?.focus(); }}>
      <header><h2>Fotos por QR</h2><Button variant="ghost" onClick={() => dialog.current?.close()}>Cerrar</Button></header>
      <p>Escanea el código con el celular, toma las fotos y elige cuál adjuntar.</p>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {ticket && Date.parse(ticket.uploadUntil) > Date.now() && <div className={styles.code}>
        <Image src={ticket.qrImage} alt="Código QR para tomar fotos desde un celular" width={240} height={240} unoptimized />
        <span>Vence a las {time.format(new Date(ticket.uploadUntil))}</span>
      </div>}
      <Button variant="secondary" disabled={disabled || loading} onClick={() => void createQr()}>{loading ? "Generando QR…" : "Generar otro QR"}</Button>
      <section aria-label="Fotos recibidas" className={styles.photos}>
        <h3>Fotos recibidas</h3>
        {!photos.length ? <p>Las fotos del celular aparecerán aquí.</p> : <ul>{photos.map((photo, index) => <li key={photo.id}>
          <span>Foto {photos.length - index} · {time.format(new Date(photo.createdAt))}</span>
          <Button variant="secondary" disabled={disabled || Boolean(useId)} onClick={() => void attachPhoto(photo)}>{useId === photo.id ? "Adjuntando…" : "Adjuntar"}</Button>
        </li>)}</ul>}
      </section>
    </dialog>
  </>;
}
