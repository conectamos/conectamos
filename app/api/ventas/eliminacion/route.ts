import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { consultarEliminacionVenta, VentaEliminacionError } from "@/lib/venta-eliminacion";

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  try {
    const id = Number(new URL(req.url).searchParams.get("id"));
    return NextResponse.json(await consultarEliminacionVenta(user, id), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof VentaEliminacionError)
      return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("ERROR CONSULTA ELIMINACIÓN VENTA");
    return NextResponse.json({ error: "No se pudo consultar la venta." }, { status: 500 });
  }
}
