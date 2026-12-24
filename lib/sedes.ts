import type { Prisma } from "@/app/generated/prisma/client";

export const ORDEN_CATALOGO_SEDES: Prisma.SedeOrderByWithRelationInput[] = [
  { orden: { sort: "asc", nulls: "last" } },
  { id: "asc" },
];

export const NOMBRE_SEDE_VENTAS = "VENTAS";

function normalizarNombreSede(valor: string | null | undefined) {
  return String(valor || "").replace(/\s+/g, " ").trim().toUpperCase();
}

export function esSedeVentas(nombre: string | null | undefined) {
  return normalizarNombreSede(nombre) === NOMBRE_SEDE_VENTAS;
}

export function esSedeOperativaInventario(nombre: string | null | undefined) {
  return !esSedeVentas(nombre);
}

export function esSedeStand(nombre: string | null | undefined) {
  return normalizarNombreSede(nombre).includes("STAND");
}

export function esSedeSoloInventarioParaVenta(sede: {
  nombre: string | null | undefined;
  soloInventarioPorCobrar?: boolean | null;
}) {
  return sede.soloInventarioPorCobrar === true || normalizarNombreSede(sede.nombre) === "MOVIL SOLUTIONS";
}

export function esSedeVisibleEnRadarSupervisor(nombre: string | null | undefined) {
  const sede = normalizarNombreSede(nombre);

  return (sede === "SEDE" || sede.startsWith("SEDE ")) && sede !== "SEDE 4" && !esSedeStand(sede);
}
