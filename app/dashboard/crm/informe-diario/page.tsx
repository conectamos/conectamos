import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { CrmError, crmActor } from "@/lib/crm-core";
import { loadCrmReportRange, type CrmReportRange } from "@/lib/crm-daily-report";
import { BOGOTA_TIMEZONE, getBogotaDateKey } from "@/lib/ventas-utils";
import DashboardIcon from "../../_components/dashboard-icon";
import ReportFilters from "./report-filters";
import styles from "./report.module.css";

export const metadata = { title: "Informe diario del CRM | CONECTAMOS" };

const cutoffFormat = new Intl.DateTimeFormat("es-CO", {
  timeZone: BOGOTA_TIMEZONE,
  dateStyle: "medium",
  timeStyle: "short",
});
const dayInMilliseconds = 86_400_000;

export default async function CrmDailyReportPage({ searchParams }: {
  searchParams: Promise<{ desde?: string | string[]; hasta?: string | string[]; fecha?: string | string[] }>;
}) {
  const session = await getSessionUser();
  let actor: ReturnType<typeof crmActor>;
  try {
    actor = crmActor(session);
  } catch (error) {
    if (error instanceof CrmError && error.status === 401) redirect("/");
    if (error instanceof CrmError && error.status === 403) redirect("/dashboard");
    throw error;
  }
  if (!actor.central) redirect("/dashboard/crm");

  const { desde, hasta, fecha } = await searchParams;
  const now = new Date();
  const today = getBogotaDateKey(now);
  const yesterday = getBogotaDateKey(new Date(now.getTime() - dayInMilliseconds));
  const hasRange = desde !== undefined || hasta !== undefined;
  const defaultDate = typeof fecha === "string" ? fecha : yesterday;
  const from = hasRange ? (typeof desde === "string" ? desde : "") : defaultDate;
  const to = hasRange ? (typeof hasta === "string" ? hasta : "") : defaultDate;
  let report: CrmReportRange | null = null;
  let errorMessage = "";
  try {
    if ((hasRange && (!from || !to)) || (!hasRange && Array.isArray(fecha))) {
      throw new CrmError("Selecciona una fecha en Desde y otra en Hasta.");
    }
    report = await loadCrmReportRange(actor, from, to, undefined, now);
  } catch (error) {
    if (error instanceof CrmError) {
      if (error.status === 401) redirect("/");
      if (error.status === 403) redirect("/dashboard");
      if (error.status === 400) errorMessage = error.message;
    }
    errorMessage ||= "No pudimos consultar el informe. Vuelve a intentarlo.";
  }
  const singleDay = report && report.from === report.to;

  return <div className={styles.shell}>
    <header className={styles.brandBar}>
      <div className={styles.brand}>
        <Image src="/branding/conectamos-logo.png" alt="" width={32} height={32} className={styles.logo} />
        <span>CONECTAMOS</span>
      </div>
    </header>
    <main className={styles.content}>
      <Link href="/dashboard/crm" className={styles.back}><DashboardIcon name="arrow" />Volver al CRM</Link>
      <div className={styles.header}>
        <div className={styles.heading}>
          <h1>Informe diario del CRM</h1>
          {report && <p className={styles.cutoff}>
            Corte <time dateTime={report.asOf}>{cutoffFormat.format(new Date(report.asOf))}</time> · Bogotá
          </p>}
        </div>
        <ReportFilters key={JSON.stringify([from, to])} from={from} to={to} today={today} />
      </div>
      {errorMessage && <p className={styles.error} role="alert">{errorMessage}</p>}
      {report && <section aria-label="Resultados del informe diario" data-report-date={singleDay ? report.from : undefined}>
        <p className={styles.period}>
          {singleDay ? <>Fecha del informe <time dateTime={report.from}>{report.from}</time></>
            : <>Periodo del informe del <time dateTime={report.from}>{report.from}</time> al <time dateTime={report.to}>{report.to}</time></>}
        </p>
        <dl className={styles.metrics}>
          <div><dt>Chats asignados</dt><dd>{report.totals.assigned.toLocaleString("es-CO")}</dd></div>
          <div><dt>Ventas concretadas</dt><dd>{report.totals.sales.toLocaleString("es-CO")}</dd></div>
          <div><dt>Chats sin respuesta del asesor</dt><dd className={report.totals.unanswered > 0 ? styles.unanswered : undefined}>{report.totals.unanswered.toLocaleString("es-CO")}</dd></div>
        </dl>
        <section className={styles.card} aria-labelledby="report-advisors">
          <h2 id="report-advisors">Por asesor</h2>
          {report.advisors.length > 0 ? <div className={styles.tableScroll} role="region" aria-labelledby="report-advisors" tabIndex={0}>
            <table>
              <thead><tr><th scope="col">Asesor</th><th scope="col">Asignados</th><th scope="col">Ventas</th><th scope="col">Sin respuesta</th></tr></thead>
              <tbody>{report.advisors.map(advisor => <tr key={advisor.profileId ?? "unassigned"}>
                <th scope="row">{advisor.name}</th><td>{advisor.assigned}</td><td>{advisor.sales}</td>
                <td className={advisor.unanswered > 0 ? styles.unanswered : undefined}>{advisor.unanswered}</td>
              </tr>)}</tbody>
            </table>
          </div> : <p className={styles.empty}>No hay asignaciones ni ventas registradas para el periodo seleccionado.</p>}
        </section>
        <p className={styles.help}>Las asignaciones incluyen el reparto automático y el manual. Cada chat se cuenta una vez y se atribuye al último asesor al que se asignó en el periodo. Las ventas se cuentan cuando se registra la etapa «Venta realizada». «Sin respuesta» indica que el asesor asignado no había enviado una respuesta confirmada después de recibir el chat y antes del corte.</p>
      </section>}
    </main>
  </div>;
}
