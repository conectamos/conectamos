import { getSessionUser } from "@/lib/auth";
import { esAdministradorCentral, puedeConsultarIva } from "@/lib/access-control";
import { ErrorFiscal, fechaBogota, validarRegla } from "@/lib/iva";
import { listarReglas } from "@/lib/iva-server";
import prisma from "@/lib/prisma";

export async function GET() {
  const user = await getSessionUser();
  if (!user || !puedeConsultarIva(user)) return Response.json({ error: "Acceso restringido." }, { status: user ? 403 : 401 });
  return Response.json({ reglas: await listarReglas(prisma) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user || !esAdministradorCentral(user))
    return Response.json({ error: "Solo administración central puede programar el IVA." }, { status: user ? 403 : 401 });
  if (!req.headers.get("content-type")?.startsWith("application/json") || req.headers.get("sec-fetch-site") === "cross-site")
    return Response.json({ error: "Solicitud inválida." }, { status: 400 });
  try {
    const r = validarRegla((await req.json()) ?? {}, fechaBogota());
    const autor = `${user.id} · ${user.perfilNombre || user.nombre}`;
    const creada = await prisma.$executeRaw`
      INSERT INTO "ReglaIva" ("categoria","desde","tratamiento","porcentaje","impuestoSiigoId","codigoSiigo","autor","motivo")
      SELECT ${r.categoria},${r.desde}::date,${r.tratamiento},${r.porcentaje},${r.impuestoSiigoId}::integer,${r.codigoSiigo},${autor},${r.motivo}
      WHERE ${r.desde}::date > (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date
      ON CONFLICT ("categoria","desde") DO NOTHING
    `;
    if (!creada) return Response.json({ error: "La fecha ya tiene una regla o dejó de ser futura." }, { status: 409 });
    return Response.json({ reglas: await listarReglas(prisma) }, { status: 201 });
  } catch (error) {
    if (error instanceof ErrorFiscal || error instanceof SyntaxError)
      return Response.json({ error: error instanceof ErrorFiscal ? error.message : "Solicitud inválida." }, { status: 400 });
    return Response.json({ error: "No se pudo guardar la regla. Consulta el historial antes de reintentar." }, { status: 500 });
  }
}
