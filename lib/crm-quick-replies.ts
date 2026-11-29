// Browser-safe presets explicitly approved for CONECTAMOS. No auth imports.
export const CRM_WELCOME_QUICK_REPLY_ID = "b9ac4dc5-ec1c-4aa4-9ccc-83b3d51f9e01";
export const CRM_THANKS_QUICK_REPLY_ID = "b9ac4dc5-ec1c-4aa4-9ccc-83b3d51f9e02";
export const CRM_ADVISOR_WELCOME_TEXT = "¡Hola! 👋 Gracias por comunicarse con CONECTAMOS.\n\nMi nombre es {nombre_asesor} y será un gusto atenderle y brindarle la mejor asesoría.\n\n📱 ¿En qué podemos ayudarle hoy?";
export const CRM_PURCHASE_THANKS_TEXT = "¡Gracias por elegirnos! ❤️\n\nEn *CONECTAMOS* estamos felices de haber sido parte de tu compra.\n\nSoy *{nombre_asesor}* y ha sido un placer atenderte. Recuerda que puedes contar con nosotros siempre que lo necesites.\n\n¡Esperamos verte pronto! 📱\n\n*CONECTAMOS*\nConectamos con tu mundo y lo solucionamos.";

/** The server supplies its authenticated canonical name; the browser only previews it. */
export function renderCrmQuickReply(text:string,name:string):string {
  const advisor=name.normalize("NFC").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ").replace(/\s+/g," ").trim();
  return text.replaceAll("{nombre_asesor}",()=>advisor);
}
