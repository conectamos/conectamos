import { createMetaAttentionAdapter, META_ATTENTION_MAX_WEBHOOK_BYTES } from "@/lib/crm-meta";
import { crmHttpError, crmJson, readCrmBody } from "@/lib/crm-http";
import { crmStore } from "@/lib/crm-storage";
import { parseCrmGroupWebhook, readCrmGroupsConfig } from "@/lib/crm-groups-meta";
import { crmGroupsStore } from "@/lib/crm-groups-storage";
import { configuredFinancialRuntime } from "@/lib/crm-financial-server-runtime";
import { configuredFinancialNativeReuseRuntime } from "@/lib/crm-financial-native-reuse-runtime";
import { financialWebhookBatch,financialButtonCandidate,ingestNativeReuseBatch } from "@/lib/crm-financial-webhook";
import {ingestConfiguredFlowFixture} from "@/lib/flow-fixture-server-runtime";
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
    const signature=request.headers.get("x-hub-signature-256");
    const events = createMetaAttentionAdapter().parseWebhook(raw,signature);
    if (events.messages.length || events.statuses.length || events.echoes?.length){
      const native=events.messages.some(financialButtonCandidate)?configuredFinancialNativeReuseRuntime():null;
      if(native)await ingestNativeReuseBatch(events,raw,signature,native,batch=>crmStore.ingest(batch));
      else{
        const financial=configuredFinancialRuntime();
        if(financial&&financialWebhookBatch(events,raw)){
          if(!financial.ingestWebhook)throw Error("Ingreso financiero segregado no disponible.");
          await financial.ingestWebhook(raw,signature);
        }else await crmStore.ingest(events);
      }
    }
    const config = readCrmGroupsConfig();
    if (config) {
      // The same Meta app signs both lines. The direct adapter has already verified the raw bytes.
      const groups = parseCrmGroupWebhook(raw, config.scope);
      if (groups.messages.length || groups.statuses.length || groups.availability.length) await crmGroupsStore.ingest(groups);
    }
    // The ordinary CRM and groups path above remains unchanged. No new public
    // send endpoint. The isolated fixture independently authenticates raw bytes.
    await ingestConfiguredFlowFixture(raw,signature);
    return crmJson({ ok: true });
  } catch (error) { return crmHttpError(error); }
}
