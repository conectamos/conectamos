import { prepararFacturacionVenta } from "@/lib/iva-facturacion";
import type { Prisma } from "@/app/generated/prisma/client";
import { fechaBogota, type ReglaIva, type VentaFiscal } from "@/lib/iva";

type Db = Prisma.TransactionClient;

export async function reglaVigente(tx: Db, categoria: string, fecha: string) {
  const [regla] = await tx.$queryRaw<ReglaIva[]>`
    SELECT "id", "categoria", "desde"::text, "tratamiento", "porcentaje"::float8,
           "impuestoSiigoId", "codigoSiigo"
    FROM "ReglaIva" WHERE "categoria" = ${categoria} AND "desde" <= ${fecha}::date
    ORDER BY "desde" DESC LIMIT 1
  `;
  return regla ?? null;
}

export async function listarReglas(tx: Db) {
  return tx.$queryRaw<ReglaIva[]>`
    SELECT "id", "categoria", "desde"::text, "tratamiento", "porcentaje"::float8,
           "impuestoSiigoId", "codigoSiigo", "autor", "motivo", "creadoEn"::text
    FROM "ReglaIva" ORDER BY "desde" DESC, "id" DESC
  `;
}

export async function guardarVentaFiscal(tx: Db, venta: VentaFiscal, sedeId: number, autor: string) {
  const detalle = prepararFacturacionVenta(venta);
  await tx.$executeRaw`
    INSERT INTO "VentaFiscal" ("ventaId","registroId","sedeId","fecha","total","neto","iva","utilidad","detalle","autor")
    VALUES (${venta.ventaId},${venta.registroId},${sedeId},${venta.fecha}::date,
            ${venta.total},${venta.neto},${venta.iva},${venta.utilidad},${JSON.stringify(detalle)}::jsonb,${autor})
  `;
}

export async function obtenerVentaFiscal(tx: Db, registroId: number): Promise<VentaFiscal | null> {
  const [venta] = await tx.$queryRaw<{detalle: VentaFiscal}[]>`
    SELECT "detalle" FROM "VentaFiscal" WHERE "registroId" = ${registroId}
  `;
  return venta?.detalle ?? null;
}

export async function registrarReversionFiscal(tx: Db, registroId: number, usuario: string, motivo: string, fecha = fechaBogota()) {
  await tx.$executeRaw`
    INSERT INTO "ReversionFiscal" ("ventaId","fecha","autor","motivo")
    SELECT "ventaId", ${fecha}::date, ${usuario}, ${motivo}
    FROM "VentaFiscal" WHERE "registroId" = ${registroId}
    ON CONFLICT ("ventaId") DO NOTHING
  `;
}
