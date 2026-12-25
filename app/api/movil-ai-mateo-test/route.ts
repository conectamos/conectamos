import prisma from "@/lib/prisma";
import { getMetaAttentionScope } from "@/lib/crm-meta";
import { handleMateoTest } from "@/lib/mateo-test-receiver";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handleMateoTest(request, { db: prisma, env: process.env, scope: getMetaAttentionScope() });
}

// Unsupported methods receive the same minimal 405 response without a query.
export { GET as POST, GET as PUT, GET as PATCH, GET as DELETE, GET as HEAD, GET as OPTIONS };
