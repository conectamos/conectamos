import { esNombreIphoneAngie, type IphoneCondicion, type IphoneItem } from "@/lib/bodega-iphone-domain";
import { shiftDateKey } from "@/lib/credit-date-utils";

export const conditionLabels = {
  NUEVO: "Nuevo",
  USADO: "Usado",
  CPO: "CPO",
  ACTIVO: "Activo",
  "REACONDICIONADO EN CAJA": "Reacondicionado en caja",
} satisfies Record<IphoneCondicion, string>;

export const physicalLabels = {
  DISPONIBLE: "Disponible en bodega",
  PENDIENTE_RECEPCION: "Pendiente de recepción",
  EN_SEDE: "En sede",
  VENDIDO: "Vendido",
  DEVUELTO: "Devuelto",
};

export const financialLabels = {
  PENDIENTE: "Pendiente por pagar",
  ABONO_PARCIAL: "Abono parcial",
  CANCELADO: "Pagado",
};

export const dueLabels = {
  cancelada: "Pagada",
  vigente: "Vigente",
  proxima: "Próxima a vencer",
  vencida: "Vencida",
};

export function dueStatus(item: IphoneItem, today: string): keyof typeof dueLabels {
  if (item.saldo <= 0) return "cancelada";
  if (!item.vencimiento) return "vigente";
  if (item.vencimiento < today) return "vencida";
  return item.vencimiento <= shiftDateKey(today, 5) ? "proxima" : "vigente";
}

export function available(item: IphoneItem) {
  return !item.archivado && (item.estadoFisico === "DISPONIBLE" || item.estadoFisico === "DEVUELTO");
}

export function sedeDestinoActual(item: IphoneItem): string | null {
  if (item.archivado || item.estadoFisico === "DISPONIBLE" || item.estadoFisico === "DEVUELTO") return null;
  return item.sedeNombre?.trim() || (item.sedeId != null ? `Sede #${item.sedeId}` : null);
}

export function purchaseSupplierLabel(supplier: string | null) {
  const name = supplier?.trim();
  return name && !esNombreIphoneAngie(name) ? name : "Sin confirmar";
}

const displayDate = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeZone: "UTC" });

export function dateLabel(date: string) {
  return displayDate.format(new Date(`${date}T00:00:00Z`));
}

export async function iphoneRequest<T>(options?: RequestInit, query = ""): Promise<T> {
  const response = await fetch(`/api/bodega-iphone${query}`, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error || "No se pudo completar la solicitud. Reintenta.");
  }
  return data as T;
}

export function iphonePost<T>(payload: object) {
  return iphoneRequest<T>({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function exportInventory(items: IphoneItem[], today: string) {
  const { utils, writeFile } = await import("xlsx");
  const rows = items.map((item) => ({
    IMEI: String(item.imei),
    Referencia: item.referencia,
    Capacidad: item.capacidad,
    Condición: item.condicion,
    "Batería (%)": item.bateria ?? "",
    Color: item.color,
    "Costo (COP)": item.costo,
    "Fecha de ingreso": item.fechaIngreso,
    Sede: sedeDestinoActual(item) || "Bodega iPhone",
    "Sede destino actual": sedeDestinoActual(item) ?? "Sin envío activo",
    "Estado físico": item.archivado ? "Eliminado" : physicalLabels[item.estadoFisico],
    "Proveedor de compra": purchaseSupplierLabel(item.proveedor),
    "Estado de pago al proveedor": financialLabels[item.estadoFinanciero],
    "Valor de la deuda (COP)": item.deuda,
    "Pagado al proveedor (COP)": item.pagado,
    "Saldo con el proveedor (COP)": item.saldo,
    "Fecha de la deuda": item.fechaDeuda ?? "",
    "Vencimiento de la compra": item.vencimiento ?? "",
    "Estado del vencimiento": item.vencimiento ? dueLabels[dueStatus(item, today)] : "",
    "Envío a sede": item.prestamoId ?? "",
    "Por recuperar de sede (COP)": item.porRecuperar,
    Observaciones: item.observaciones ?? "",
  }));
  const sheet = utils.json_to_sheet(rows);
  sheet["!cols"] = [19, 28, 14, 12, 14, 18, 16, 18, 21, 25, 25, 28, 27, 27, 28, 30, 19, 24, 25, 15, 28, 38].map((wch) => ({ wch }));
  if (sheet["!ref"]) sheet["!autofilter"] = { ref: sheet["!ref"] };
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, "Bodega iPhone");
  writeFile(book, `bodega-iphone-${today}.xlsx`);
}
