"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./crm-ui";
import DashboardIcon from "../_components/dashboard-icon";
import styles from "./desktop-camera.module.css";
type Props = {
  conversationId: string;
  disabled: boolean;
  onUse: (file: File) => string | null;
};
type Photo = {
  file: File;
  url: string;
  conversationId: string;
};
type Phase = "idle" | "requesting" | "live" | "capturing" | "preview" | "error";

function cameraError(failure: unknown) {
  const name = failure instanceof Error ? failure.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Permite el acceso a la cámara en tu navegador e inténtalo de nuevo.";
  if (name === "NotFoundError" || name === "DevicesNotFoundError")
    return "No se encontró una cámara conectada a este computador.";
  if (name === "NotReadableError" || name === "TrackStartError")
    return "La cámara está siendo utilizada por otra aplicación o no pudo iniciarse.";
  return "No se pudo abrir la cámara. Revisa su conexión y vuelve a intentarlo.";
}

export default function DesktopCamera({ conversationId, disabled, onUse }: Props) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [ready, setReady] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const url = useRef<string | null>(null);
  const epoch = useRef(0);
  const opened = useRef(false);
  const alive = useRef(true);
  const busy = useRef(false);
  const focusMessage = useRef(false);
  const latest = useRef({ conversationId, disabled, onUse });
  latest.current = { conversationId, disabled, onUse };

  const release = useCallback(() => {
    const current = stream.current;
    stream.current = null;
    current?.getTracks().forEach(track => track.stop());
    if (video.current) {
      video.current.pause();
      video.current.srcObject = null;
    }
  }, []);
  const revoke = useCallback(() => {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
  }, []);
  const valid = (ticket: number, scope: string) =>
    alive.current && opened.current && !latest.current.disabled &&
    latest.current.conversationId === scope && epoch.current === ticket;
  const cancel = useCallback(() => {
    ++epoch.current;
    opened.current = false;
    busy.current = false;
    release();
    revoke();
    if (alive.current) {
      setPhoto(null);
      setReady(false);
      setPhase("idle");
      setError("");
    }
    if (dialog.current?.open)
      dialog.current.close();
  }, [release, revoke]);

  useEffect(() => {
    alive.current = true;
    const lifecycleEpoch = epoch;
    const currentDialog = dialog.current;
    return () => {
      alive.current = false;
      opened.current = false;
      ++lifecycleEpoch.current;
      busy.current = false;
      release();
      revoke();
      if (currentDialog?.open) currentDialog.close();
    };
  }, [conversationId, release, revoke]);

  useEffect(() => {
    if (!disabled)
      return;
    ++epoch.current;
    opened.current = false;
    busy.current = false;
    release();
    revoke();
    if (dialog.current?.open)
      dialog.current.close();
    const timer = setTimeout(() => {
      setPhoto(null);
      setReady(false);
      setPhase("idle");
      setError("");
    }, 0);
    return () => clearTimeout(timer);
  }, [disabled, release, revoke]);

  async function start() {
    if (latest.current.disabled || busy.current)
      return;
    opened.current = true;
    focusMessage.current = false;
    if (!dialog.current?.open)
      dialog.current?.showModal();
    const ticket = ++epoch.current;
    const scope = latest.current.conversationId;
    busy.current = true;
    release();
    revoke();
    setPhoto(null);
    setReady(false);
    setError("");
    setPhase("requesting");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      busy.current = false;
      setPhase("error");
      setError(!window.isSecureContext
        ? "La cámara necesita una conexión HTTPS o localhost. Abre el CRM desde su dirección segura."
        : "Este navegador no permite abrir la cámara. Puedes adjuntar una foto o usar Fotos por QR.");
      return;
    }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      if (!valid(ticket, scope)) {
        media.getTracks().forEach(track => track.stop());
        return;
      }
      stream.current = media;
      const element = video.current;
      if (!element)
        throw new Error("Camera preview unavailable");
      element.srcObject = media;
      await element.play();
      if (!valid(ticket, scope)) {
        if (stream.current === media)
          release();
        return;
      }
      setReady(element.readyState >= 2 && element.videoWidth > 0 && element.videoHeight > 0);
      setPhase("live");
    } catch (failure) {
      if (valid(ticket, scope)) {
        release();
        setPhase("error");
        setError(cameraError(failure));
      }
    } finally {
      if (epoch.current === ticket)
        busy.current = false;
    }
  }

  async function capture() {
    if (busy.current || latest.current.disabled || !opened.current || !stream.current)
      return;
    const element = video.current;
    if (!element || element.readyState < 2 || !element.videoWidth || !element.videoHeight) {
      setError("Espera a que la vista previa esté lista antes de tomar la foto.");
      return;
    }
    const ticket = epoch.current;
    const scope = latest.current.conversationId;
    busy.current = true;
    setError("");
    setPhase("capturing");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1920 / Math.max(element.videoWidth, element.videoHeight));
    canvas.width = Math.max(1, Math.round(element.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(element.videoHeight * scale));
    try {
      const context = canvas.getContext("2d");
      if (!context)
        throw new Error("No se pudo preparar la foto en este navegador.");
      context.drawImage(element, 0, 0, canvas.width, canvas.height);
      release();
      setReady(false);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.88));
      if (!valid(ticket, scope))
        return;
      if (!blob || blob.type !== "image/jpeg" || !blob.size)
        throw new Error("No se pudo preparar la foto. Vuelve a tomarla.");
      if (blob.size > 5 * 1024 * 1024)
        throw new Error("La foto supera 5 MB. Vuelve a tomarla con menor resolución.");
      const file = new File([blob], `foto-chat-${Date.now()}.jpg`, { type: "image/jpeg" });
      revoke();
      const preview = URL.createObjectURL(file);
      url.current = preview;
      setPhoto({ file, url: preview, conversationId: scope });
      setPhase("preview");
    } catch (failure) {
      if (valid(ticket, scope)) {
        release();
        setPhase("error");
        setError(failure instanceof Error ? failure.message : "No se pudo tomar la foto.");
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      if (epoch.current === ticket)
        busy.current = false;
    }
  }

  function usePhoto() {
    if (!photo || busy.current || latest.current.disabled || !opened.current || photo.conversationId !== latest.current.conversationId)
      return;
    try {
      const failure = latest.current.onUse(photo.file);
      if (failure) {
        setError(failure);
        return;
      }
      focusMessage.current = true;
      cancel();
    } catch {
      setError("No se pudo añadir la foto al borrador. Puedes intentarlo de nuevo.");
    }
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        disabled={disabled}
        onClick={() => void start()}
      >
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 5 10 3h4l2 2h4a1 1 0 0 1 1 1v14H3V6a1 1 0 0 1 1-1Z" />
          <circle cx="12" cy="12" r="4" />
        </svg>
        Cámara del computador
      </button>
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-labelledby="crm-desktop-camera-title"
        onCancel={event => {
          event.preventDefault();
          cancel();
        }}
        onClose={() => {
          cancel();
          if (focusMessage.current) trigger.current?.form?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
          else trigger.current?.focus();
          focusMessage.current = false;
        }}
      >
        <header>
          <div>
            <h2 id="crm-desktop-camera-title">Cámara del computador</h2>
            <p>Toma una foto y revísala antes de añadirla al mensaje.</p>
          </div>
          <Button variant="ghost" aria-label="Cerrar cámara" onClick={cancel}>
            <DashboardIcon name="close" />
          </Button>
        </header>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {phase === "requesting" && <p className={styles.status} role="status">Esperando acceso a la cámara…</p>}
        {phase === "capturing" && <p className={styles.status} role="status">Preparando la foto…</p>}
        <div className={styles.preview}>
          <video
            ref={video}
            autoPlay
            muted
            playsInline
            hidden={Boolean(photo)}
            aria-label="Vista previa de la cámara"
            onLoadedData={() => {
              if (stream.current && opened.current && !latest.current.disabled) setReady(true);
            }}
          />
          {/* eslint-disable-next-line @next/next/no-img-element -- Local camera preview uses a revocable object URL. */}
          {photo && <img src={photo.url} alt="Vista previa de la foto tomada" />}
        </div>
        <div className={styles.actions}>
          {phase === "live" && <Button disabled={disabled || !ready} onClick={() => void capture()}>Tomar foto</Button>}
          {photo && (
            <>
              <Button variant="secondary" disabled={disabled} onClick={() => void start()}>Volver a tomar</Button>
              <Button disabled={disabled} onClick={usePhoto}>Usar foto</Button>
            </>
          )}
          {phase === "error" && <Button variant="secondary" disabled={disabled} onClick={() => void start()}>Reintentar cámara</Button>}
          <Button variant="ghost" onClick={cancel}>Cancelar</Button>
        </div>
        <p className={styles.hint}>La foto se añadirá al borrador en formato JPG. El asesor decide cuándo enviarla.</p>
      </dialog>
    </>
  );
}
