import { NextResponse } from "next/server";
import { puedeGestionarBodegaIphone } from "@/lib/bodega-iphone-access";
import { obtenerTrasladosIphone } from "@/lib/bodega-iphone-data";
import { NOMBRE_BODEGA_IPHONE } from "@/lib/bodega-iphone-logistica";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { puedeAccederModulosOperativos } from "@/lib/access-control";
import { etiquetaSedeAcreedora } from "@/lib/prestamos";

function parseSedeId(value: string | null) {
  const sedeId = Number(value);
  return Number.isInteger(sedeId) && sedeId > 0 ? sedeId : null;
}

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!puedeAccederModulosOperativos(user.perfilTipo)) {
      return NextResponse.json(
        { error: "Este perfil no tiene acceso a alertas de prestamos" },
        { status: 403 }
      );
    }

    const esAdmin = ["ADMIN", "AUDITOR"].includes(user.rolNombre.toUpperCase());
    const requestUrl = new URL(req.url);
    const sedeIdFiltro = parseSedeId(requestUrl.searchParams.get("sedeId"));

    const prestamosConsultados = await prisma.prestamoSede.findMany({
      where: esAdmin
        ? {
            estado: {
              in: ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
            },
            ...(sedeIdFiltro
              ? {
                  OR: [
                    { sedeOrigenId: sedeIdFiltro },
                    { sedeDestinoId: sedeIdFiltro },
                  ],
                }
              : {}),
          }
        : {
            OR: [
              {
                sedeOrigenId: user.sedeId,
                estado: {
                  in: ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
                },
              },
              {
                sedeDestinoId: user.sedeId,
                estado: {
                  in: ["APROBADO", "PAGO_PENDIENTE_APROBACION"],
                },
              },
            ],
          },
      orderBy: { id: "desc" },
    });
    const trasladosIphone = new Set((await obtenerTrasladosIphone(prisma, prestamosConsultados.map(prestamo => prestamo.id)))
      .map(traslado => traslado.prestamoId));
    const prestamos = prestamosConsultados.filter(prestamo => !trasladosIphone.has(prestamo.id) ||
      (puedeGestionarBodegaIphone(user) || prestamo.sedeDestinoId === user.sedeId));

    const sedeIds = Array.from(
      new Set(
        prestamos.flatMap((prestamo) => [
          prestamo.sedeOrigenId,
          prestamo.sedeDestinoId,
        ])
      )
    );

    const sedes =
      sedeIds.length > 0
        ? await prisma.sede.findMany({
            where: {
              id: {
                in: sedeIds,
              },
            },
            select: {
              id: true,
              nombre: true,
            },
          })
        : [];

    const nombresSede = new Map(sedes.map((sede) => [sede.id, sede.nombre]));

    return NextResponse.json(
      prestamos.map((prestamo) => ({
        ...prestamo,
        sedeOrigenNombre: trasladosIphone.has(prestamo.id) ? NOMBRE_BODEGA_IPHONE : etiquetaSedeAcreedora(
          prestamo.sedeOrigenId,
          nombresSede.get(prestamo.sedeOrigenId)
        ),
        sedeDestinoNombre: etiquetaSedeAcreedora(
          prestamo.sedeDestinoId,
          nombresSede.get(prestamo.sedeDestinoId)
        ),
      }))
    );
  } catch (error) {
    console.error("ERROR ALERTAS PRESTAMOS:", error);
    return NextResponse.json(
      { error: "Error cargando alertas" },
      { status: 500 }
    );
  }
}
