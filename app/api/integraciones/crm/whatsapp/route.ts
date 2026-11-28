import { createMetaAttentionAdapter, META_ATTENTION_MAX_WEBHOOK_BYTES } from "@/lib/crm-meta";
import { crmHttpError, crmJson, readCrmBody } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const challenge = createMetaAttentionAdapter().verifyWebhookChallenge(new URL(request.url).searchParams);
    return new Response(challenge, { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) { return crmHttpError(error); }
}
export async function POST(request: Request) {
  try {
    const raw = await readCrmBody(request, META_ATTENTION_MAX_WEBHOOK_BYTES);
    const events = createMetaAttentionAdapter().parseWebhook(raw, request.headers.get("x-hub-signature-256"));
    if (events.messages.length || events.statuses.length || events.echoes?.length) await crmStore.ingest(events);
    return crmJson({ ok: true });
  } catch (error) { return crmHttpError(error); }
}
