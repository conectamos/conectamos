export const NOMBRE_SEDE_BODEGA = "BODEGA PRINCIPAL";
export const PROVEEDOR_FINSER = "Proveedor Finser";
export const ESTADO_INVENTARIO_PRESTAMO = "PRESTAMO";
export const ESTADO_INVENTARIO_PRESTAMO_PAGO = "PRESTAMO_PAGO";
export const ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR =
  "PRESTAMO_POR_ACEPTAR";

export class SolicitudPagoPrestamoModificadoError extends Error {
  constructor() {
    super("El prestamo cambio de estado. Actualiza la pagina e intentalo de nuevo.");
  }
}

const PROVEEDOR_KEYWORDS = [
  "PROVEEDOR",
  "FINSER",
  "BUNQUER",
  "TECNOSUPER",
  "IPHONE ANGIE",
  "EMOVIL",
  "POLLO",
  "ANDRES",
  "EMMATECH",
  "COMUNICARIBE",
  "HOLA PLAZA",
  "CONMOVIL",
  "CORBETA",
  "OPORTUNIDADES",
];

function normalizarTexto(valor: string | null | undefined) {
  return String(valor || "").trim().toUpperCase();
}

export function normalizarEstadoFinanciero(
  estado: string | null | undefined
) {
  return normalizarTexto(estado);
}

export function normalizarEstadoInventario(
  estado: string | null | undefined
) {
  return normalizarTexto(estado);
}

export function esEstadoInventarioPrestamo(
  estado: string | null | undefined
) {
  return normalizarEstadoInventario(estado) === ESTADO_INVENTARIO_PRESTAMO;
}

export function esEstadoInventarioPrestamoPorAceptar(
  estado: string | null | undefined
) {
  return (
    normalizarEstadoInventario(estado) ===
    ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR
  );
}

export function esEstadoInventarioBloqueadoPorPrestamo(
  estado: string | null | undefined
) {
  return (
    esEstadoInventarioPrestamo(estado) ||
    esEstadoInventarioPrestamoPorAceptar(estado)
  );
}

export function esEstadoInventarioSoloTrazabilidad(
  estado: string | null | undefined
) {
  const normalizado = normalizarEstadoInventario(estado);

  return (
    normalizado === "TRASLADO" ||
    normalizado === ESTADO_INVENTARIO_PRESTAMO_PAGO
  );
}

export function esRegistroDestinoBloqueanteParaPrestamo(
  estado: string | null | undefined
) {
  return !esEstadoInventarioSoloTrazabilidad(estado);
}

export function etiquetaEstadoInventario(
  estado: string | null | undefined
) {
  const normalizado = normalizarEstadoInventario(estado);

  if (normalizado === ESTADO_INVENTARIO_PRESTAMO_POR_ACEPTAR) {
    return "PRESTAMO POR ACEPTAR";
  }

  if (normalizado === ESTADO_INVENTARIO_PRESTAMO_PAGO) {
    return "PRESTAMO PAGO";
  }

  return normalizado || "-";
}

export function esEstadoDeuda(estado: string | null | undefined) {
  return normalizarEstadoFinanciero(estado) === "DEUDA";
}

export function etiquetaSedeAcreedora(
  sedeId: number,
  sedeNombre?: string | null
) {
  const nombre = String(sedeNombre || "").trim();
  return nombre || "Sede sin configurar";
}

export function esDeudaEntreSedes(deboA: string | null | undefined) {
  const acreedor = normalizarTexto(deboA);

  if (!acreedor) {
    return false;
  }

  return !esDeudaProveedor(acreedor);
}

function normalizarProveedorPago(deboA: string | null | undefined) {
  return String(deboA || "").normalize("NFKD").replace(/\p{M}/gu, "")
    .trim().replace(/\s+/g, " ").toUpperCase()
    .replace(/^PROVEEDOR\s+/, "");
}

export function esAcreedorPagoIphoneAngie(deboA: string | null | undefined) {
  const nombre = normalizarProveedorPago(deboA);
  return nombre === "IPHONE ANGIE" || nombre === "ANGIE";
}

export function esAcreedorPagoFinser(deboA: string | null | undefined) {
  return normalizarProveedorPago(deboA) === "FINSER";
}

export function esProveedorPagoRequiereAprobacion(deboA: string | null | undefined) {
  return esAcreedorPagoIphoneAngie(deboA) || esAcreedorPagoFinser(deboA);
}

export function esDeudaProveedor(deboA: string | null | undefined) {
  const acreedor = normalizarTexto(deboA);

  if (!acreedor) {
    return false;
  }

  return esProveedorPagoRequiereAprobacion(deboA) || PROVEEDOR_KEYWORDS.some((keyword) => acreedor.includes(keyword));
}

export function esProveedorFinser(deboA: string | null | undefined) {
  return normalizarTexto(deboA).includes("FINSER");
}

export function resolverFinanzasDestinoPrestamo(params: {
  estadoFinanciero: string | null | undefined;
  deboA: string | null | undefined;
  sedeOrigenId: number;
  sedeOrigenNombre?: string | null | undefined;
  trasladaDeudaProveedor?: boolean;
}) {
  if (esEstadoDeuda(params.estadoFinanciero)) {
    const acreedorActual = String(params.deboA || "").trim();

    return {
      estadoFinanciero: "DEUDA",
      deboA:
        esDeudaProveedor(acreedorActual) && !params.trasladaDeudaProveedor
          ? etiquetaSedeAcreedora(params.sedeOrigenId, params.sedeOrigenNombre)
          : acreedorActual ||
            etiquetaSedeAcreedora(params.sedeOrigenId, params.sedeOrigenNombre),
    };
  }

  return {
    estadoFinanciero: "DEUDA",
    deboA: etiquetaSedeAcreedora(params.sedeOrigenId, params.sedeOrigenNombre),
  };
}
