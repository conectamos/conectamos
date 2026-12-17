export const obligationCategories = [
  { id: "rete-fuente", label: "Rete fuente" },
  { id: "seguridad-social", label: "Seguridad social" },
  { id: "nomina-1", label: "Nómina 1 de 2" },
  { id: "nomina-2", label: "Nómina 2 de 2" },
  { id: "sv-contador", label: "SV contador" },
  { id: "sv-abogada", label: "SV abogada" },
  { id: "sv-alarmas", label: "SV alarmas" },
  { id: "canon-sede-1", label: "Canon sede 1" },
  { id: "canon-sede-2", label: "Canon sede 2" },
  { id: "cuota-bmw", label: "Pago cuota BMW" },
  { id: "tarjeta-nu", label: "Pago tarjeta NU" },
  { id: "tarjeta-rappi", label: "Pago tarjeta Rappi" },
  { id: "adm-sede-3", label: "Pago adm. sede 3" },
  { id: "adm-piedemonte", label: "Pago adm. Piedemonte" },
  { id: "adm-bosque", label: "Pago adm. Bosque" },
  { id: "sv-daniel", label: "Pago SV Daniel S" },
  { id: "sv-angel", label: "Pago SV Angel S" },
  { id: "credito-bancolombia", label: "Pago crédito Bancolombia" },
] as const;

export type MonthlyObligationCategory = {
  id: string;
  label: string;
  version: number;
  active: boolean;
};

export const MAX_OBLIGATION_RECEIPTS_PER_UPLOAD = 5;
export const MAX_OBLIGATION_RECEIPTS_TOTAL_BYTES = 8 * 1024 * 1024;

export type MonthlyObligation = {
  id: string;
  month: string;
  category: string | null;
  concept: string;
  amount: number;
  dueDate: string | null;
  paidOn: string | null;
  receipt: { filename: string; size: number } | null;
  additionalReceipts?: { id: string; filename: string; size: number }[];
};

export function obligationConceptLabel(
  item: Pick<MonthlyObligation, "category" | "concept">,
  categories: readonly Pick<MonthlyObligationCategory, "id" | "label">[],
) {
  return categories.find((category) => category.id === item.category)?.label ?? item.concept;
}
