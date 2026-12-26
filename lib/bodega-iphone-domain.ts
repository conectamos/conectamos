import { normalizeDateKey } from "@/lib/credit-date-utils";
import { revisarEntradasImeis } from "@/lib/inventory-imeis";

export const IPHONE_ANGIE = "IPHONE ANGIE";
export const BODEGA_IPHONE_PATH = "/dashboard/bodega-iphone";
export const LIMITE_LOTE_IPHONE = 200;
export const CONDICIONES_IPHONE = ["NUEVO", "USADO", "CPO", "ACTIVO", "REACONDICIONADO EN CAJA"] as const;

export function esNombreIphoneAngie(nombre: string) {
  return nombre.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleUpperCase("es-CO") === IPHONE_ANGIE;
}

export function etiquetaAcreedorIphone(nombre: string) {
  return esNombreIphoneAngie(nombre) ? "iPhone Angie" : nombre;
}

export type IphoneActor = { id: number; nombre: string };
export type IphoneProveedor = { id: number; nombre: string };
export type IphoneReferencia = { id: number; nombre: string };

export function normalizarReferenciaIphone(nombre: string) {
  return nombre.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export function claveReferenciaIphone(nombre: string) {
  return normalizarReferenciaIphone(nombre).normalize("NFD").replace(/\p{M}/gu, "").toLocaleUpperCase("es-CO");
}
export type IphoneCondicion = (typeof CONDICIONES_IPHONE)[number];
export type IphoneEstadoFisico = "DISPONIBLE" | "PENDIENTE_RECEPCION" | "EN_SEDE" | "VENDIDO" | "DEVUELTO";
export type IphoneEstadoFinanciero = "PENDIENTE" | "ABONO_PARCIAL" | "CANCELADO";
export type IphoneFicha = {
  referencia: string;
  capacidad: string;
  condicion: IphoneCondicion;
  bateria: number | null;
  color: string;
  costo: number;
  fechaIngreso: string;
  observaciones: string | null;
};
export type IphoneItem = IphoneFicha & {
  id: number;
  imei: string;
  estadoFisico: IphoneEstadoFisico;
  sedeId: number | null;
  sedeNombre: string | null;
  prestamoId: number | null;
  estadoFinanciero: IphoneEstadoFinanciero;
  proveedor: string | null;
  proveedorId: number | null;
  deuda: number;
  saldo: number;
  pagado: number;
  fechaDeuda: string | null;
  vencimiento: string | null;
  porRecuperar: number;
  enviado: boolean;
  puedeEditar: boolean;
  puedeRegresar: boolean;
  puedeEliminar: boolean;
  archivado: boolean;
};
export type IphoneEvento = {
  tipo: string;
  usuario: string | null;
  fecha: string;
  detalle: Record<string, unknown>;
};
export type IphoneTraslado = {
  id: number;
  equipoId: number;
  prestamoId: number;
  inventarioSedeId: number | null;
  estado: "PENDIENTE" | "RECIBIDO" | "CANCELADO" | "DEVUELTO";
};

export class IphoneError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "IphoneError";
  }
}

export function leerCuerpoIphone(valor: unknown): Record<string, unknown> {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) throw new IphoneError("Datos inválidos.");
  return valor as Record<string, unknown>;
}

export function leerTextoIphone(valor: unknown, campo: string, maximo: number) {
  const texto = typeof valor === "string" ? valor.trim() : "";
  if (!texto || texto.length > maximo) throw new IphoneError(`Revisa el campo ${campo} (máximo ${maximo} caracteres).`);
  return texto;
}

export function leerObservacionesIphone(valor: unknown) {
  if (valor == null || (typeof valor === "string" && !valor.trim())) return null;
  return leerTextoIphone(valor, "observaciones", 1000);
}

export function leerFechaIphone(valor: unknown, campo: string) {
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor) || normalizeDateKey(valor) !== valor) {
    throw new IphoneError(`Revisa la fecha de ${campo}.`);
  }
  return valor;
}

export function leerCentavosIphone(valor: unknown, campo: string, admiteCero = false) {
  const texto = typeof valor === "string" || typeof valor === "number" ? String(valor).trim() : "";
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(texto)) {
    throw new IphoneError(`Revisa ${campo}. Ingresa un valor con hasta dos decimales.`);
  }
  const [entero, decimales = ""] = texto.split(".");
  const centavos = Number(entero) * 100 + Number(decimales.padEnd(2, "0"));
  if (!admiteCero && !centavos) throw new IphoneError(`El valor de ${campo} debe ser mayor que cero.`);
  return centavos;
}

export function leerFichaIphone(body: Record<string, unknown>): IphoneFicha {
  const condicion = CONDICIONES_IPHONE.find((opcion) => opcion === body.condicion);
  if (!condicion) throw new IphoneError("Selecciona la condición del equipo.");
  const bateria = body.bateria;
  const sinBateria = bateria == null || bateria === "";
  if (sinBateria && condicion !== "NUEVO") {
    throw new IphoneError("La batería solo puede quedar vacía para equipos nuevos sellados.");
  }
  if (!sinBateria && (typeof bateria !== "number" || !Number.isInteger(bateria) || bateria < 0 || bateria > 100)) {
    throw new IphoneError("La batería debe ser un porcentaje entre 0 y 100. Solo puede quedar vacía para equipos nuevos sellados.");
  }
  return {
    referencia: leerTextoIphone(body.referencia, "referencia", 160),
    capacidad: leerTextoIphone(body.capacidad, "capacidad", 40),
    condicion,
    bateria: typeof bateria === "number" ? bateria : null,
    color: leerTextoIphone(body.color, "color", 80),
    costo: leerCentavosIphone(body.costo, "costo", true) / 100,
    fechaIngreso: leerFechaIphone(body.fechaIngreso, "ingreso"),
    observaciones: leerObservacionesIphone(body.observaciones),
  };
}

export function leerImeisIphone(valor: unknown) {
  if (!Array.isArray(valor) || !valor.length || valor.length > LIMITE_LOTE_IPHONE) {
    throw new IphoneError(`Ingresa entre 1 y ${LIMITE_LOTE_IPHONE} IMEI.`);
  }
  const revision = revisarEntradasImeis(valor);
  if (revision.incorrectos || revision.repetidos) {
    throw new IphoneError("Cada IMEI debe tener exactamente 15 dígitos y aparecer una sola vez en el lote.");
  }
  return revision.imeisValidos.sort();
}

export function leerIdIphone(valor: unknown) {
  if (typeof valor !== "number" || !Number.isInteger(valor) || valor < 1 || valor > 2147483647) {
    throw new IphoneError("Identificador de equipo, sede o proveedor inválido.");
  }
  return valor;
}

export function leerLoteIphone<T>(valor: unknown, leer: (item: unknown) => T) {
  if (!Array.isArray(valor) || !valor.length || valor.length > LIMITE_LOTE_IPHONE) {
    throw new IphoneError(`Selecciona entre 1 y ${LIMITE_LOTE_IPHONE} equipos.`);
  }
  return valor.map(leer);
}

export function leerClaveIphone(valor: unknown) {
  if (typeof valor !== "string" || !/^[a-zA-Z0-9_-]{8,160}$/.test(valor)) {
    throw new IphoneError("Falta la clave del intento. Actualiza la página y conserva los datos de la operación.");
  }
  return valor;
}
