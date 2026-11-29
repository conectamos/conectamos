"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { IPHONE_TOLIMA_DRAFT, MARKETING_WHATSAPP, type MarketingDraft, type MarketingDraftInput } from "@/lib/marketing-types";
import styles from "./marketing.module.css";

type Props = {
  draft: MarketingDraft | null;
  disabled: boolean;
  busy: boolean;
  dailyLimitCop: number;
  save: (input: MarketingDraftInput, mediaId: string | null, draft: MarketingDraft | null) => Promise<boolean>;
  uploaded: (error: unknown) => void;
};

export default function CampaignDraftForm({ draft, disabled, busy, dailyLimitCop, save, uploaded }: Props) {
  const [input, setInput] = useState<MarketingDraftInput>(() => draft ? { name:draft.name,mainText:draft.mainText,headline:draft.headline,description:draft.description,whatsappMessage:draft.whatsappMessage,dailyBudgetCop:draft.dailyBudgetCop,days:draft.days,city:draft.city,department:draft.department } : { ...IPHONE_TOLIMA_DRAFT });
  const [mediaId, setMediaId] = useState<string | null>(draft?.mediaId ?? null);
  const [uploading, setUploading] = useState(false), [uploadError, setUploadError] = useState("");
  const uploadAttempt = useRef<{ file:File; requestId:string } | null>(null);
  const uploadLock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current=true; return () => {alive.current=false;}; },[]);
  const set = <K extends keyof MarketingDraftInput>(key:K,value:MarketingDraftInput[K]) => setInput(current => ({ ...current,[key]:value }));
  async function upload(file?:File) {
    if (disabled || uploadLock.current) return;
    if (file) {
      if (!["image/jpeg","image/png","image/webp"].includes(file.type)) { setUploadError("Elige una imagen JPEG, PNG o WEBP."); return; }
      if (file.size > 5 * 1024 * 1024) { setUploadError("La imagen debe pesar como máximo 5 MB."); return; }
      uploadAttempt.current = { file,requestId:crypto.randomUUID() };
    }
    const attempt = uploadAttempt.current;
    if (!attempt) return;
    uploadLock.current = true; setUploading(true); setUploadError("");
    try {
      const form = new FormData(); form.set("image",attempt.file); form.set("requestId",attempt.requestId);
      const response = await fetch("/api/marketing-ia/media",{ method:"POST",credentials:"same-origin",body:form });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        const error = Object.assign(new Error(result?.error || "No se pudo cargar la imagen."),{ status:response.status });
        if (response.status >= 400 && response.status < 500) uploadAttempt.current = null;
        throw error;
      }
      if (result?.ok !== true || typeof result.mediaId !== "string" || !/^[a-f\d-]{36}$/i.test(result.mediaId)) throw new Error("No se confirmó la carga. Reintenta para consultar el mismo envío.");
      if (alive.current) { setMediaId(result.mediaId); uploadAttempt.current = null; }
    } catch (error) {
      if (alive.current) { setUploadError(error instanceof Error ? error.message : "No se confirmó la carga de la imagen."); uploaded(error); }
    } finally { uploadLock.current = false; if (alive.current) setUploading(false); }
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || uploading || uploadAttempt.current) return;
    await save(input,mediaId,draft);
  }
  const locked = disabled || uploading;
  return <section className={styles.panel} aria-labelledby="marketing-draft-title">
    <div className={styles.sectionHeader}><div><h2 id="marketing-draft-title">{draft ? "Editar borrador" : "Crear campaña"}</h2><p>Prepara la propuesta y guárdala para revisión. Este formulario no crea ni activa anuncios en Meta.</p></div><span className={styles.status}>Borrador local</span></div>
    <form onSubmit={submit}>
      <div className={styles.formGrid}>
        <label className={`${styles.field} ${styles.full}`}>Nombre de campaña<input value={input.name} maxLength={200} required disabled={locked} onChange={event => set("name",event.target.value)} /></label>
        <label className={`${styles.field} ${styles.full}`}>Texto principal<textarea value={input.mainText} maxLength={4000} required rows={4} disabled={locked} onChange={event => set("mainText",event.target.value)} /><small>Confirma referencias, disponibilidad y condiciones antes de aprobar una publicación.</small></label>
        <label className={styles.field}>Título<input value={input.headline} maxLength={160} required disabled={locked} onChange={event => set("headline",event.target.value)} /></label>
        <label className={styles.field}>Descripción<input value={input.description} maxLength={500} disabled={locked} onChange={event => set("description",event.target.value)} /></label>
        <label className={`${styles.field} ${styles.full}`}>Mensaje inicial del cliente en WhatsApp<textarea value={input.whatsappMessage} maxLength={1024} required rows={3} disabled={locked} onChange={event => set("whatsappMessage",event.target.value)} /><small>Destino de la propuesta: {MARKETING_WHATSAPP}. No se envía ningún mensaje al guardar.</small></label>
        <label className={styles.field}>Ciudad<input value={input.city} maxLength={100} required disabled={locked} onChange={event => set("city",event.target.value)} /></label>
        <label className={styles.field}>Departamento<input value={input.department} maxLength={100} required disabled={locked} onChange={event => set("department",event.target.value)} /></label>
        <label className={styles.field}>Presupuesto diario · COP<input type="number" inputMode="numeric" min={1} max={dailyLimitCop} step={1} value={input.dailyBudgetCop || ""} required disabled={locked} onChange={event => set("dailyBudgetCop",Number(event.target.value))} /><small>Límite inicial: {dailyLimitCop.toLocaleString("es-CO")} COP al día.</small></label>
        <label className={styles.field}>Duración · días<input type="number" inputMode="numeric" min={1} max={90} step={1} value={input.days || ""} required disabled={locked} onChange={event => set("days",Number(event.target.value))} /><small>Plan previsto: {(input.dailyBudgetCop * input.days).toLocaleString("es-CO")} COP. El borrador no genera gasto.</small></label>
        <div className={`${styles.field} ${styles.full}`}><label htmlFor="marketing-image">Imagen de la propuesta</label><input id="marketing-image" type="file" accept="image/jpeg,image/png,image/webp" disabled={locked} onChange={event => { const file=event.target.files?.[0]; event.target.value=""; if(file) void upload(file); }} /><small>JPEG, PNG o WEBP; máximo 5 MB. Se guarda de forma privada en CONECTAMOS.</small>
          {uploading && <p role="status">Cargando imagen…</p>}
          {uploadError && <p className={styles.alert} role="alert">{uploadError}</p>}
          {uploadAttempt.current && !uploading && <button className={styles.button} type="button" disabled={disabled} onClick={() => void upload()}>Reintentar carga de la misma imagen</button>}
          {mediaId && <><Image className={styles.imagePreview} src={`/api/marketing-ia/media?id=${encodeURIComponent(mediaId)}`} alt="Imagen guardada para la propuesta de campaña" width={720} height={400} unoptimized /><button className={styles.button} type="button" disabled={locked} onClick={() => setMediaId(null)}>Quitar imagen del borrador</button></>}
        </div>
      </div>
      <div className={styles.formActions}><button className={`${styles.button} ${styles.primary}`} type="submit" disabled={locked || !!uploadAttempt.current}>{busy ? "Guardando…" : draft ? "Guardar cambios del borrador" : "Guardar borrador"}</button><p>La publicación y la activación requieren una aprobación posterior.</p></div>
    </form>
  </section>;
}
