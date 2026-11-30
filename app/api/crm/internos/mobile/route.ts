import { NextResponse } from "next/server";
import { assertCrmOrigin, crmHttpError, crmJson } from "@/lib/crm-http";
import { CrmError } from "@/lib/crm-core";
import { endCrmInternalMobileSession, renewCrmInternalMobileSession } from "@/lib/crm-internal-mobile-session";

function mobileResponse() {
  const response = crmJson({ ok: true });
  return new NextResponse(response.body, { headers: response.headers });
}

export async function POST(request: Request) {
  try {
    assertCrmOrigin(request);
    const response = mobileResponse();
    if (!await renewCrmInternalMobileSession(response)) {
      throw new CrmError("Vuelve a ingresar a Mensajes internos.", 401, "UNAUTHENTICATED");
    }
    return response;
  } catch (error) {
    return crmHttpError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    assertCrmOrigin(request);
    const response = mobileResponse();
    await endCrmInternalMobileSession(response);
    return response;
  } catch (error) {
    return crmHttpError(error);
  }
}
