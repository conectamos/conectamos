import {
  getBogotaDateKey,
  getBogotaDayRangeFromInput,
  getBogotaMonthRangeFromInput,
  getCurrentBogotaMonthInput,
} from "@/lib/ventas-utils";

type FiltrosPeriodo = {
  tipo?: string | string[] | null;
  period?: string | string[] | null;
  fecha?: string | string[] | null;
  desde?: string | string[] | null;
  hasta?: string | string[] | null;
};

type PeriodoValido = {
  valido: true;
  tipo: "mes" | "dia" | "rango";
  start: Date;
  end: Date;
  key: string;
  label: string;
  parametros: Record<string, string>;
};

type PeriodoInvalido = { valido: false; error: string };

function resolverDia(value: string | null | undefined) {
  if (!value || value.startsWith("0000-")) return null;
  const dia = getBogotaDayRangeFromInput(value);
  return dia && getBogotaDateKey(dia.start).padStart(10, "0") === value ? dia : null;
}

function invalido(error: string): PeriodoInvalido {
  return { valido: false, error };
}

export function resolverPeriodoBaseDatos(params: FiltrosPeriodo = {}): PeriodoValido | PeriodoInvalido {
  const { tipo, period, fecha, desde, hasta } = params;
  if (Array.isArray(tipo) || Array.isArray(period) || Array.isArray(fecha) || Array.isArray(desde) || Array.isArray(hasta)) {
    return invalido("Los filtros no pueden estar repetidos.");
  }

  if (tipo === "dia") {
    if (period || desde || hasta) return invalido("Selecciona un solo tipo de periodo.");
    const dia = resolverDia(fecha);
    if (!dia) return invalido("Selecciona una fecha válida.");
    return { valido: true, tipo, ...dia, parametros: { tipo, fecha: dia.key } };
  }

  if (tipo === "rango") {
    if (period || fecha) return invalido("Selecciona un solo tipo de periodo.");
    const inicio = resolverDia(desde);
    const fin = resolverDia(hasta);
    if (!inicio || !fin) return invalido("Selecciona una fecha inicial y una fecha final válidas.");
    if (inicio.start > fin.start) return invalido("La fecha inicial debe ser anterior o igual a la fecha final.");

    return {
      valido: true,
      tipo,
      start: inicio.start,
      end: fin.end,
      key: `${inicio.key}-a-${fin.key}`,
      label: `${inicio.label} al ${fin.label}`,
      parametros: { tipo, desde: inicio.key, hasta: fin.key },
    };
  }

  if (tipo != null && tipo !== "mes") return invalido("Selecciona un tipo de periodo válido.");
  if (fecha || desde || hasta) return invalido("Selecciona un solo tipo de periodo.");
  const mesSolicitado = period || getCurrentBogotaMonthInput();
  const mes = getBogotaMonthRangeFromInput(mesSolicitado);
  if (mesSolicitado.startsWith("0000-") || !mes || getBogotaDateKey(mes.start).padStart(10, "0").slice(0, 7) !== mesSolicitado) {
    return invalido("Selecciona un mes válido.");
  }
  return { valido: true, tipo: "mes", ...mes, parametros: { period: mes.key } };
}
