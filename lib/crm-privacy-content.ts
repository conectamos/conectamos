/** Canonical approved content for the two public CRM notices and Markdown record.
 * Base text and contact were approved on 28 November 2026; the scoped pilot
 * disclosure was added with authorization on 25 December 2026.
 * These notices describe this CRM channel; they do not assert legal compliance.
 */
export type CrmPolicySection = { title: string; paragraphs?: readonly string[]; items?: readonly string[] };
export type CrmPolicyDocument = { title: string; summary: string; sections: readonly CrmPolicySection[] };

export const CRM_PRIVACY_DRAFT = false;
export const CRM_PRIVACY_CONTACT = "andres03bk@gmail.com";
export const CRM_PRIVACY_VERSION = "25 de diciembre de 2026";
export const CRM_PRIVACY_REVIEW_NOTICE = "Borrador preparado para revisión y aprobación antes de su publicación definitiva.";

export const crmPrivacyDocument: CrmPolicyDocument = {
  title: "Privacidad del CRM y la atención por WhatsApp",
  summary: "Este aviso describe el uso de datos en el CRM y el canal de atención por WhatsApp de CONECTAMOS. Su alcance se limita a estas conversaciones y a su seguimiento comercial.",
  sections: [
    {
      title: "Qué información se utiliza",
      paragraphs: ["El CRM puede registrar la información que compartes durante la atención y los datos operativos necesarios para mantener la conversación:"],
      items: [
        "Nombre y número de teléfono del contacto.",
        "Contenido de los mensajes y los adjuntos enviados, como imágenes, documentos, audios o videos.",
        "Metadatos de los mensajes, como fecha, hora y estados de envío, entrega o lectura cuando estén disponibles.",
        "Estado de atención, etapa comercial, asesor asignado y registros de seguimiento, como notas, etiquetas y tareas.",
      ],
    },
    {
      title: "Para qué se utiliza",
      paragraphs: ["CONECTAMOS utiliza esta información para atender consultas comerciales, continuar conversaciones, organizar la asignación de asesores y dar seguimiento a solicitudes de crédito con intervención de personas. También permite mantener el historial de atención y supervisar la gestión del equipo."],
    },
    {
      title: "Quién puede acceder dentro de CONECTAMOS",
      paragraphs: ["Cada asesor puede consultar y gestionar los clientes y conversaciones que tiene asignados. Los perfiles de administrador central y auditor tienen acceso global al CRM y pueden asignar o reasignar conversaciones. El acceso se controla según el perfil del usuario."],
    },
    {
      title: "Servicios que intervienen en el canal",
      paragraphs: [
        "WhatsApp y Meta intervienen en la transmisión de mensajes. Dapta y Kapso pueden intervenir en la conexión y gestión del canal, según la configuración utilizada. Railway proporciona infraestructura de alojamiento de la aplicación.",
        "MOVIL AI procesa únicamente las consultas comerciales de los participantes que han autorizado el piloto, bajo control de CONECTAMOS y con la opción de solicitar intervención humana.",
        "La operación del canal puede implicar que estos proveedores procesen los datos necesarios para prestar sus servicios. Sus propias condiciones y avisos también pueden resultar aplicables.",
      ],
    },
    {
      title: "Conservación y solicitudes de supresión",
      paragraphs: ["Las solicitudes de supresión se revisan para determinar qué información puede eliminarse y si existe información que deba conservarse por gestiones en curso u obligaciones aplicables. La revisión puede abarcar mensajes, adjuntos y datos asociados a la atención; no implica una eliminación automática al enviar la solicitud."],
    },
    {
      title: "Cómo solicitar consulta, corrección o supresión",
      paragraphs: [
        `Escribe a ${CRM_PRIVACY_CONTACT} con el asunto «Solicitud sobre mis datos — CRM CONECTAMOS». Indica el número de teléfono con el que te comunicaste y si solicitas consultar, corregir o suprimir información. Si pides una corrección, identifica el dato y el cambio solicitado.`,
        "El equipo revisará tu solicitud y podrá verificar tu relación con el número indicado antes de comunicar datos o realizar cambios. Para solicitar la eliminación, también puedes seguir las instrucciones de la página «Eliminación de datos del CRM».",
      ],
    },
  ],
};

export const crmDeletionDocument: CrmPolicyDocument = {
  title: "Eliminación de datos del CRM",
  summary: "Puedes solicitar a CONECTAMOS la supresión de información asociada a tus conversaciones y a su seguimiento en este CRM. La solicitud se atiende por correo y requiere revisión del equipo.",
  sections: [
    {
      title: "1. Envía tu solicitud",
      paragraphs: [`Escribe a ${CRM_PRIVACY_CONTACT} con el asunto «Solicitud de eliminación — CRM CONECTAMOS».`],
      items: [
        "Indica el número de teléfono, con indicativo de país, desde el que contactaste a CONECTAMOS.",
        "Describe qué información deseas eliminar: por ejemplo, una conversación, determinados mensajes o adjuntos, o los datos de seguimiento vinculados a tu atención.",
        "Si tu solicitud se refiere a una parte del historial, incluye una referencia que permita localizarla, como la fecha aproximada de la conversación.",
      ],
    },
    {
      title: "2. El equipo verifica y revisa el alcance",
      paragraphs: ["Personal de CONECTAMOS revisará la solicitud y podrá verificar tu relación con el teléfono indicado antes de realizar cambios. Esa revisión permite identificar los datos afectados y determinar si procede su supresión."],
    },
    {
      title: "3. Se determina qué información puede suprimirse",
      paragraphs: [
        "La revisión puede comprender datos del contacto, mensajes, adjuntos y registros asociados al CRM. Puede ser necesario conservar parte de la información por gestiones en curso u obligaciones aplicables; el resultado depende del alcance de la solicitud y de esa revisión.",
        "Cuando la solicitud involucre información procesada por los proveedores del canal, se revisarán también las actuaciones que correspondan con esos servicios. No se garantiza el borrado inmediato de todas las copias existentes en los dispositivos o servicios de terceros.",
      ],
    },
    {
      title: "Cómo funciona este procedimiento",
      paragraphs: ["El envío del correo inicia una revisión manual; no elimina automáticamente la información. Puedes utilizar el mismo correo para solicitar consulta o corrección de tus datos."],
    },
  ],
};

export function renderCrmPrivacyDraftMarkdown(): string {
  const document = (value: CrmPolicyDocument) => [
    `## ${value.title}`, value.summary,
    ...value.sections.flatMap(section => [`### ${section.title}`, ...(section.paragraphs || []), ...(section.items?.length ? [section.items.map(item => `- ${item}`).join("\n")] : [])]),
  ].join("\n\n");
  return [CRM_PRIVACY_DRAFT ? "# CONECTAMOS — borrador de avisos del CRM" : "# CONECTAMOS — avisos del CRM aprobados",
    CRM_PRIVACY_DRAFT ? CRM_PRIVACY_REVIEW_NOTICE : `Texto y contacto aprobados por el usuario el ${CRM_PRIVACY_VERSION}.`,
    `Versión: ${CRM_PRIVACY_VERSION}. Contacto: ${CRM_PRIVACY_CONTACT}.`,
    `Fuente única: \`lib/crm-privacy-content.ts\`. Este archivo se genera con \`node scripts/render-crm-privacy-draft.mjs\`. Las rutas \`/privacidad\` y \`/eliminacion-de-datos\` leen la misma fuente. ${CRM_PRIVACY_DRAFT ? "Permanecen marcadas como borrador y noindex hasta aprobación." : "Contenido aprobado para publicación; el nombre de este archivo conserva su función de registro de revisión."}`,
    document(crmPrivacyDocument), document(crmDeletionDocument), ""].join("\n\n");
}
