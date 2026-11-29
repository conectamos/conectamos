"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import DashboardIcon from "../dashboard/_components/dashboard-icon";
import { CRM_CAPTURE_MAX_BYTES as MAX_BYTES, CRM_CAPTURE_MAX_PHOTOS as MAX_PHOTOS } from "@/lib/crm-photo-capture-types";
import styles from "./photo-capture.module.css";

type Phase = "initial" | "ready" | "invalid" | "expired";
type Attempt = { requestId: string; file: File };
const TOKEN = /^#[A-Za-z0-9_-]{43}$/;
const photoTypes = new Set(["image/jpeg", "image/png"]);

export default function PhotoCapture() {
  const [phase, setPhase] = useState<Phase>("initial"), [file, setFile] = useState<File | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null), [busy, setBusy] = useState(false);
  const [count, setCount] = useState<number | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const token = useRef<string | null>(null), initialized = useRef(false), alive = useRef(true), locked = useRef(false);
  const pending = useRef<Attempt | null>(null), upload = useRef<AbortController | null>(null), preview = useRef<HTMLImageElement>(null);
  const latest = useRef({ phase, file, count }); latest.current = { phase, file, count };
  const full = count !== null && count >= MAX_PHOTOS;
  const canChoose = phase === "ready" && !busy && !attempt && !full;

  useEffect(() => {
    alive.current = true;
    const timer = setTimeout(() => {
      if (initialized.current) return;
      initialized.current = true;
      const hash = window.location.hash;
      try { window.history.replaceState(window.history.state, "", window.location.pathname); }
      catch { setPhase("invalid"); setError("No se pudo preparar el enlace. Abre de nuevo el QR en tu navegador."); return; }
      if (!TOKEN.test(hash)) { setPhase("invalid"); return; }
      token.current = hash.slice(1); setPhase("ready");
    }, 0);
    const currentUpload = upload;
    return () => { alive.current = false; clearTimeout(timer); currentUpload.current?.abort(); };
  }, []);
  useEffect(() => {
    const element = preview.current;
    if (!file || !element) return;
    const url = URL.createObjectURL(file); element.src = url;
    return () => { element.removeAttribute("src"); URL.revokeObjectURL(url); };
  }, [file]);

  function selectPhoto(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0]; event.target.value = "";
    if (!chosen || !alive.current || locked.current || pending.current || latest.current.phase !== "ready" || !token.current || (latest.current.count ?? 0) >= MAX_PHOTOS) return;
    setError(""); setNotice("");
    if (!photoTypes.has(chosen.type)) { setError("Elige una foto JPG o PNG. Si tu cámara usa otro formato, selecciona una foto JPG o PNG desde la galería."); return; }
    if (!chosen.size || chosen.size > MAX_BYTES) { setError("La foto debe pesar entre 1 byte y 5 MB. Elige otra foto o usa una resolución menor."); return; }
    latest.current = { ...latest.current, file: chosen }; setFile(chosen);
    void send(false, chosen);
  }
  async function send(retry = false, selectedFile?: File) {
    const current = latest.current, selected = selectedFile || current.file;
    if (!alive.current || locked.current || current.phase !== "ready" || !token.current || !selected || (current.count ?? 0) >= MAX_PHOTOS || Boolean(pending.current) !== retry) return;
    const intent = pending.current || { requestId: crypto.randomUUID(), file: selected };
    pending.current = intent; setAttempt(intent); locked.current = true; setBusy(true); setError(""); setNotice("");
    const controller = new AbortController(); upload.current = controller; const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const body = new FormData(); body.set("file", intent.file); body.set("requestId", intent.requestId);
      const response = await fetch("/api/crm/photo-capture/upload", { method: "POST", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", headers: { Authorization: `Bearer ${token.current}` }, body, signal: controller.signal });
      const result = await response.json().catch(() => null);
      if (!alive.current) return;
      if (response.status === 401 || response.status === 403 || response.status === 410) {
        token.current = null; pending.current = null; setAttempt(null); setFile(null); setPhase(response.status === 410 ? "expired" : "invalid");
        latest.current = { ...latest.current, file: null, phase: response.status === 410 ? "expired" : "invalid" };
        setError(response.status === 410 ? "El enlace venció. Pide un nuevo QR desde el CRM." : response.status === 401 ? "La sesión que creó el enlace venció. Genera un nuevo QR desde el CRM." : "El enlace no es válido o fue revocado. Pide un nuevo QR desde el CRM."); return;
      }
      if (response.status === 409 && ["CAPTURE_LIMIT_REACHED", "CAPTURE_REQUEST_CONFLICT", "CAPTURE_CHAT_CLOSED", "CAPTURE_GROUP_CLOSED"].includes(result?.code)) {
        pending.current = null; setAttempt(null); setFile(null);
        if (result.code === "CAPTURE_LIMIT_REACHED") { latest.current = { ...latest.current, file: null, count: MAX_PHOTOS }; setCount(MAX_PHOTOS); setError("Este enlace alcanzó el máximo de fotos. Genera un nuevo QR desde el CRM para continuar."); }
        else { token.current = null; latest.current = { ...latest.current, file: null, phase: "invalid" }; setPhase("invalid"); setError(result.code === "CAPTURE_REQUEST_CONFLICT" ? "El intento corresponde a otra foto. Genera un nuevo QR desde el CRM." : "El destino del borrador ya no admite fotos. Genera un nuevo QR desde el CRM."); }
        return;
      }
      if (!response.ok) {
        if (response.status === 400 || response.status === 413) { pending.current = null; setAttempt(null); }
        throw new Error(typeof result?.error === "string" ? result.error : "No se confirmó la carga de la foto. Reintenta la misma foto.");
      }
      if (result?.ok !== true || !Number.isSafeInteger(result.count) || result.count < 1 || result.count > MAX_PHOTOS) throw new Error("El servidor no confirmó la carga de la foto. Reintenta la misma foto.");
      pending.current = null; latest.current = { ...latest.current, file: null, count: result.count }; setAttempt(null); setFile(null); setCount(result.count); setNotice("Foto añadida al borrador del CRM.");
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : "No se confirmó la carga. Reintenta la misma foto."); }
    finally { clearTimeout(timer); if (upload.current === controller) upload.current = null; locked.current = false; if (alive.current) setBusy(false); }
  }

  return <section className={styles.capture} aria-label="Enviar fotos al borrador del CRM" aria-busy={busy}>
    {phase === "initial" ? <p role="status">Preparando el enlace…</p> : phase === "invalid" || phase === "expired" ? <div className={styles.status} role="alert"><h2>{phase === "expired" ? "Enlace vencido" : "Necesitas un enlace válido"}</h2><p>{error || "Escanea el QR que aparece en el CRM para preparar tus fotos."}</p></div> : <>
      <p className={styles.help}>Puedes enviar hasta {MAX_PHOTOS} fotos durante los 10 minutos de vigencia del enlace. El borrador se conserva durante 24 horas.</p>
      {count !== null && <p className={styles.counter} role="status">Fotos añadidas: <strong>{count} de {MAX_PHOTOS}</strong></p>}
      {full ? <div className={styles.status} role="status"><h2>Se alcanzó el máximo de fotos del enlace</h2><p>Vuelve al CRM para revisar el borrador.</p></div> : <>
        <div className={styles.sources}>
          <label className={`${styles.source} ${!canChoose ? styles.disabled : ""}`}><DashboardIcon name="document-add" /><span>Tomar foto</span><input type="file" accept="image/jpeg,image/png" capture="environment" disabled={!canChoose} onChange={selectPhoto} /></label>
          <label className={`${styles.source} ${!canChoose ? styles.disabled : ""}`}><DashboardIcon name="catalog" /><span>Elegir de la galería</span><input type="file" accept="image/jpeg,image/png" disabled={!canChoose} onChange={selectPhoto} /></label>
        </div>
        <p className={styles.help}>La foto se carga automáticamente al tomarla o elegirla. JPG o PNG, máximo 5 MB. La cámara se abre únicamente cuando pulses «Tomar foto».</p>
        {busy && <p className={styles.uploading} role="status">Subiendo foto al CRM…</p>}
        {file && <div className={styles.preview}>
          {/* eslint-disable-next-line @next/next/no-img-element -- This local object URL is revoked when the photo changes or the page closes. */}
          <img ref={preview} alt="Vista previa de la foto elegida" />
          <p>{(file.size / 1024 / 1024).toLocaleString("es-CO", { maximumFractionDigits: 2 })} MB</p>
          {!busy && !attempt && error && <div className={styles.actions}><button type="button" onClick={() => { if (!locked.current && !pending.current) { latest.current = { ...latest.current, file: null }; setFile(null); setError(""); } }}>Quitar foto</button></div>}
        </div>}
        {!busy && error && file && <div className={styles.retry}><p>{attempt ? "No se confirmó la carga. Conservamos esta foto y el mismo identificador para reintentar sin duplicarla." : "La foto no se pudo cargar. Puedes elegir otra foto o volver a intentarlo."}</p><button type="button" className={styles.primary} onClick={() => void send(Boolean(pending.current))}>Reintentar misma foto</button></div>}
      </>}
      {notice && <p className={styles.success} role="status">{notice}</p>}{error && <p className={styles.error} role="alert">{error}</p>}
    </>}
  </section>;
}
