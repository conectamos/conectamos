import prisma from "@/lib/prisma";
import { crmJson } from "@/lib/crm-http";
import { assertMarketingCapability, getMarketingAccess, MarketingError } from "@/lib/marketing-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const actor = await getMarketingAccess();
    assertMarketingCapability(actor, "canManageAccess");
    const search = new URL(request.url).searchParams;
    const query = search.get("q")?.trim() ?? "";
    if (search.size !== 1 || query.length < 2 || query.length > 80) throw new MarketingError("Escribe entre 2 y 80 caracteres para buscar.");
    const accounts = await prisma.usuario.findMany({
      where: { activo: true, sede: { activa: true }, OR: [
        { nombre: { contains: query, mode: "insensitive" } }, { usuario: { contains: query, mode: "insensitive" } },
      ] },
      select: { id: true, nombre: true, sedeId: true },
      orderBy: [{ nombre: "asc" }, { id: "asc" }], take: 14,
    });
    const seats = [...new Set(accounts.map(account => account.sedeId))];
    const profiles = seats.length ? await prisma.perfilVendedor.findMany({
      where: { activo: true, eliminadoEn: null, OR: [{ tipo: { in: ["ADMINISTRADOR", "AUDITOR"] } }, { sedes: { some: { sedeId: { in: seats } } } }] },
      select: { id: true, nombre: true, tipo: true, sedes: { select: { sedeId: true } } },
      orderBy: [{ nombre: "asc" }, { id: "asc" }],
    }) : [];
    return crmJson({ accounts: accounts.map(user => ({
      userId: user.id,
      name: user.nombre,
      profiles: [{ profileId: null, name: "Sesión directa" }, ...profiles
        .filter(profile => ["ADMINISTRADOR", "AUDITOR"].includes(profile.tipo) || profile.sedes.some(link => link.sedeId === user.sedeId))
        .map(profile => ({ profileId: profile.id, name: `${profile.nombre} · ${profile.tipo}` }))],
    })) });
  } catch (error) {
    if (error instanceof MarketingError) return crmJson({ error: error.message }, error.status);
    return crmJson({ error: "No se pudo buscar a los usuarios." }, 500);
  }
}
