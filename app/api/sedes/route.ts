import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { ORDEN_CATALOGO_SEDES } from "@/lib/sedes";

export async function GET() {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json(
        { error: "No autenticado" },
        { status: 401 }
      );
    }

    const sedes = await prisma.sede.findMany({
      select: {
        id: true,
        nombre: true,
        activa: true,
        soloInventarioPorCobrar: true,
      },
      orderBy: ORDEN_CATALOGO_SEDES,
    });

    return NextResponse.json(sedes, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("ERROR LISTANDO SEDES:", error);
    return NextResponse.json(
      { error: "Error cargando sedes" },
      { status: 500 }
    );
  }
}
