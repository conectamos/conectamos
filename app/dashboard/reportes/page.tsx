import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { puedeAccederCierre, esRolAdministrativo } from "@/lib/access-control";
import { getMonthlyReportsView, MonthlyReportPendingError, MonthlyReportUnavailableError } from "@/lib/monthly-reports-report";
import styles from "./reports.module.css";
import ReportsDashboard from "./reports-dashboard";

export default async function ReportesPage({ searchParams }: {
  searchParams?: Promise<{ period?: string; sedeId?: string }>;
}) {
  const session = await getSessionUser();
  if (!session) return <div className="p-10">No autenticado</div>;
  if (!esRolAdministrativo(session.rolNombre)) redirect("/dashboard");
  const params = await searchParams;
  const view = await getMonthlyReportsView(session, params).catch((error: unknown) => {
    if (error instanceof MonthlyReportPendingError || error instanceof MonthlyReportUnavailableError) return error;
    throw error;
  });
  if (view instanceof Error) {
    const query = new URLSearchParams({ period: params?.period ?? "", sedeId: params?.sedeId ?? "" });
    return <main className={styles.page}><section className={styles.statePage}>
      <h1>Reportes</h1>
      <p role="status">{view.message}</p>
      <div className={styles.stateActions}>
        {view instanceof MonthlyReportPendingError &&
          <a className={styles.consultButton} href={`/dashboard/reportes?${query}`}>Volver a consultar</a>}
        <a className={styles.backButton} href="/dashboard/reportes">Revisar filtros</a>
      </div>
    </section></main>;
  }
  return <ReportsDashboard includeCierre={puedeAccederCierre(session)} key={`${view.consulta.period}:${view.consulta.sedeId}`} view={view} />;
}
