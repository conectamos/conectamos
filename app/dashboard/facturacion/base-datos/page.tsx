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
  getCurrentBogotaMonthInput,
  getTodayBogotaDateKey,
} from "@/lib/ventas-utils";
import { resolverPeriodoBaseDatos } from "@/lib/facturacion-base-datos-periodo";
import BaseDatosView from "./base-datos-view";

export default async function FacturacionBaseDatosPage({
  searchParams,
}: {
  searchParams?: Promise<{
    tipo?: string | string[];
    period?: string | string[];
    fecha?: string | string[];
    desde?: string | string[];
    hasta?: string | string[];
    sedeId?: string | string[];
  }>;
}) {
  const session = await requireSessionPage();

  if (!esAdministradorCentral(session)) {
    redirect("/dashboard");
  }

  const params = (await searchParams) ?? {};
  const periodo = resolverPeriodoBaseDatos(params);
  const tipo = periodo.valido ? periodo.tipo : params.tipo === "dia" || params.tipo === "rango" ? params.tipo : "mes";
  const today = getTodayBogotaDateKey();
  const currentMonth = getCurrentBogotaMonthInput();
  const period = periodo.valido && periodo.tipo === "mes"
    ? periodo.key
    : typeof params.period === "string" ? params.period : currentMonth;
  const fecha = typeof params.fecha === "string" ? params.fecha : today;
  const desde = typeof params.desde === "string" ? params.desde : `${currentMonth}-01`;
  const hasta = typeof params.hasta === "string" ? params.hasta : today;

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
  const exportHref = sedeInvalida || !periodo.valido
    ? null
    : "/api/facturador/base-datos?" + new URLSearchParams({ ...periodo.parametros, sedeId: sedeFiltro }).toString();

  return (
    <BaseDatosView
      brandName="CONECTAMOS"
      logoSrc="/branding/conectamos-logo.png"
      logoWidth={669}
      logoHeight={645}
      tipo={tipo}
      period={period}
      fecha={fecha}
      desde={desde}
      hasta={hasta}
      periodLabel={periodo.valido ? periodo.label : "Sin aplicar"}
      periodError={periodo.valido ? undefined : periodo.error}
      sedes={sedes}
      sedeFiltro={sedeFiltro}
      sedeLabel={sede?.nombre}
      sedeInvalida={sedeInvalida}
      exportHref={exportHref}
      fields={FACTURACION_BASE_DATOS_COLUMNAS.map(({ header }) => header)}
    />
  );
}
