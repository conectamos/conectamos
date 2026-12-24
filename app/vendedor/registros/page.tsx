
import { puedeAccederCierre } from "@/lib/access-control";
import { requireVendorPage } from "@/lib/page-access";
import VendedorRegistroWorkspace from "./workspace";

export default async function VendedorRegistrosPage() {
  const session = await requireVendorPage();

  return (
    <VendedorRegistroWorkspace includeCierre={puedeAccederCierre(session)}
      session={{
        nombre: session.nombre,
        sedeNombre: session.sedeNombre ?? "Tu sede",
        sedeSoloInventarioPorCobrar: session.sedeSoloInventarioPorCobrar,
        perfilNombre: session.perfilNombre ?? session.nombre,
        perfilTipo: session.perfilTipo ?? "",
        perfilTipoLabel: session.perfilTipoLabel ?? session.rolNombre ?? "Vendedor",
      }}
    />
  );
}
