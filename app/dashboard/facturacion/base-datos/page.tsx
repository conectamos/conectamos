import { redirect } from "next/navigation";
import prisma from "@/lib/prisma";
import { esAdministradorCentral } from "@/lib/access-control";
import { requireSessionPage } from "@/lib/page-access";
import { ORDEN_CATALOGO_SEDES } from "@/lib/sedes";
import {
  FACTURACION_BASE_DATOS_COLUMNAS,
  esSedeDisponibleBaseDatos,
  resolverFiltroSedeBaseDatos,
} from "@/lib/facturacion-base-datos-columnas";
import {
  getBogotaMonthRangeFromInput,
  getCurrentBogotaMonthInput,
} from "@/lib/ventas-utils";
import BaseDatosView from "./base-datos-view";

export default async function FacturacionBaseDatosPage({
  searchParams,
}: {
  searchParams?: Promise<{ period?: string | string[]; sedeId?: string | string[] }>;
}) {
  const session = await requireSessionPage();

  if (!esAdministradorCentral(session)) {
    redirect("/dashboard");
  }

  const params = await searchParams;
  const requestedPeriod = typeof params?.period === "string" ? params.period : getCurrentBogotaMonthInput();
  const period = getBogotaMonthRangeFromInput(requestedPeriod)?.key || getCurrentBogotaMonthInput();
  const periodLabel = getBogotaMonthRangeFromInput(period)?.label || period;

  const sedes = (await prisma.sede.findMany({
    where: { activa: true },
    select: { id: true, nombre: true, activa: true },
    orderBy: ORDEN_CATALOGO_SEDES,
  })).filter(esSedeDisponibleBaseDatos).map(({ id, nombre }) => ({ id, nombre }));

  const filtro = resolverFiltroSedeBaseDatos(params?.sedeId);
  const sede = filtro.valido && filtro.sedeId !== null
    ? sedes.find(({ id }) => id === filtro.sedeId)
    : undefined;
  const sedeInvalida = !filtro.valido || (filtro.sedeId !== null && !sede);
  const sedeFiltro = sedeInvalida ? "" : sede ? String(sede.id) : "TODAS";
  const exportHref = sedeInvalida
    ? null
    : "/api/facturador/base-datos?" + new URLSearchParams({ period, sedeId: sedeFiltro }).toString();

  return (
    <BaseDatosView
      brandName="CONECTAMOS"
      logoSrc="/branding/conectamos-logo.png"
      logoWidth={669}
      logoHeight={645}
      period={period}
      periodLabel={periodLabel}
      sedes={sedes}
      sedeFiltro={sedeFiltro}
      sedeLabel={sede?.nombre}
      sedeInvalida={sedeInvalida}
      exportHref={exportHref}
      fields={FACTURACION_BASE_DATOS_COLUMNAS.map(({ header }) => header)}
    />
  );
}
