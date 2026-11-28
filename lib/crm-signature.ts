import { createHash } from "node:crypto";
import { CrmError, crmText } from "./crm-core";
import type { CrmTemplate } from "./crm-template-types";

/** A display name comes only from the authenticated server actor, never a reply field. */
export function crmSignatureName(value: string): string {
  const name = typeof value === "string" ? value.normalize("NFC").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 120) throw new CrmError("El nombre de tu perfil debe tener entre 1 y 120 caracteres para identificar tus mensajes.", 409, "INVALID_SIGNATURE_NAME");
  return name;
}

export function crmSignedText(name: string, value: string, max: number): string {
  const author = crmSignatureName(name), body = crmText(value, max, true), prefix = `${author}:`;
  const signed = body === prefix || body.startsWith(`${prefix}\n`) ? body : `${prefix}${body ? `\n${body}` : ""}`;
  if (signed.length > max) throw new CrmError(`El mensaje, incluido el nombre de quien responde, admite hasta ${max} caracteres. Acorta el texto antes de enviarlo.`, 400, "SIGNED_TEXT_TOO_LONG");
  return signed;
}

/** Stable server namespace; callers cannot choose a separate companion attempt. */
export function crmSignatureRequestId(actorKey: string, requestId: string): string {
  const bytes = createHash("sha256").update(`conectamos-crm-signature:v1:${actorKey}:${requestId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const value = bytes.toString("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

/** Positional templates need an unambiguous approved label; customer slots are never guessed. */
export function crmTemplateSignatureKeys(template: Pick<CrmTemplate, "header" | "body">): string[] {
  return (["header", "body"] as const).flatMap(component => [...(template[component] || "").matchAll(/(?:^|\n)\s*Asesor(?:a)?\s*:\s*\{\{([1-9]\d*)\}\}(?=\s*(?:\n|$))/gi)].map(match => `${component}:${match[1]}`));
}

export const CRM_TEMPLATE_SIGNATURE_REASON = "Esta plantilla no identifica a quien responde. Aprueba una variable en una línea «Asesor: {{n}}» para poder enviarla desde el CRM.";
