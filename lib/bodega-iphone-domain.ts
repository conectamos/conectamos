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
  compra?: import("@/lib/iva-compras").CompraInventario | null;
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

function leerCondicionIphone(valor: unknown) {
  const condicion = CONDICIONES_IPHONE.find((opcion) => opcion === valor);
  if (!condicion) throw new IphoneError("Selecciona la condición del equipo.");
  return condicion;
}

function leerBateriaIphone(valor: unknown): number | null {
  if (valor == null || valor === "") return null;
  if (typeof valor !== "number" || !Number.isInteger(valor) || valor < 0 || valor > 100) {
    throw new IphoneError("La batería debe ser un porcentaje entre 0 y 100. Solo puede quedar vacía para equipos nuevos sellados.");
  }
  return valor;
}

export function validarBateriaIphone(condicion: IphoneCondicion, bateria: number | null) {
  if (bateria == null && condicion !== "NUEVO") {
    throw new IphoneError("La batería solo puede quedar vacía para equipos nuevos sellados.");
  }
}

const lectoresFichaIphone = {
  referencia: (valor) => leerTextoIphone(valor, "referencia", 160),
  capacidad: (valor) => leerTextoIphone(valor, "capacidad", 40),
  condicion: leerCondicionIphone,
  bateria: leerBateriaIphone,
  color: (valor) => leerTextoIphone(valor, "color", 80),
  costo: (valor) => leerCentavosIphone(valor, "costo", true) / 100,
  fechaIngreso: (valor) => leerFechaIphone(valor, "ingreso"),
  observaciones: leerObservacionesIphone,
} satisfies { [Campo in keyof IphoneFicha]: (valor: unknown) => IphoneFicha[Campo] };

export function leerFichaIphone(body: Record<string, unknown>): IphoneFicha {
  const condicion = lectoresFichaIphone.condicion(body.condicion);
  const bateria = lectoresFichaIphone.bateria(body.bateria);
  validarBateriaIphone(condicion, bateria);
  return {
    referencia: lectoresFichaIphone.referencia(body.referencia),
    capacidad: lectoresFichaIphone.capacidad(body.capacidad),
    condicion,
    bateria,
    color: lectoresFichaIphone.color(body.color),
    costo: lectoresFichaIphone.costo(body.costo),
    fechaIngreso: lectoresFichaIphone.fechaIngreso(body.fechaIngreso),
    observaciones: lectoresFichaIphone.observaciones(body.observaciones),
  };
}

export function leerCambiosFichaIphone(valor: unknown): Partial<IphoneFicha> {
  const cambios = leerCuerpoIphone(valor);
  const campos = Object.keys(cambios);
  if (!campos.length) throw new IphoneError("Selecciona al menos un campo para editar.");
  if (campos.some((campo) => !Object.prototype.hasOwnProperty.call(lectoresFichaIphone, campo))) {
    throw new IphoneError("La edición masiva contiene campos que no se pueden modificar.");
  }
  return Object.fromEntries(
    (campos as (keyof IphoneFicha)[]).map((campo) => [campo, lectoresFichaIphone[campo](cambios[campo])]),
  ) as Partial<IphoneFicha>;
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

export function leerIdsIphone(valor: unknown) {
  const ids = leerLoteIphone(valor, leerIdIphone).sort((a, b) => a - b);
  if (new Set(ids).size !== ids.length) {
    throw new IphoneError("Cada equipo debe aparecer una sola vez en el lote.");
  }
  return ids;
}

export function leerClaveIphone(valor: unknown) {
  if (typeof valor !== "string" || !/^[a-zA-Z0-9_-]{8,160}$/.test(valor)) {
    throw new IphoneError("Falta la clave del intento. Actualiza la página y conserva los datos de la operación.");
  }
  return valor;
}
