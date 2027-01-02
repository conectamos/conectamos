import { getSessionUser } from "@/lib/auth";
import { esRolAdministrativo, puedeAccederPanelVendedor } from "@/lib/access-control";
import { CATEGORIAS_IVA, fechaBogota } from "@/lib/iva";
import { reglaVigente } from "@/lib/iva-server";
import prisma from "@/lib/prisma";

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "No autenticado" }, { status: 401 });
  if (!puedeAccederPanelVendedor(user.perfilTipo, user.rolNombre) ||
      (!user.perfilId && !esRolAdministrativo(user.rolNombre)))
    return Response.json({ error: "Acceso restringido." }, { status: 403 });
  const categoria = new URL(req.url).searchParams.get("categoria") || "";
  if (!CATEGORIAS_IVA.some(c => c === categoria))
    return Response.json({ error: "Categoría no válida" }, { status: 400 });
  const vigente = await reglaVigente(prisma, categoria, fechaBogota());
  const regla = vigente && {
    categoria: vigente.categoria, desde: vigente.desde,
    tratamiento: vigente.tratamiento, porcentaje: vigente.porcentaje,
  };
  return Response.json({ regla }, { headers: { "Cache-Control": "private, no-store" } });
}
