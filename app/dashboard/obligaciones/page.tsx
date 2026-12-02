import { redirect } from "next/navigation";
import { esAdministradorCentral } from "@/lib/access-control";
import { requireSessionPage } from "@/lib/page-access";
import { getTodayBogotaDateKey } from "@/lib/ventas-utils";
import ObligationsWorkspace from "./workspace";

export const metadata = { title: "Obligaciones | CONECTAMOS" };

export default async function ObligationsPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string | string[]; vista?: string | string[] }>;
}) {
  const session = await requireSessionPage();
  if (!esAdministradorCentral(session)) redirect("/dashboard");

  const { mes, vista } = await searchParams;
  const today = getTodayBogotaDateKey();
  const month = typeof mes === "string" && /^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(mes) ? mes : today.slice(0, 7);
  const view = vista === "soportes" ? "soportes" : "mensual";
  return <ObligationsWorkspace key={`${view}:${month}`} initialMonth={month} today={today} view={view} />;
}
