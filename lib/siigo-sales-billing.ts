import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { ensureSystemConfigSchema } from "@/lib/vendor-welcome-message";

const CONFIG_KEY = "siigo.facturacionVentas";
let configReady: Promise<void> | undefined;

export function ensureSiigoSalesBillingConfig() {
  configReady ??= (async () => {
    await ensureSystemConfigSchema();
    await prisma.$executeRaw`
      INSERT INTO "ConfiguracionSistema" ("clave", "valor")
      VALUES (${CONFIG_KEY}, 'null'::jsonb)
      ON CONFLICT ("clave") DO NOTHING
    `;
  })().catch((error) => {
    configReady = undefined;
    throw error;
  });
  return configReady;
}

export async function leerFacturacionVentasSiigo(tx?: Prisma.TransactionClient) {
  if (!tx) await ensureSiigoSalesBillingConfig();
  const rows = tx
    // Keep the sale and a concurrent change of the switch in a definite order.
    ? await tx.$queryRaw<{ valor: unknown }[]>`
        SELECT "valor" FROM "ConfiguracionSistema" WHERE "clave" = ${CONFIG_KEY} FOR SHARE
      `
    : await prisma.$queryRaw<{ valor: unknown }[]>`
        SELECT "valor" FROM "ConfiguracionSistema" WHERE "clave" = ${CONFIG_KEY}
      `;

  const valor = rows[0]?.valor;
  if (typeof valor === "boolean") return valor;
  return ["1", "true", "si", "yes", "on"].includes(
    String(process.env.SIIGO_AUTO_INVOICE_ON_SALE || "").trim().toLowerCase()
  );
}

export async function guardarFacturacionVentasSiigo(habilitada: boolean, usuario: string) {
  await ensureSiigoSalesBillingConfig();
  await prisma.$executeRaw`
    UPDATE "ConfiguracionSistema"
    SET "valor" = to_jsonb(${habilitada}::boolean), "updatedAt" = CURRENT_TIMESTAMP, "updatedBy" = ${usuario}
    WHERE "clave" = ${CONFIG_KEY}
  `;
}
