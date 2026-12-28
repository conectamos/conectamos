import type { MedioPagoAbono } from "@/lib/abonos-financieros";

type MedioPagoAbonoProps = {
  id: string;
  tipo: string;
  value: MedioPagoAbono;
  onChange: (value: MedioPagoAbono) => void;
};

export function medioPagoVisible(tipo: string, medioPago?: string | null): MedioPagoAbono {
  return tipo === "FINANCIERA" && medioPago === "TRANSFERENCIA"
    ? "TRANSFERENCIA"
    : "EFECTIVO";
}

export function MedioPagoAbonoField({ id, tipo, value, onChange }: MedioPagoAbonoProps) {
  if (tipo !== "FINANCIERA") {
    return (
      <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600 md:col-span-2">
        El abono pasa del saldo de transferencias a <strong className="font-semibold text-slate-900">Caja disponible</strong> de la sede.
      </p>
    );
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 md:col-span-2 md:grid-cols-2 md:items-end md:gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="mb-2 block text-sm font-semibold text-slate-700">
          Medio de pago
        </label>
        <select
          id={id}
          value={value}
          aria-describedby={`${id}-destino`}
          onChange={(event) => onChange(event.target.value === "TRANSFERENCIA" ? "TRANSFERENCIA" : "EFECTIVO")}
          className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-slate-900 outline-none focus:border-red-500 focus:ring-2 focus:ring-red-200 disabled:opacity-70"
        >
          <option value="EFECTIVO">Efectivo</option>
          <option value="TRANSFERENCIA">Transferencia</option>
        </select>
      </div>
      <p
        id={`${id}-destino`}
        aria-live="polite"
        className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-5 text-slate-600"
      >
        Descuenta el saldo de la financiera y suma a <strong className="font-semibold text-slate-900">{value === "TRANSFERENCIA" ? "Transferencias" : "Caja disponible"}</strong> de la sede.
      </p>
    </div>
  );
}
