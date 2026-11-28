import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderCrmPrivacyDraftMarkdown } from "../lib/crm-privacy-content.ts";

const destination = fileURLToPath(new URL("../docs/CRM_PRIVACIDAD_BORRADOR.md", import.meta.url));
writeFileSync(destination, renderCrmPrivacyDraftMarkdown(), "utf8");
console.log(`Documento de privacidad escrito en ${destination}`);
