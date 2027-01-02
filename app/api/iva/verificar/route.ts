import { getSessionUser } from "@/lib/auth";
import { esAdministradorCentral } from "@/lib/access-control";
import { ErrorFiscal, fechaBogota, validarRegla } from "@/lib/iva";
import prisma from "@/lib/prisma";
import { SiigoConfigurationError, verificarReglaSiigo } from "@/lib/siigo";
import { esSedeSoloInventarioParaVenta } from "@/lib/sedes";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user || !esAdministradorCentral(user))
    return Response.json({ error: "Solo administración central puede consultar los catálogos." }, { status: user ? 403 : 401 });
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json" ||
      req.headers.get("sec-fetch-site") === "cross-site")
    return Response.json({ error: "Solicitud inválida." }, { status: 400 });
  try {
    const regla = validarRegla((await req.json()) ?? {}, fechaBogota());
    const sedes = await prisma.sede.findMany({
      where: { activa: true, eliminadoEn: null, soloInventarioPorCobrar: false },
      orderBy: { nombre: "asc" },
      select: { id: true, nombre: true, codigo: true, siigoEnabled: true, siigoStampSend: true,
        siigoCostCenterId: true, siigoPaymentDueDays: true,
        siigoInvoiceDocumentId: true, siigoPaymentTypeId: true, siigoSellerId: true },
    });
    const revision = await verificarReglaSiigo(regla, sedes.filter(s => !esSedeSoloInventarioParaVenta(s)));
    return Response.json(revision, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof ErrorFiscal || error instanceof SyntaxError) {
      return Response.json({ error: error instanceof ErrorFiscal ? error.message : "Solicitud inválida." }, { status: 400 });
    }
    return Response.json({ error: error instanceof SiigoConfigurationError ?
      "Falta configurar el acceso a Siigo en este ambiente." : "No se pudo completar la consulta de catálogos. No se guardó la regla." },
      { status: 502 });
  }
}
