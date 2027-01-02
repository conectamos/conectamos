import type { Prisma } from "@/app/generated/prisma/client";

export type DatosCompra = {
  fechaAdquisicion: string;
  tratamiento: string;
  conIva?: boolean;
  recuperacion?: "NINGUNA" | "TOTAL" | "PARCIAL";
  ivaProveedor: string;
  ivaDescontable: string;
  soporte: string;
};

export type CompraInventario = {
  fechaAdquisicion: string;
  tratamiento: string;
  base: number;
  ivaProveedor: number;
  ivaDescontable: number;
  total: number;
  costoContable: number;
  soporte: string;
};

type Origen = "PRINCIPAL" | "SEDE" | "IPHONE";
type Tx = Prisma.TransactionClient;
export class ErrorCompra extends Error {}

function centavos(valor: unknown, campo: string) {
  const s = typeof valor === "string" || typeof valor === "number" ? String(valor).trim() : "";
  const partes = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!partes) throw new ErrorCompra(`Revisa ${campo}. Ingresa pesos sin separadores de miles y hasta dos decimales.`);
  return Number(partes[1]) * 100 + Number((partes[2] || "").padEnd(2, "0"));
}

// El costo de entrada es el total por equipo. El rango de centavos admite
// multiplicar por 19 sin perder precisión. Redondeamos una sola vez por IMEI.
export function ivaIncluidoCompra(costo: unknown): number {
  return Math.round(centavos(costo, "el costo total") * 19 / 119) / 100;
}

// El ingreso común de bodega y sedes usa el selector del 19 %. Otros flujos
// pueden seguir transcribiendo el importe exacto del soporte con validarCompra.
export function validarCompraEquipo(datos: unknown, costo: unknown, numeroFactura?: string): CompraInventario {
  const compra = validarCompra(datos, costo, numeroFactura);
  const { conIva = false, recuperacion = "NINGUNA" } = datos as DatosCompra;
  const gravada = compra.tratamiento === "GRAVADA";
  if (conIva !== gravada) {
    throw new ErrorCompra("Confirma si el costo incluye IVA y revisa el tratamiento de compra.");
  }
  if (gravada && compra.ivaProveedor !== ivaIncluidoCompra(compra.total)) {
    throw new ErrorCompra("El IVA del proveedor debe corresponder al 19 % incluido en el costo total.");
  }
  const descuentoValido =
    (recuperacion === "NINGUNA" && compra.ivaDescontable === 0) ||
    (recuperacion === "TOTAL" && gravada && compra.ivaDescontable === compra.ivaProveedor) ||
    (recuperacion === "PARCIAL" && compra.ivaDescontable > 0 && compra.ivaDescontable < compra.ivaProveedor);
  if (!descuentoValido) {
    throw new ErrorCompra("Confirma la parte descontable del IVA según el soporte de compra.");
  }
  return compra;
}

// La tarifa de venta no determina el impuesto que consta en la factura de compra.
export function validarCompra(datos: unknown, costo: unknown, numeroFactura?: string): CompraInventario {
  if (!datos || typeof datos !== "object" || Array.isArray(datos)) throw new ErrorCompra("Registra los datos de compra por equipo.");
  const { fechaAdquisicion, tratamiento, ivaProveedor, ivaDescontable, soporte } = datos as DatosCompra;
  if (typeof fechaAdquisicion !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(fechaAdquisicion) ||
      !Number.isFinite(Date.parse(fechaAdquisicion)) || new Date(fechaAdquisicion).toISOString().slice(0, 10) !== fechaAdquisicion) {
    throw new ErrorCompra("Revisa la fecha de adquisición.");
  }
  const hoy = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota" }).format(new Date());
  if (fechaAdquisicion > hoy) throw new ErrorCompra("La fecha de adquisición no puede ser futura.");
  if (!["GRAVADA", "EXCLUIDA", "EXENTA", "NO_SUJETA"].includes(tratamiento)) throw new ErrorCompra("Selecciona el tratamiento de la compra.");
  const documento = (numeroFactura ?? (typeof soporte === "string" ? soporte : "")).trim();
  if (!documento || documento.length > 120) throw new ErrorCompra("Ingresa el número del soporte de compra, máximo 120 caracteres.");
  const total = centavos(costo, "el costo total");
  const pagado = centavos(ivaProveedor, "el IVA del proveedor");
  const descontable = centavos(ivaDescontable, "el IVA descontable");
  if (total <= pagado) throw new ErrorCompra("El costo total debe ser mayor al IVA del proveedor.");
  if ((tratamiento === "GRAVADA") !== (pagado > 0)) throw new ErrorCompra("Solo las compras gravadas deben tener IVA positivo.");
  if (descontable > pagado) throw new ErrorCompra("El IVA descontable no puede exceder el IVA del proveedor.");
  return {
    fechaAdquisicion, tratamiento, soporte: documento, base: (total - pagado) / 100, total: total / 100,
    ivaProveedor: pagado / 100, ivaDescontable: descontable / 100, costoContable: (total - descontable) / 100,
  };
}

export async function registrarCompras(tx: Tx, entrada: {
  origen: Origen; usuarioId: number; sedeId?: number; proveedor: string;
  equipos: { id: number; imei: string }[]; compra: CompraInventario;
}) {
  const { origen, equipos, compra } = entrada;
  if (!equipos.length) throw new ErrorCompra("Faltan equipos para registrar la adquisición.");
  const registros = await tx.$queryRaw<{ id: number; origenId: number }[]>`
    INSERT INTO "IvaCompra" (origen, "origenId", imei, "sedeId", proveedor, soporte, "fechaAdquisicion",
      tratamiento, base, "ivaProveedor", "ivaDescontable", "usuarioId")
    SELECT ${origen}, e.id, e.imei, ${entrada.sedeId ?? null}::integer, ${entrada.proveedor}, ${compra.soporte},
      ${compra.fechaAdquisicion}::date, ${compra.tratamiento}, ${compra.base}::numeric, ${compra.ivaProveedor}::numeric,
      ${compra.ivaDescontable}::numeric, ${entrada.usuarioId}::integer
    FROM jsonb_to_recordset(${JSON.stringify(equipos)}::jsonb) AS e(id integer, imei text)
    ON CONFLICT DO NOTHING
    RETURNING id, "origenId"
  `;
  if (registros.length !== equipos.length) {
    throw new ErrorCompra("Ya existe una adquisición para este IMEI y soporte de proveedor. Revisa el lote.");
  }
  const vinculos = JSON.stringify(registros);
  const cantidad = origen === "SEDE"
    ? await tx.$executeRaw`UPDATE "InventarioSede" i SET "ivaCompraId" = c.id
        FROM jsonb_to_recordset(${vinculos}::jsonb) AS c(id integer, "origenId" integer)
        WHERE i.id = c."origenId" AND i."ivaCompraId" IS NULL AND i."sedeId" = ${entrada.sedeId}`
    : origen === "PRINCIPAL"
      ? await tx.$executeRaw`UPDATE "InventarioPrincipal" i SET "ivaCompraId" = c.id
          FROM jsonb_to_recordset(${vinculos}::jsonb) AS c(id integer, "origenId" integer)
          WHERE i.id = c."origenId" AND i."ivaCompraId" IS NULL`
      : await tx.$executeRaw`UPDATE "BodegaIphoneEquipo" i SET "ivaCompraId" = c.id
          FROM jsonb_to_recordset(${vinculos}::jsonb) AS c(id integer, "origenId" integer)
          WHERE i.id = c."origenId" AND i."ivaCompraId" IS NULL`;
  if (cantidad !== equipos.length) throw new ErrorCompra("No se pudieron vincular todas las adquisiciones. Revisa el lote.");
}

export async function costoContableInventario(tx: Tx, inventarioSedeId: number, costo: number): Promise<number> {
  const [fila] = await tx.$queryRaw<{ costoContable: string | null }[]>`
    SELECT c."costoContable"::text AS "costoContable" FROM "InventarioSede" i
    LEFT JOIN "IvaCompra" c ON c.id = i."ivaCompraId" WHERE i.id = ${inventarioSedeId}
  `;
  return fila?.costoContable == null ? costo : Number(fila.costoContable);
}

export async function comprasPorEquipo(tx: Pick<Tx, "$queryRaw">, origen: Origen, ids: number[]) {
  if (!ids.length) return new Map<number, CompraInventario>();
  const filas = await tx.$queryRaw<(CompraInventario & { equipoId: number })[]>`
    WITH vinculados AS (
      SELECT id, "ivaCompraId" FROM "InventarioSede" WHERE ${origen}::text = 'SEDE'
      UNION ALL SELECT id, "ivaCompraId" FROM "InventarioPrincipal" WHERE ${origen}::text = 'PRINCIPAL'
      UNION ALL SELECT id, "ivaCompraId" FROM "BodegaIphoneEquipo" WHERE ${origen}::text = 'IPHONE'
    )
    SELECT i.id AS "equipoId", to_char(c."fechaAdquisicion", 'YYYY-MM-DD') AS "fechaAdquisicion",
      c.tratamiento, c.soporte, c.base::float8, c.total::float8, c."ivaProveedor"::float8,
      c."ivaDescontable"::float8, c."costoContable"::float8
    FROM vinculados i JOIN "IvaCompra" c ON c.id = i."ivaCompraId"
    WHERE i.id IN (SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  return new Map(filas.map(({ equipoId, ...compra }) => [equipoId, compra]));
}
