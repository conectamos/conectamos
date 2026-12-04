"use client";

import { useRouter } from "next/navigation";
import { useTransition, type FormEvent } from "react";
import styles from "./report.module.css";

const reportPath = "/dashboard/crm/informe-diario";

export default function ReportFilters({ from, to, today }: { from: string; to: string; today: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const params = new URLSearchParams({
      desde: String(data.get("desde") ?? ""),
      hasta: String(data.get("hasta") ?? ""),
    });
    startTransition(() => {
      if (window.location.search === `?${params}`) router.refresh();
      else router.push(`${reportPath}?${params}`, { scroll: false });
    });
  }

  return <form method="get" action={reportPath} className={styles.filters} aria-label="Rango de fechas en hora de Bogotá" onSubmit={submit}>
    <div className={styles.dateField}>
      <label htmlFor="report-from">Desde</label>
      <input type="date" id="report-from" name="desde" defaultValue={from} max={today} required readOnly={pending} />
    </div>
    <div className={styles.dateField}>
      <label htmlFor="report-to">Hasta</label>
      <input type="date" id="report-to" name="hasta" defaultValue={to} max={today} required readOnly={pending} />
    </div>
    <button type="submit" disabled={pending}>{pending ? "Consultando…" : "Consultar"}</button>
    <span className={styles.srOnly} role="status">{pending ? "Consultando el informe para el periodo seleccionado." : ""}</span>
  </form>;
}
