import "server-only";
import { MarketingError } from "./marketing-access";
import type { MarketingMetaSnapshot } from "./marketing-meta";

const topics = [
  { pattern: /venta|rentab|conversi|roas|cr[eé]dito/i, title: "Ventas y rentabilidad" },
  { pattern: /anuncio|campa[nñ]|optim|pausa|recomend/i, title: "Rendimiento y optimización" },
  { pattern: /costo|inver|gasto|presupuesto|conversaci/i, title: "Inversión y conversaciones" },
  { pattern: /resum|an[aá]li|resultado|rendim|^(c[oó]mo|qu[eé]) va/i, title: "Resumen del periodo" },
];

export function marketingAiConfig(env: NodeJS.ProcessEnv = process.env) {
  const apiKey = env.MARKETING_OPENAI_API_KEY?.trim();
  if (!apiKey) return null;
  const configuredLimit = Number(env.MARKETING_AI_MONTHLY_REQUEST_LIMIT || 300);
  return { apiKey, model: "gpt-5.4-mini", monthlyLimit: Number.isSafeInteger(configuredLimit) ? Math.min(2_000, Math.max(1, configuredLimit)) : 300 };
}

export function marketingAnalysisTopic(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 600) throw new MarketingError("Escribe una consulta de hasta 600 caracteres.");
  const topic = topics.find(item => item.pattern.test(value));
  if (!topic) throw new MarketingError("Consulta por campañas, inversión, conversaciones, ventas o rendimiento del periodo seleccionado.");
  return topic.title;
}

export async function analyzeMarketingSnapshot(topic: string, snapshot: MarketingMetaSnapshot, config: NonNullable<ReturnType<typeof marketingAiConfig>>) {
  const total = snapshot.insights.find(item => item.level === "account");
  if (!total) throw new MarketingError("Meta no devolvió métricas para el periodo seleccionado.", 409);
  const data = {
    period: snapshot.range,
    source: "Meta Ads Insights",
    spendCop: total.spendCop,
    conversationsStarted: total.conversationsStarted,
    costPerConversationCop: total.costPerConversationCop,
    reach: total.reach,
    impressions: total.impressions,
    clicks: total.clicks,
    adsByStatus: snapshot.objects.filter(item => item.level === "ad").reduce<Record<string, number>>((counts, item) => {
      const status = item.effectiveStatus ?? "UNKNOWN";
      counts[status] = (counts[status] ?? 0) + 1;
      return counts;
    }, {}),
    attributedSales: null,
  };
  // Only the controlled intent and aggregate measurements leave CONECTAMOS.
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.model,
      store: false,
      max_output_tokens: 650,
      instructions: "Analiza en español los datos agregados de CONECTAMOS. Explica resultados y próximos análisis, cita el periodo y la fuente. Un valor nulo indica falta de evidencia. No inventes ventas, precios, previsiones ni segmentación crediticia. No has ejecutado cambios. Máximo 180 palabras.",
      input: JSON.stringify({ topic, data }),
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new MarketingError("El proveedor de IA no pudo completar el análisis.", 502);
  const result = await response.json() as { status?: string; output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> };
  const answer = result.output?.filter(item => item.type === "message").flatMap(item => item.content ?? [])
    .filter(item => item.type === "output_text" && typeof item.text === "string").map(item => item.text).join("\n").trim();
  if (result.status !== "completed" || !answer || answer.length > 6_000) throw new MarketingError("La IA no devolvió un análisis completo.", 502);
  return answer;
}
