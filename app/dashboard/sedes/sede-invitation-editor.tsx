"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type FormEvent } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import siteStyles from "./sedes.module.css";
import styles from "./sede-invitation-editor.module.css";

type Invitation = { direccion: string; informacion: string; imagenUrl: string };
type LoadState = { status: "loading" } | { status: "error"; message: string } | { status: "ready" };

const imageMaxBytes = 5 * 1024 * 1024;
const imageTypes = ["image/jpeg", "image/png"];

async function readInvitation(response: Response, fallback: string): Promise<Invitation | null> {
  const data = await response.json().catch(() => null);
  if (!response.ok || typeof data !== "object" || data === null || !("invitacion" in data)) {
    throw new Error(typeof data?.error === "string" ? data.error : fallback);
  }
  const invitation = data.invitacion;
  if (invitation === null) return null;
  if (typeof invitation?.direccion !== "string" || typeof invitation?.informacion !== "string" || typeof invitation?.imagenUrl !== "string") {
    throw new Error(fallback);
  }
  return invitation;
}

export default function SedeInvitationEditor({ sedeId, sedeName, onClose }: {
  sedeId: number;
  sedeName: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const saveRequest = useRef<AbortController | null>(null);
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [address, setAddress] = useState("");
  const [information, setInformation] = useState("");
  const [selectedImage, setSelectedImage] = useState<{ file: File; preview: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [imageError, setImageError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = `/api/sedes/invitaciones/${sedeId}`;
  const preview = selectedImage?.preview ?? invitation?.imagenUrl;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    titleRef.current?.focus();
    return () => {
      if (dialog?.open) dialog.close();
      saveRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const fallback = "No se pudo consultar la invitación de esta sede.";
    async function loadInvitation() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const saved = await readInvitation(response, fallback);
        if (controller.signal.aborted) return;
        setInvitation(saved);
        setAddress(saved?.direccion ?? "");
        setInformation(saved?.informacion ?? "");
        setLoad({ status: "ready" });
      } catch (failure) {
        if (!controller.signal.aborted) setLoad({ status: "error", message: failure instanceof Error ? failure.message : fallback });
      }
    }
    void loadInvitation();
    return () => controller.abort();
  }, [endpoint, loadAttempt]);

  useEffect(() => {
    if (selectedImage) return () => URL.revokeObjectURL(selectedImage.preview);
  }, [selectedImage]);

  function close() {
    if (saveRequest.current) return;
    dialogRef.current?.close();
    onClose();
  }

  function selectImage(file: File | undefined) {
    setImageError("");
    setNotice("");
    if (!file) {
      setSelectedImage(null);
      return;
    }
    if (!imageTypes.includes(file.type) || !file.size || file.size > imageMaxBytes) {
      if (fileInputRef.current) fileInputRef.current.value = "";
      setSelectedImage(null);
      setImageError("Selecciona una imagen JPG o PNG de hasta 5 MB.");
      return;
    }
    setSelectedImage({ file, preview: URL.createObjectURL(file) });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (load.status !== "ready" || saveRequest.current || !address.trim() || !information.trim() || !preview) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    setSaving(true);
    setError("");
    setNotice("");
    const form = new FormData();
    form.set("direccion", address.trim());
    form.set("informacion", information.trim());
    if (selectedImage) form.set("imagen", selectedImage.file);
    const fallback = "No se pudo guardar la invitación.";
    try {
      const response = await fetch(endpoint, { method: "PUT", body: form, signal: controller.signal });
      const saved = await readInvitation(response, fallback);
      if (controller.signal.aborted) return;
      if (!saved) throw new Error(fallback);
      setInvitation(saved);
      setAddress(saved.direccion);
      setInformation(saved.informacion);
      setSelectedImage(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setImageError("");
      setNotice("Invitación guardada.");
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : fallback);
    } finally {
      saveRequest.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="sede-invitation-title" onCancel={(event) => {
    event.preventDefault();
    close();
  }}>
    <header className={styles.heading}>
      <div>
        <h2 id="sede-invitation-title" ref={titleRef} tabIndex={-1}>Invitación a tienda</h2>
        <p>{sedeName}</p>
      </div>
      <button type="button" className={styles.close} onClick={close} disabled={saving} aria-label="Cerrar invitación">
        <DashboardIcon name="close" />
      </button>
    </header>
    {load.status === "loading" && <p className={styles.content} role="status">Cargando invitación…</p>}
    {load.status === "error" && <div className={styles.content}>
      <p className={styles.error} role="alert">{load.message}</p>
      <button type="button" className={siteStyles.button} onClick={() => {
        setLoad({ status: "loading" });
        setLoadAttempt((attempt) => attempt + 1);
      }}>Reintentar</button>
    </div>}
    {load.status === "ready" && <form onSubmit={save} aria-busy={saving}>
      <div className={styles.content}>
        <p className={styles.intro}>Estos datos se comparten cuando el asesor selecciona esta sede desde el CRM.</p>
        <label className={styles.field}>
          <span>Dirección de la tienda</span>
          <input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={220} autoComplete="off" required disabled={saving} />
        </label>
        <label className={styles.field}>
          <span>Información para el cliente</span>
          <textarea value={information} onChange={(event) => setInformation(event.target.value)} maxLength={420} rows={3} required disabled={saving} aria-describedby="sede-invitation-info-help" />
          <small id="sede-invitation-info-help">Incluye el horario, un punto de referencia o un enlace de ubicación.</small>
        </label>
        <label className={styles.field}>
          <span>{invitation ? "Cambiar imagen" : "Imagen de la tienda"}</span>
          <input type="file" ref={fileInputRef} accept={imageTypes.join(",")} required={!invitation} disabled={saving} aria-describedby="sede-invitation-image-help" aria-invalid={Boolean(imageError)} onChange={(event) => selectImage(event.target.files?.[0])} />
          <small id="sede-invitation-image-help">JPG o PNG, hasta 5 MB.</small>
        </label>
        {imageError && <p className={styles.error} role="alert">{imageError}</p>}
        {preview && <div className={styles.preview}>
          <Image src={preview} alt={`Vista previa de la imagen de ${sedeName}`} width={640} height={360} unoptimized />
          {selectedImage && <button type="button" className={siteStyles.button} disabled={saving} onClick={() => {
            if (fileInputRef.current) fileInputRef.current.value = "";
            selectImage(undefined);
          }}>Quitar imagen seleccionada</button>}
        </div>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {notice && <p className={styles.notice} role="status">{notice}</p>}
      </div>
      <footer className={styles.footer}>
        <button type="button" className={siteStyles.button} onClick={close} disabled={saving}>Cerrar</button>
        <button type="submit" className={`${siteStyles.button} ${siteStyles.primary}`} disabled={saving || !address.trim() || !information.trim() || !preview}>
          {saving ? "Guardando…" : "Guardar invitación"}
        </button>
      </footer>
    </form>}
  </dialog>;
}
