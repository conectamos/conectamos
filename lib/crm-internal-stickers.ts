export const CRM_INTERNAL_STICKERS = [
  { id: "gracias", label: "¡Gracias!", symbol: "🙌", tone: "rose" },
  { id: "listo", label: "¡Listo!", symbol: "✅", tone: "green" },
  { id: "excelente", label: "¡Excelente!", symbol: "⭐", tone: "amber" },
  { id: "hola", label: "¡Hola!", symbol: "👋", tone: "amber" },
  { id: "equipo", label: "En equipo", symbol: "🤝", tone: "stone" },
  { id: "felicidades", label: "¡Felicidades!", symbol: "🎉", tone: "rose" },
] as const;

export type CrmInternalStickerId = (typeof CRM_INTERNAL_STICKERS)[number]["id"];
