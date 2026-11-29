import { timingSafeEqual } from "node:crypto";
import { crmJson } from "@/lib/crm-http";
import { MarketingError } from "@/lib/marketing-access";
import { runMarketingWorker } from "@/lib/marketing-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const secret = process.env.MARKETING_WORKER_SECRET;
  const actual = request.headers.get("authorization");
  const expected = `Bearer ${secret}`;
  if (!secret || secret.length < 32 || !actual || Buffer.byteLength(actual) !== Buffer.byteLength(expected) ||
    !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) return crmJson({ error: "Acceso no autorizado." }, 401);
  try {
    return crmJson(await runMarketingWorker());
  } catch (error) {
    if (error instanceof MarketingError) return crmJson({ error: error.message }, error.status);
    return crmJson({ error: "El ciclo de Marketing quedó sin confirmar." }, 500);
  }
}
