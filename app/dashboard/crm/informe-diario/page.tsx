import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { CrmError, crmActor } from "@/lib/crm-core";
import { loadCrmDailyReport, type CrmDailyReport } from "@/lib/crm-daily-report";
import { BOGOTA_TIMEZONE, getBogotaDateKey } from "@/lib/ventas-utils";
import DashboardIcon from "../../_components/dashboard-icon";
import styles from "./report.module.css";

export const metadata = { title: "Informe diario del CRM | CONECTAMOS" };

const cutoffFormat = new Intl.DateTimeFormat("es-CO", {
  timeZone: BOGOTA_TIMEZONE,
  dateStyle: "medium",
  timeStyle: "short",
});
const dayInMilliseconds = 86_400_000;

export default async function CrmDailyReportPage({ searchParams }: {
  searchParams: Promise<{ fecha?: string | string[] }>;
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

  const { fecha } = await searchParams;
  const now = Date.now();
  const today = getBogotaDateKey(new Date(now));
  const yesterday = getBogotaDateKey(new Date(now - dayInMilliseconds));
  const date = typeof fecha === "string" ? fecha : yesterday;
  let report: CrmDailyReport | null = null;
  let errorMessage = "";
  try {
    if (Array.isArray(fecha)) throw new CrmError("Selecciona una sola fecha.");
    report = await loadCrmDailyReport(actor, date);
  } catch (error) {
    if (error instanceof CrmError) {
      if (error.status === 401) redirect("/");
      if (error.status === 403) redirect("/dashboard");
      if (error.status === 400) errorMessage = error.message;
    }
    errorMessage ||= "No pudimos consultar el informe. Vuelve a intentarlo.";
  }

  return <main className={styles.shell}>
    <header className={styles.header}>
      <Link href="/dashboard/crm" className={styles.back}>Volver al CRM</Link>
      <h1>Informe diario del CRM</h1>
      <form method="get" action="/dashboard/crm/informe-diario" className={styles.filters}>
        <label htmlFor="report-date">Fecha en Bogotá</label>
        <div>
          <input type="date" id="report-date" name="fecha" defaultValue={date} max={today} required />
          <button type="submit">Consultar</button>
        </div>
      </form>
    </header>
    {errorMessage && <p className={styles.error} role="alert">{errorMessage}</p>}
    {report && <section aria-label="Resultados del informe diario" data-report-date={report.date}>
      <p className={styles.cutoff}>Fecha del informe <time dateTime={report.date}>{report.date}</time> · Corte <time dateTime={report.asOf}>{cutoffFormat.format(new Date(report.asOf))}</time> (Bogotá)</p>
      <dl className={styles.metrics}>
        <div><dt>Chats asignados</dt><dd>{report.totals.assigned.toLocaleString("es-CO")}</dd></div>
        <div><dt>Ventas concretadas</dt><dd>{report.totals.sales.toLocaleString("es-CO")}</dd></div>
        <div><dt>Chats sin respuesta del asesor</dt><dd>{report.totals.unanswered.toLocaleString("es-CO")}</dd></div>
      </dl>
      <section className={styles.card} aria-labelledby="report-advisors">
        <h2 id="report-advisors"><DashboardIcon name="reports" />Por asesor</h2>
        {report.advisors.length > 0 ? <div className={styles.tableScroll} role="region" aria-labelledby="report-advisors" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">Asesor</th><th scope="col">Asignados</th><th scope="col">Ventas</th><th scope="col">Sin respuesta</th></tr></thead>
            <tbody>{report.advisors.map(advisor => <tr key={advisor.profileId ?? "unassigned"}>
              <th scope="row">{advisor.name}</th><td>{advisor.assigned}</td><td>{advisor.sales}</td><td>{advisor.unanswered}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p>No hay asignaciones ni ventas registradas para esta fecha.</p>}
      </section>
      <p className={styles.help}>Las asignaciones incluyen el reparto automático y el manual. Cada chat se cuenta una vez y se atribuye al último asesor al que se asignó en la fecha. Las ventas se cuentan cuando se registra la etapa «Venta realizada». «Sin respuesta» indica que el asesor asignado no había enviado una respuesta confirmada después de recibir el chat y antes del corte.</p>
    </section>}
  </main>;
}
