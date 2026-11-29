"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import DashboardIcon from "@/app/dashboard/_components/dashboard-icon";
import styles from "./dispatch-dialog.module.css";
import correctionStyles from "./warehouse-correction-dialog.module.css";

type Equipment = { id: number; imei: string; referencia: string };
type Review = {
  equipo: Equipment & {
    estado: string | null;
    estadoCobro: string | null;
    sedeDestinoNombre: string | null;
    updatedAt: string;
  };
  puedeCorregir: boolean;
  bloqueos: string[];
  pagosConservados: true;
};

function validReview(value: unknown, equipment: Equipment): value is Review {
  if (!value || typeof value !== "object") return false;
  const review = value as Partial<Review>;
  return Boolean(review.equipo && review.equipo.id === equipment.id && review.equipo.imei === equipment.imei
    && typeof review.equipo.referencia === "string"
    && typeof review.equipo.updatedAt === "string" && Number.isFinite(Date.parse(review.equipo.updatedAt))
    && [review.equipo.estado, review.equipo.estadoCobro, review.equipo.sedeDestinoNombre].every(item => item === null || typeof item === "string")
    && typeof review.puedeCorregir === "boolean" && review.pagosConservados === true
    && Array.isArray(review.bloqueos) && review.bloqueos.every(item => typeof item === "string"));
}

export default function WarehouseCorrectionDialog({ equipo, onClose, onSuccess }: {
  equipo: Equipment;
  onClose: () => void;
  onSuccess: (message: string) => void | Promise<void>;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [motivo, setMotivo] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const mountedRef = useRef(false);
  const reviewRef = useRef<Review | null>(null);

  const loadReview = useCallback(async () => {
    if (savingRef.current) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError("");
    setReview(null);
    reviewRef.current = null;
    try {
      const response = await fetch(`/api/inventario-principal/corregir-bodega?id=${equipo.id}`, { cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "No se pudo revisar el equipo.");
      if (!validReview(data, equipo)) throw new Error("La revisión del equipo no está disponible. Vuelve a intentarlo.");
      reviewRef.current = data;
      setReview(data);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo revisar el equipo.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [equipo]);

  useEffect(() => {
    mountedRef.current = true;
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    dialog?.showModal();
    closeRef.current?.focus();
    document.body.style.overflow = "hidden";
    void loadReview();
    return () => {
      mountedRef.current = false;
      requestRef.current?.abort();
      dialog?.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [loadReview]);

  const close = () => { if (!savingRef.current) onClose(); };
  const canSubmit = Boolean(review?.puedeCorregir && review.bloqueos.length === 0 && confirmed && motivo.trim().length >= 10 && motivo.trim().length <= 500 && !loading && !busy);
  const save = async () => {
    const current = reviewRef.current;
    if (savingRef.current || !canSubmit || !current || !current.puedeCorregir || current.bloqueos.length) return;
    savingRef.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/inventario-principal/corregir-bodega", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: equipo.id, motivo: motivo.trim(), expectedUpdatedAt: current.equipo.updatedAt }),
      });
      const data = await response.json();
      if (!mountedRef.current) return;
      if (!response.ok) {
        if (response.status === 409 || response.status >= 500) {
          reviewRef.current = null;
          setReview(null);
        }
        const reasons = Array.isArray(data?.bloqueos) ? data.bloqueos.filter((value: unknown) => typeof value === "string").join(" · ") : "";
        setError([typeof data?.error === "string" ? data.error : "No se pudo guardar la corrección.", reasons].filter(Boolean).join(" "));
        return;
      }
      if (data?.ok !== true || data.equipo?.estado !== "BODEGA" || data.equipo?.estadoCobro !== null
        || !validReview({ ...data, puedeCorregir: false, bloqueos: [] }, equipo)) throw new Error("Respuesta de confirmación incompleta");
      await onSuccess(typeof data.mensaje === "string" ? data.mensaje : "Equipo corregido a Bodega Principal. Los pagos anteriores se conservaron.");
    } catch {
      if (mountedRef.current) {
        reviewRef.current = null;
        setReview(null);
        setError("No se pudo confirmar el resultado. Vuelve a revisar el equipo antes de intentar otra corrección.");
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return <dialog ref={dialogRef} className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="warehouse-correction-title" aria-describedby="warehouse-correction-description" aria-busy={loading || busy}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>CONECTAMOS · CORRECCIÓN ADMINISTRATIVA</p><h2 id="warehouse-correction-title">Corregir a bodega</h2><p id="warehouse-correction-description">Revisa el equipo y confirma su ubicación física.</p></div>
      <button ref={closeRef} type="button" className={styles.close} aria-label="Cerrar corrección a bodega" disabled={busy} onClick={close}><DashboardIcon name="close" /></button>
    </header>
    <form className={styles.form} onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className={styles.body}>
        <section className={styles.equipment} aria-label="Equipo que se corregirá">
          <div className={styles.equipmentHeading}><span><DashboardIcon name="inventory" />Equipo</span><span>#{equipo.id}</span></div>
          <dl><div><dt>Referencia</dt><dd>{equipo.referencia}</dd></div><div><dt>IMEI</dt><dd className={styles.imei}>{equipo.imei}</dd></div>
            {review && <><div><dt>Estado actual</dt><dd>{review.equipo.estado || "Sin estado"} · {review.equipo.estadoCobro || "Sin cobro"}</dd></div><div><dt>Sede anterior</dt><dd>{review.equipo.sedeDestinoNombre || "Sin sede registrada"}</dd></div></>}
          </dl>
        </section>
        {loading && <p className={styles.processing} role="status">Revisando si el equipo puede volver a bodega…</p>}
        {review && <>
          <p className={correctionStyles.destination}>Destino de la corrección: <strong>BODEGA PRINCIPAL · BODEGA</strong></p>
          <p className={correctionStyles.notice}>Los pagos anteriores se conservan. No se anulan ventas ni se modifican movimientos de caja.</p>
          {review.bloqueos.length > 0 || !review.puedeCorregir ? <div className={styles.error} role="alert"><div><strong>No se puede corregir este equipo.</strong>{review.bloqueos.length > 0 && <ul className={correctionStyles.blockers}>{review.bloqueos.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}</div></div> : null}
        </>}
        <label className={correctionStyles.reason} htmlFor="warehouse-correction-reason">Motivo de la corrección
          <textarea id="warehouse-correction-reason" value={motivo} minLength={10} maxLength={500} required rows={3} disabled={loading || busy || !review?.puedeCorregir} aria-describedby="warehouse-correction-reason-help" onChange={event => setMotivo(event.target.value)} />
        </label>
        <p id="warehouse-correction-reason-help" className={correctionStyles.help}>Describe el motivo en 10 a 500 caracteres. Quedará registrado en el historial.</p>
        <label className={correctionStyles.confirmation}><input type="checkbox" checked={confirmed} disabled={loading || busy || !review?.puedeCorregir} onChange={event => setConfirmed(event.target.checked)} /><span>Confirmo que este equipo está físicamente en Bodega Principal.</span></label>
        {error && <div className={styles.error} role="alert"><DashboardIcon name="warning" /><span>{error}</span></div>}
        {!loading && !review && <button type="button" className={`${styles.secondary} ${correctionStyles.retry}`} disabled={busy} onClick={() => void loadReview()}>Volver a revisar</button>}
        {busy && <p className={styles.processing} role="status">Guardando corrección. Espera la confirmación del servidor.</p>}
      </div>
      <footer className={styles.footer}><button type="button" className={styles.secondary} disabled={busy} onClick={close}>Cancelar</button><button type="submit" className={styles.primary} disabled={!canSubmit}>{busy ? "Guardando…" : "Confirmar corrección"}</button></footer>
    </form>
  </dialog>;
}
