import { redirect } from "next/navigation";
import { requireVendorPage } from "@/lib/page-access";
import { puedeAccederCierre, esPerfilRegistroVenta } from "@/lib/access-control";
import {
  getCurrentBogotaMonthInput,
  getTodayBogotaDateKey,
} from "@/lib/ventas-utils";
import InconsistenciasCreditosWorkspace from "./workspace";

export default async function InconsistenciasCreditosPage() {
  const session = await requireVendorPage();

  if (esPerfilRegistroVenta(session.perfilTipo)) {
    redirect("/vendedor/registros");
  }

  const fechaHoy = getTodayBogotaDateKey();

  return (
    <InconsistenciasCreditosWorkspace includeCierre={puedeAccederCierre(session)}
      fechaHoy={fechaHoy}
      mesActual={getCurrentBogotaMonthInput()}
      session={{
        nombre: session.nombre,
        sedeNombre: session.sedeNombre ?? "Tu sede",
        rolNombre: session.rolNombre ?? "USUARIO",
        perfilNombre: session.perfilNombre ?? session.nombre,
        payjoyOculto: session.payjoyOculto,
        perfilTipoLabel:
          session.perfilTipoLabel ?? session.rolNombre ?? "Supervisor",
      }}
    />
  );
}
