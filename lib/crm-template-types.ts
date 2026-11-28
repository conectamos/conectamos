// Public template contracts adapted from the existing Atención CRM.
/** Public template data: no Meta identifiers, credentials or media URLs. */
export type CrmTemplateParameter = { key: string; label: string; maxLength: number; autoFill?: "advisor"; value?: string };
export type CrmTemplate = {
  key: string; name: string; language: string; category: string; revision: string;
  header: string | null; body: string; footer: string | null;
  buttons: { type: string; text: string; url?: string }[];
  parameters: CrmTemplateParameter[]; available: boolean; reason: string | null;
  headerImageUrl?: string | null;
};
export type CrmTemplateCatalogue = {
  templates: CrmTemplate[]; canSend: boolean; reason: string | null;
  conversationVersion: number; requiresBindingConfirmation: boolean;
};
export type CrmTemplateIntent = {
  requestId: string; version: number; templateKey: string; revision: string;
  parameters: Record<string, string>; confirmed: true;
};

export function renderCrmTemplatePreview(template: CrmTemplate, parameters: Record<string, string>): string {
  const render=(value:string,component:string)=>value.replace(/\{\{([a-z_]+|[1-9]\d*)\}\}/g,(match,token)=>parameters[`${component}:${token}`] ?? match);
  return [render(template.header||"","header"),render(template.body,"body"),template.footer,
    ...template.buttons.map((button,index)=>button.url ? `${button.text}: ${button.url.replace("{{1}}",parameters[`button:${index}`] ?? "{{1}}")}` : button.text)].filter(Boolean).join("\n");
}
