import prisma from "@/lib/prisma";
import { getMetaAttentionScope } from "@/lib/crm-meta";
import { readPilotConfig } from "@/lib/crm-pilot-auth";
import { readPilotSlots } from "@/lib/crm-pilot-inbound";
import { createPilotSupervisionGet } from "@/lib/crm-pilot-supervision";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const read = createPilotSupervisionGet({
  readConfig: now => { try { return readPilotConfig(now); } catch { return null; } },
  databaseReady: async () => { await prisma.$queryRaw`SELECT 1`; return true; },
  channelConfigured: () => getMetaAttentionScope() !== null,
  readSlots: (config, now) => readPilotSlots(config, now),
});

export async function GET(request: Request) { return read(request); }
