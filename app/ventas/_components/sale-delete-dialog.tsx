"use client";

import { useEffect, useRef } from "react";
import type { Sale } from "./sales-dashboard-parts";
import { formatoPesos } from "./sales-dashboard-parts";
import styles from "./sale-delete-dialog.module.css";

export type SaleDeletionPlan = {
  ok: true;
  venta: { id: number; idVenta: string; serial: string; sedeNombre: string; total: number | null; updatedAt: string };
  requiereNotaCredito: boolean;
  factura?: string | null;
  bloqueo?: string | null;
  yaEliminada?: boolean;
};

export default function SaleDeleteDialog({ sale, plan, reason, loading, busy, error, onReason, onCancel, onRetry, onConfirm }: {
  sale: Sale;
  plan: SaleDeletionPlan | null;
  reason: string;
  loading: boolean;
  busy: boolean;
  error: string;
  onReason: (reason: string) => void;
  onCancel: () => void;
  onRetry: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = `delete-sale-title-${sale.id}`;
  const descriptionId = `delete-sale-description-${sale.id}`;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    cancel.current?.focus();
    return () => {
      if (element?.open) element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const canConfirm = Boolean(plan && !loading && !busy && !plan.bloqueo && reason.trim().length >= 3);
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <div className={styles.heading}>
      <div><h2 id={titleId}>Eliminar venta</h2><p>{plan?.venta.idVenta || sale.idVenta}</p></div>
      <button ref={cancel} type="button" onClick={onCancel} disabled={busy} className={styles.close} aria-label="Cerrar confirmación de eliminación">×</button>
    </div>
    <p id={descriptionId} className={styles.description}>Se retirará la operación de las ventas activas, se actualizarán sus totales de caja y se devolverá el equipo a bodega cuando corresponda. Se conservará una copia del historial.</p>
    <dl className={styles.summary}>
      <div><dt>IMEI</dt><dd>{plan?.venta.serial || sale.serial}</dd></div>
      <div><dt>Sede</dt><dd>{plan?.venta.sedeNombre || sale.sede?.nombre || "Por confirmar"}</dd></div>
      <div><dt>Valor de la venta</dt><dd>{plan?.venta.total != null ? formatoPesos(plan.venta.total) : loading ? "Consultando…" : "No disponible"}</dd></div>
      {plan?.factura && <div><dt>Factura</dt><dd>{plan.factura}</dd></div>}
    </dl>
    {loading && <p role="status" className={styles.loading}>Revisando la venta y su facturación…</p>}
    {plan?.requiereNotaCredito && <p className={styles.warning}>Esta venta tiene factura electrónica. Al confirmar se gestionará la nota crédito en Siigo antes de completar la eliminación.</p>}
    {plan?.bloqueo && <p role="alert" className={styles.error}>{plan.bloqueo}</p>}
    <label className={styles.reason} htmlFor={`delete-sale-reason-${sale.id}`}>Motivo de la eliminación
      <textarea id={`delete-sale-reason-${sale.id}`} value={reason} onChange={event => onReason(event.target.value)} minLength={3} maxLength={500} disabled={busy} rows={3} />
    </label>
    {error && <div className={styles.error} role="alert"><p>{error}</p><button type="button" onClick={onRetry} disabled={loading || busy}>Actualizar revisión</button></div>}
    <div className={styles.actions}>
      <button type="button" onClick={onCancel} disabled={busy} className={styles.cancel}>Cancelar</button>
      <button type="button" onClick={onConfirm} disabled={!canConfirm} className={styles.confirm}>{busy ? "Eliminando…" : "Confirmar eliminación"}</button>
    </div>
  </dialog>;
}
