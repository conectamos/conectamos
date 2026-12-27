import type { Column } from "exceljs";
import { esSedeBodegaPrincipal } from "@/lib/access-control";
import { esSedeVentas } from "@/lib/sedes";

export const FACTURACION_BASE_DATOS_COLUMNAS = [
  { header: "CEDULA", key: "cedula", width: 18, style: { numFmt: "@" } },
  { header: "NOMBRE", key: "nombre", width: 34 },
  { header: "REFERENCIA", key: "referencia", width: 34 },
  { header: "IMEI", key: "imei", width: 20, style: { numFmt: "@" } },
  { header: "FINANCIERA", key: "financiera", width: 28 },
  { header: "TELEFONO", key: "telefono", width: 18, style: { numFmt: "@" } },
  { header: "REFERENCIA 1 NOMBRE", key: "referencia1Nombre", width: 30 },
  { header: "REFERENCIA 1 TELEFONO", key: "referencia1Telefono", width: 22, style: { numFmt: "@" } },
  { header: "REFERENCIA 2 NOMBRE", key: "referencia2Nombre", width: 30 },
  { header: "REFERENCIA 2 TELEFONO", key: "referencia2Telefono", width: 22, style: { numFmt: "@" } },
] satisfies Partial<Column>[];

export function resolverFiltroSedeBaseDatos(value: string | string[] | null | undefined) {
  if (value == null || value === "" || value === "TODAS") {
    return { valido: true, sedeId: null } as const;
  }

  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return { valido: false } as const;
  }

  const sedeId = Number(value);
  if (!Number.isSafeInteger(sedeId) || sedeId > 2_147_483_647) {
    return { valido: false } as const;
  }

  return { valido: true, sedeId } as const;
}

export function esSedeDisponibleBaseDatos(sede: { nombre: string; activa: boolean }) {
  return sede.activa && !esSedeVentas(sede.nombre) && !esSedeBodegaPrincipal(sede.nombre);
}
