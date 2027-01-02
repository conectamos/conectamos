import { NextResponse } from "next/server";
import { esAdministradorCentral } from "@/lib/access-control";
import { crearGastoCartera } from "@/lib/cartera-expense-registration";
import { requireFinancialAccess } from "@/lib/financial-access";
import prisma from "@/lib/prisma";

type Solicitud = {
  requestId: string; importe: number; sedeId: number | null;
  soporte: string | null; motivo: string | null;
};
type Pago = Solicitud & { id: number; usuarioId: number };
type Gasto = { id: number; sedeId: number; valor: number };

class ErrorAbono extends Error {
  constructor(readonly codigo: string, mensaje: string, readonly status = 400) {
    super(mensaje);
  }
}

function texto(valor: unknown, limite: number): string | null {
  if (valor == null) return null;
  if (typeof valor !== "string" || valor.trim().length > limite || valor.includes("\0")) {
    throw new ErrorAbono("SOLICITUD_INVALIDA", "Revisa el soporte y la observación del pago.");
  }
  return valor.trim() || null;
}

function validar(body: unknown): Solicitud {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ErrorAbono("SOLICITUD_INVALIDA", "Revisa los datos del abono.");
  }
  const { requestId, importe, sedeId, soporte, motivo } = body as Record<string, unknown>;
  if (typeof requestId !== "string" ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(requestId)) {
    throw new ErrorAbono("SOLICITUD_INVALIDA", "Falta un identificador válido para el intento.");
  }
  if (typeof importe !== "number" || !Number.isFinite(importe) || importe <= 0 ||
      importe > 999999999999.99 || Math.round(importe * 100) / 100 !== importe) {
    throw new ErrorAbono("IMPORTE_INVALIDO", "Ingresa un importe positivo con hasta dos decimales.");
  }
  if (sedeId != null && (typeof sedeId !== "number" || !Number.isInteger(sedeId) ||
      sedeId <= 0 || sedeId > 2147483647)) {
    throw new ErrorAbono("SEDE_INVALIDA", "La sede elegida no es válida.");
  }
  return { requestId, importe, sedeId: sedeId ?? null, soporte: texto(soporte, 120), motivo: texto(motivo, 250) };
}

async function registrar(usuarioId: number, datos: Solicitud) {
  const { requestId, sedeId, importe, soporte, motivo } = datos;
  return prisma.$transaction(async tx => {
    // Los pagos globales y de sede consumen el mismo saldo. Bloquear antes
    // de revisar el intento y releer los saldos con la última confirmación.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('conectamos:iva:pago-cartera', 0))`;
    const [anterior] = await tx.$queryRaw<Pago[]>`
      SELECT id, "usuarioId", "sedeId", importe::float8 AS importe, soporte, motivo
      FROM "IvaPago" WHERE "requestId" = ${requestId}::uuid
    `;
    if (anterior) {
      if (anterior.usuarioId !== usuarioId || anterior.sedeId !== sedeId ||
          anterior.importe !== importe || anterior.soporte !== soporte || anterior.motivo !== motivo) {
        throw new ErrorAbono("IDEMPOTENCIA_CONFLICTO", "Este intento ya se registró con otros datos.", 409);
      }
      const items = await tx.$queryRaw<Gasto[]>`
        SELECT "gastoId" AS id, "sedeId", valor::float8 AS valor
        FROM "IvaPagoCartera" WHERE "pagoId" = ${anterior.id} ORDER BY "sedeId"
      `;
      return { pagoId: anterior.id, importe, items, replayed: true };
    }
    if (soporte) {
      const [usado] = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM "IvaPago" WHERE lower(btrim(soporte)) = lower(btrim(${soporte}::text))
      `;
      if (usado) throw new ErrorAbono("SOPORTE_DUPLICADO", "Este soporte ya está vinculado a otro pago de IVA.", 409);
    }
    if (sedeId !== null && !await tx.sede.findUnique({ where: { id: sedeId }, select: { id: true } })) {
      throw new ErrorAbono("SEDE_INVALIDA", "La sede elegida no existe.", 404);
    }
    const saldos = await tx.$queryRaw<{ sedeId: number | null; centavos: string }[]>`
      SELECT "sedeId", (saldo * 100)::bigint::text AS centavos
      FROM "IvaSaldoAcumulado" ORDER BY "sedeId"
    `;
    const global = saldos.reduce((suma, fila) => suma + BigInt(fila.centavos), BigInt(0));
    let restante = BigInt(Math.round(importe * 100));
    const distribucion: { sedeId: number; valor: number }[] = [];
    if (restante <= global) {
      // Los créditos centrales limitan el abono global. Solo se reparte entre
      // sedes con saldo positivo, en orden estable y sin fracciones de centavo.
      for (const fila of saldos) {
        if (fila.sedeId === null || (sedeId !== null && fila.sedeId !== sedeId)) continue;
        const saldo = BigInt(fila.centavos);
        if (saldo <= 0) continue;
        const parte = saldo < restante ? saldo : restante;
        distribucion.push({ sedeId: fila.sedeId, valor: Number(parte) / 100 });
        restante -= parte;
        if (restante === BigInt(0)) break;
      }
    }
    if (restante !== BigInt(0)) {
      throw new ErrorAbono("SALDO_INSUFICIENTE", "El abono supera el IVA pendiente de la sede o del consolidado. Actualiza el panel.", 409);
    }
    const [pago] = await tx.$queryRaw<{ id: number }[]>`
      INSERT INTO "IvaPago" ("requestId", "usuarioId", "sedeId", importe, soporte, motivo)
      VALUES (${requestId}::uuid, ${usuarioId}, ${sedeId}::int, ${importe.toFixed(2)}::numeric, ${soporte}, ${motivo})
      RETURNING id
    `;
    const items: Gasto[] = [];
    for (const parte of distribucion) {
      const gasto = await crearGastoCartera(tx, { ...parte, observacion: `Pago IVA #${pago.id}` });
      await tx.$executeRaw`
        INSERT INTO "IvaPagoCartera" ("pagoId", "sedeId", "gastoId", valor)
        VALUES (${pago.id}, ${parte.sedeId}, ${gasto.id}, ${parte.valor.toFixed(2)}::numeric)
      `;
      items.push({ id: gasto.id, ...parte });
    }
    return { pagoId: pago.id, importe, items, replayed: false };
  }, { isolationLevel: "ReadCommitted", maxWait: 10_000, timeout: 20_000 });
}

export async function POST(req: Request) {
  try {
    const acceso = await requireFinancialAccess();
    if (!acceso.ok) return acceso.response;
    if (!acceso.esAdmin || !esAdministradorCentral(acceso.user)) {
      throw new ErrorAbono("SIN_PERMISO", "Solo la administración central puede registrar pagos de IVA.", 403);
    }
    const datos = validar(await req.json().catch(() => null));
    const registro = await registrar(acceso.user.id, datos);
    return NextResponse.json({
      ok: true, ...registro,
      mensaje: registro.replayed ? "Este pago ya estaba registrado en cartera." : "Pago de IVA registrado en cartera.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ErrorAbono) {
      return NextResponse.json({ error: error.message, codigo: error.codigo }, { status: error.status });
    }
    console.error("Error registrando pago de IVA en cartera", error);
    return NextResponse.json({
      codigo: "PAGO_NO_CONFIRMADO",
      error: "No se pudo confirmar el registro. Reintenta con la misma solicitud.",
    }, { status: 500 });
  }
}
