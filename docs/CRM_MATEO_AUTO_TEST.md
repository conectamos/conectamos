# Mateo · respuesta automática única de prueba

Estado candidato aislado sobre la revisión productiva `3f0cce1`. El carril se configura por separado del GET anterior y de las cinco plazas de Sofía. Su activación requiere autorización expresa del mensaje, conversación, destinatario y ventana. Las pruebas usan únicamente PostgreSQL en memoria, credenciales ficticias y el transporte Meta simulado.

## Alcance y contrato HTTP

`GET /api/movil-ai-mateo-auto-test` devuelve `{event,receipt}`. La proyección del evento conserva los campos habituales del receptor Mateo y agrega `requestRef` y `draftDigest`. Su finalidad es `campaign-financing-auto-test` y su entrada exacta es `PRUEBA MATEO AUTO V1`. La referencia de salida se recupera solo para el intento vinculado a esa entrada. Una vez reservado devuelve `event:null` y el recibo del mismo intento.

`POST /api/movil-ai-mateo-auto-test` acepta exactamente `{eventId,conversationRef,inboundMessageId,sourceVersion,requestRef,draft,draftDigest}` con la credencial nueva. La respuesta autorizada es exclusivamente este texto:

> ¡Hola! Soy Mateo de CONECTAMOS. Con gusto te ayudo a revisar opciones. ¿Ya tienes en mente algún celular o me cuentas para qué lo necesitas?

`draftDigest` es SHA-256 de los bytes UTF-8 exactos del texto. El servidor devuelve HTTP 200 con `{receipt}` si existe una fila durable y consistente, incluyendo las referencias anteriores (sin `draft`), `status`, `deliveryStatus`, `messageRef` y `sentAt`. La aceptación del proveedor se proyecta con `status:"accepted"` y estado real de entrega `accepted`, `sent`, `delivered` o `read`. Los estados `queued`, `sending`, `uncertain` y `failed` conservan un recibo sin confirmación positiva. Las lecturas posteriores no reclaman ni emiten mensajes.

Las referencias externas usan `MATEO-AUTO-[CEMR]-<32 hex>`. El HMAC toma la clave de referencia como cadena UTF-8 y calcula `conectamos-mateo-auto:<tipo>:<identificador en minúscula>`. C representa la conversación, E y M la entrada, R la pareja `conversationId:inboundId`. Las referencias jamás incluyen el número o WAMID.

## Configuración privada

- `MOVIL_MATEO_AUTO_ENABLED=true`, `MOVIL_MATEO_AUTO_PAUSED=false`, `MOVIL_MATEO_AUTO_CONSENT_GRANTED=true`.
- `MOVIL_MATEO_AUTO_TOKEN` y `MOVIL_MATEO_AUTO_REFERENCE_KEY`, dos cadenas hexadecimales independientes de 64 caracteres y distintas de Sofia y del receptor Mateo V3.
- `MOVIL_MATEO_AUTO_CONVERSATION_ID` y `MOVIL_MATEO_AUTO_RECIPIENT_SHA256` fijan la única ficha autorizada y destinatario canónico. La huella es HMAC-SHA256 con la misma clave UTF-8 sobre `conectamos-mateo-auto:recipient:` seguido del `contactId` canónico exacto de CRM.
- `MOVIL_MATEO_AUTO_INBOUND_ID` y `MOVIL_MATEO_AUTO_SOURCE_VERSION` pueden quedar vacíos hasta localizar la entrada. El POST siempre exige las referencias opacas y revisión exactas obtenidas del GET y las vincula en BD antes de reservar.
- `MOVIL_MATEO_AUTO_CONSENT_EVIDENCE_REF=MATEO-AUTO-CONSENT-<32 hex>`.
- `MOVIL_MATEO_AUTO_START_AT`, `MOVIL_MATEO_AUTO_EXPIRES_AT`, `MOVIL_MATEO_AUTO_CONSENT_EXPIRES_AT` son timestamps UTC ISO. La prueba admite máximo 24 horas desde su inicio, previa expiración del consentimiento y una entrada creada y enviada dentro del intervalo. Requiere una ventana WhatsApp con más de dos minutos disponibles.
- El servicio requiere la configuración normal Meta, incluyendo habilitación del envío y confirmación de control de línea. `MOVIL_PILOT_CONVERSATIONS` debe contener las cinco referencias existentes de Sofía y cada ficha debe existir en el mismo canal con su alias canónico. La conversación de Mateo debe quedar fuera de esas cinco fichas y sin coincidencia de contacto, teléfono o alias.

Una pausa impide un despacho nuevo, incluso si se produjo después de la reserva. Un intento existente puede consultarse mientras la banda de lectura permanezca habilitada por su token y alcance.

## Persistencia y entrega

La reserva transaccional usa un `CrmReply` normal y un `CrmMessage`, sin nuevo esquema. El actor es `service:movil-ai-mateo-auto`, autor `Mateo · Asistente de IA`. El cuerpo conserva la identificación aprobada de Mateo. El requestId UUID interno es determinista para la pareja conversación/entrada, independiente de rotación de clave, y se usa con la restricción única ordinaria del actor. La reserva se reclama en la misma transacción, bajo el bloqueo de conversación, con un solo lease e intento. El preflight inmediatamente anterior al único POST Meta vuelve a comprobar destinatario, exclusiones, ventana, consentimiento, revisión, entrada reciente exacta, pausa, ausencia de otras salidas o pendientes y la fila reclamada. El envío cita el WAMID de esa entrada.

La recepción firmada normal de estados actualiza la fila. El eco temprano de un mensaje exacto de Mateo puede conciliarse solamente con la misma fila ya marcada como iniciada, destinatario, línea, contenido y cita del proveedor. Un eco temprano sin contexto espera el recibo normal. No se vuelve a enviar una reserva existente aunque quede una incertidumbre. No se usa una sesión humana ni el servicio de Sofía.

Los controles aislados verifican la reserva única concurrente, entrega y eco autenticado simulados, revisión e identidad, exclusión de destinatario, credencial, marca repetida, pausa sobrevenida, incertidumbre y consulta repetida. El receptor antiguo conserva sus rutas y contrato.
