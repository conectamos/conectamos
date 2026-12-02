# CRM de CONECTAMOS

28 de noviembre de 2026. El CRM y WhatsApp propio están operativos en producción. Esta ampliación añade arrastre entre columnas y nombres personalizados para clientes, descritos más abajo. La base de gestión de Equipo, Tablero, borrado confirmado y retirada del aviso técnico se publicó en [`4883bbbfe0f1288c6a877576e4b0945035930d14`](https://github.com/conectamos/conectamos/commit/4883bbbfe0f1288c6a877576e4b0945035930d14), con 31 archivos modificados o añadidos, y terminó en SUCCESS en `7a82ec4b-56ac-4938-b5ce-0f2e8204cfb0`. Su predeploy verificó trece tablas y tres triggers; el renombrado amplía ese esquema con `customName`, sin nuevas tablas.

La versión anterior de asignación manual y equipo seleccionado se publicó en `1175b0e4eb9faab2b9267e1d342b5eb477497f5c` (22 archivos), deployment `58b5a9af-9136-4b32-bc3c-c412af70d811` SUCCESS. Los informes posteriores `c53c6bf4a244a720d7b74d8170a942bde1be7413` tuvieron deployment `3196bcc7-4b7c-4dc5-b5a2-3f4c82bbd126` SUCCESS, sin cambios de código. Esa versión no necesitó DDL adicional; la actual sí añadió el soporte de borrado.

Pruebas globales, regresión seleccionada, TypeScript, ESLint, builds local/Linux y PDF compilado están aprobados. Se verificó el tablero real del asesor en escritorio y móvil, sin modificar etapas, integrantes, enviar mensajes ni borrar chats durante esa revisión. La activación previa de Meta y el intercambio real autorizado de entrada/respuesta firmada con lectura siguen acreditados; no se declara una prueba de borrado en producción ni revisión global de administrador/auditor.

## Revisión y reutilización

Ver [CRM_REVISION_TECNICA.md](CRM_REVISION_TECNICA.md). Se revisaron ambos proyectos antes de modificar la aplicación. La fuente principal fue el CRM avanzado de FINSERPAY en `.worktrees/recaudo-por-corte-20261014`, HEAD revisado `80923658`; la raíz contiene una versión anterior. FINSERPAY se mantuvo en lectura.

Se adaptaron transporte Meta, validación de identidad/archivos, plantillas, outbox con leases, protección HTTP, conversión de audio, broker LISTEN/NOTIFY y componentes de interfaz. Persistencia y permisos se ajustaron a los perfiles y sedes reales de CONECTAMOS. El administrador puede elegir el modo de asignación en **Equipo**. Administración y auditoría pueden asignar manualmente en ambos modos.

`CRM_AUTOMATIC_ASSIGNMENT_FROM` permite programar la activación de la asignación automática mediante una fecha ISO 8601 en UTC. A partir de ese instante, el siguiente chat nuevo registra el cambio de modo y sigue el turno vigente. Una elección de modo guardada por administración a partir del instante programado prevalece sobre la programación.

`CRM_AUTOMATIC_ASSIGNMENT_AD_IDS` limita el reparto automático a chats nuevos cuyo primer mensaje incluye una referencia publicitaria de Meta con un ID de anuncio de la lista, separados por comas. Los chats de otros orígenes siguen entrando a la bandeja y admiten asignación manual. Una lista configurada sin IDs válidos deja los chats pendientes de asignación.

`CRM_AUTOMATIC_ASSIGNMENT_ACTIVE_CAMPAIGNS_ONLY=true` da prioridad a la consulta del estado de las campañas sobre la lista fija de anuncios. El CRM comprueba la referencia del mensaje y el estado de la campaña en la cuenta publicitaria configurada en Marketing IA. Si Meta no confirma el origen y el estado, el chat queda pendiente. Administración y auditoría pueden usar **Repartir pendientes de campañas** en **Equipo** para procesar los chats pendientes con una referencia publicitaria guardada. El reparto conserva la prioridad de asesores conectados y las exclusiones configuradas.

`CRM_AUTOMATIC_ASSIGNMENT_EXCLUDED_PROFILE_IDS` admite los identificadores de perfil separados por comas para excluirlos del reparto automático en ambos grupos de disponibilidad. Estos perfiles conservan su acceso al CRM, sus conversaciones y la opción de asignación manual.

## Funciones

| Área | Resultado |
| --- | --- |
| Asesor | CRM en perfil VENDEDOR; bandeja y archivos exclusivamente de sus clientes asignados |
| Administración y auditoría | Administrador central y auditor acceden a todas las conversaciones, bandejas, candidatos, incorporación/retiro de integrantes y asignación/reasignación manual; administrar respuestas rápidas continúa reservado al administrador central |
| Equipo seleccionado | Sólo integrantes incorporados al CRM; Agregar utiliza candidatos VENDEDOR reales y vigentes, separados del equipo; Retirar conserva usuarios, perfiles e historial |
| Asignación | Manual por defecto. En modo Automático, los chats nuevos se reparten en rotación con prioridad para los asesores conectados y disponibles. Si ese grupo está vacío, el reparto continúa entre los asesores elegibles desconectados. Los chats quedan pendientes cuando ambos grupos están vacíos. Administración y auditoría pueden reasignar en ambos modos. Los clientes recurrentes conservan su responsable vigente. |
| Presencia | Pulso propio del CRM cada 25 segundos y sesión vigente. La conexión vence en 90 segundos. El reparto requiere un vendedor activo, habilitado en Equipo y con una sede autorizada. Los asesores conectados deben marcar Disponible para participar. |
| Mensajes | Texto, citas, JPEG/PNG, PDF, audio, video, stickers WEBP, visor y medios privados; autor real persistido y visible en cada mensaje saliente |
| Identificación en WhatsApp | Nombre autenticado en texto/caption; audio y sticker con mensaje previo firmado; plantillas con variable aprobada de asesor, completada por el servidor |
| Gestión | Cierre/reapertura, notas, tareas, etiquetas y respuestas rápidas administradas |
| Comercial | Las siete etapas solicitadas, filtros, clientes atendidos, ventas y conversión por asesor |
| Tablero comercial | Siete columnas por etapa, totales reales y páginas independientes de 20 clientes; asesor con alcance propio, administrador/auditor global; abrir tarjeta y mover etapa con versión e idempotencia, sin cambiar responsable ni estado de atención |
| Eliminar historial | Sólo administrador/auditor con permiso backend; diálogo irreversible y texto ELIMINAR; elimina contenido de la base activa y bloquea borrado con envíos iniciados/inciertos; conserva auditoría, constancia sin contenido y hashes contra reintentos de eventos ya eliminados |
| Plantillas | Catálogo real, variables, vista previa y confirmación; revisión del catálogo antes de enviar; contacto fuera de ventana de texto |
| Audio grabado | Conversor OGG/Opus; necesita FFmpeg y habilitación del servidor |
| Tiempo real | PostgreSQL LISTEN/NOTIFY → SSE, revalidación, reconexión y consulta periódica de respaldo |
| Entrega | Outbox durable y estados reales; un POST ambiguo queda pendiente y no se repite automáticamente |
| Avisos públicos | `/privacidad` y `/eliminacion-de-datos`, texto/contacto aprobados por el usuario el 28 de noviembre; acceso sin sesión y revisión manual de solicitudes |
| Avisos de integración | Se oculta el aviso de éxito del canal configurado; permanecen las advertencias de configuración pendiente y errores |

Etapas: Nuevo cliente, En atención, En estudio de crédito, Crédito aprobado, Venta realizada, Seguimiento pendiente y Venta no concretada. Son clasificaciones comerciales; no crean ni aprueban créditos financieros.

Los resultados por asesor utilizan una ventana de 30 días y son **informativos**. **Atendidos** cuenta clientes únicos con una respuesta sustantiva confirmada del asesor; el mensaje auxiliar que identifica un audio o sticker no acredita atención por sí solo. **Ventas** cuenta clientes de ese grupo cuya venta fue atribuida al asesor responsable al registrar el cambio a Venta realizada y que continúan en esa etapa. No se inventan fechas o responsables históricos: sólo se usan los registros disponibles desde la activación de este seguimiento. **Conversión = ventas / atendidos**. Estas métricas no asignan conversaciones ni establecen bonificaciones.

**Asignados** muestra la cartera actual; no es el denominador de conversión por asesor. La media de respuesta usa muestras reales persistidas; sin muestras aparece “Sin datos”. La tarjeta general “Conversión comercial” conserva un resumen distinto: conversaciones actualmente en Venta realizada / total de clientes de la cobertura consultada. Ninguno de estos indicadores calcula comisiones.

El autor del mensaje es el usuario autenticado que lo envió, conservado en el historial; no se sustituye por el asesor al que se reasigne después la conversación. Si un mensaje histórico carece de autor, la interfaz indica “Autor no disponible”. El texto y las captions compatibles incluyen el nombre normalizado por el servidor. Audio y sticker utilizan dos mensajes: primero la identificación y después el archivo, que espera la aceptación de esa identificación. Un intento incierto conserva el borrador bloqueado; GET sólo consulta y “Continuar envío” utiliza el mismo intento y los bytes persistidos mediante POST explícito, sin volver a cargar el archivo. La cancelación depende de las capacidades comprobadas por el servidor.

Las plantillas sólo se habilitan si contienen una variable aprobada inequívoca en una línea `Asesor: {{n}}` o `Asesora: {{n}}`. El catálogo muestra ese valor de sólo lectura, la vista previa conserva las demás variables y el servidor vuelve a completar la firma con la identidad autenticada al enviar. No se modifica el texto fijo aprobado por Meta para añadir una firma arbitraria.

Al pulsar **RECHAZAR** en la plantilla **Retomar conversación**, el CRM registra la respuesta y pasa el chat a **Cerrados**. El cierre conserva el historial, el asesor asignado y la etapa comercial. **CONTINUAR** se registra como respuesta del cliente y permite seguir atendiendo el chat.

## Bandeja y Cerrados

**Bandeja** reúne los chats pendientes y en atención. **Cerrados** permite buscar y consultar el historial de los chats cerrados dentro del alcance de cada usuario. Cerrar o reabrir un chat cambia de apartado la conversación existente. Los filtros y la paginación se aplican dentro del apartado elegido. El tablero comercial conserva su vista por etapas. El cambio reutiliza el estado de conversación existente y no requiere migración.

Al filtrar por una etapa comercial como **Venta realizada**, el CRM muestra cuántas conversaciones coinciden en el otro apartado y ofrece abrirlo con los mismos filtros. Se cuentan coincidencias según los permisos del perfil antes de paginar.

El acceso rápido **No leídos** filtra la bandeja por los mensajes pendientes de lectura del perfil activo. Cada conversación con mensajes pendientes destaca el nombre y muestra un contador verde. El filtro se combina con la búsqueda, la etapa y la bandeja por asesor. El registro de lectura avanza hasta los mensajes del historial visible y se guarda por perfil. Una llegada posterior vuelve a aparecer sin leer. **Sin responder** sigue la atención pendiente del cliente.

## Operación del equipo

**Equipo** ordena a los asesores de mayor a menor conversión en los últimos 30 días y muestra ventas y atendidos junto a la posición. Administración central y auditoría conservan sus acciones de gestión. Los perfiles sin atendidos figuran como **Sin datos**.

**Fotos por QR** abre la captura en el celular. Al tomar o elegir una foto, el celular la sube y el chat que generó el código la adjunta al borrador automáticamente. Con el campo de mensaje enfocado, **Enter** envía la foto y **Shift+Enter** agrega un salto de línea. Si hay varias fotos, el CRM prepara la siguiente al liberar el adjunto del borrador. El código vence a los diez minutos y admite hasta seis fotos JPG o PNG de 5 MB cada una. Las fotos quedan disponibles para su recuperación durante 24 horas. Grupos utiliza el mismo mecanismo con alcance al grupo.

**Bienvenida** y **Agradecimiento por compra** quedan guardadas en Respuestas rápidas. `{nombre_asesor}` usa el nombre del perfil autenticado. Con `CRM_ADVISOR_WELCOME_REQUIRED=true`, el primer envío de texto libre de un asesor en un chat nuevo muestra **Enviar bienvenida**. Al aceptarlo WhatsApp, el asesor puede completar su respuesta con el borrador original. El flujo de plantillas aprobadas aplica la ventana de atención que exige Meta.

**Audios** reutiliza la grabación del CRM y la conversión a OGG/Opus. `CRM_AUDIO_ENABLED=true` habilita la grabación de voz tras verificar FFmpeg en Railway. Los audios sin campo de texto llevan un mensaje identificando al asesor que los envía. [Verificación de audio](CRM_AUDIO.md)

## Etiquetas desde el catálogo de financieras

La ficha del cliente ofrece un selector **Financiera** y el botón **Añadir etiqueta**. Las opciones proceden de las filas `FINANCIERA` del catálogo vigente `CatalogoPersonalVenta`, el mismo que utiliza ventas. Sólo se exponen identificador y nombre, sin personas de otros grupos ni porcentajes de intermediación. El catálogo es global y no tiene campos de activación o sede: la disponibilidad corresponde a las filas existentes.

Las altas de etiquetas se comprueban nuevamente contra el catálogo al guardar. Se evitan duplicados y se mantiene el límite de quince etiquetas. Los nombres se conservan completos, sin el antiguo límite de cuarenta caracteres. Las etiquetas históricas o de financieras retiradas siguen visibles y pueden conservarse o quitarse. Un fallo del catálogo bloquea únicamente las altas y permite reintentar, conservando el historial del CRM.

No requiere migración ni modifica el catálogo, cálculos financieros, credenciales o integración de WhatsApp. Se reutilizan las columnas, permisos, versión e idempotencia existentes del CRM.

Validación de esta ampliación: **217/217 pruebas CRM**, incluidas nueve SQL del catálogo y treinta pruebas de interfaz (subconjuntos del total), ESLint sin errores ni advertencias y build Webpack aprobado. La compilación tomó 71 segundos; TypeScript, 105 segundos; se generaron 155/155 páginas. El PDF compilado de proveedores pasó con dos lecturas de fuentes, cero AFM y ningún acceso a base. Las pruebas usan catálogo de QA aislado y no introducen datos de demostración en producción.

## Arrastre y nombre de clientes

Publicado en [`9b16aedf6999af958a7571f91c83d51b7640c2aa`](https://github.com/conectamos/conectamos/commit/9b16aedf6999af958a7571f91c83d51b7640c2aa), con 22 archivos, deployment `5bc2a6ff-6ca3-445f-8b6f-f450b6b84464` SUCCESS. El predeploy aplicó el cambio de `customName` y su verificador estricto confirmó trece tablas y tres triggers. Linux aprobó compilación, TypeScript, las 155 páginas y el PDF compilado.

La comprobación CUA posterior vio la nueva interfaz y la sesión real PRUEBAS activa, ahora con cero chats asignados. La API autenticada confirmó `schemaReady=true`, canal configurado, envío habilitado y `missing=[]`. No se cambiaron etapas ni nombres de clientes reales para simular una prueba. Los gestos de arrastre y la edición se verificaron en las pruebas automatizadas; falta su comprobación operativa con un chat autorizado asignado a esa sesión. La revisión anterior de una tarjeta real corresponde a la base publicada previamente, no a un arrastre o renombrado real de esta entrega.

En computador, cada tarjeta autorizada tiene un control **Arrastrar**. Soltarla sobre otra columna guarda automáticamente la etapa comercial mediante el mismo PATCH versionado del selector **Mover a etapa**, que se conserva para teclado y pantallas táctiles. El destino se resalta durante el gesto. Los conteos y la tarjeta se actualizan con la respuesta real del servidor; un conflicto obliga a revisar el estado vigente y un intento sin confirmación conserva su identificador para reintentar.

El nombre del cliente puede editarlo un asesor sobre sus chats asignados o un administrador/auditor sobre su cobertura. El nombre elegido se guarda como `CrmConversation.customName`, separado del nombre recibido de WhatsApp, y no se sobrescribe al recibir nuevos mensajes. La opción **Usar nombre de WhatsApp** elimina ese nombre personalizado. El teléfono, la identidad del contacto y los autores históricos se conservan. La búsqueda admite el nombre personalizado, el nombre de WhatsApp y el teléfono.

Esta ampliación requiere añadir la columna nullable `CrmConversation.customName` con `db:apply-crm`; conserva las trece tablas y sus triggers. El borrado definitivo elimina también el nombre personalizado. La auditoría registra la operación sin almacenar el nombre del cliente.

**Sin responder** indica que existe un mensaje entrante posterior a la última respuesta sustantiva confirmada. Un mensaje nuevo, incluso una confirmación breve del cliente, vuelve a activar la marca. El estado En atención y la etapa comercial son controles separados.

El número conservado en WhatsApp Business puede participar en grupos desde el celular. En esta modalidad de coexistencia, Meta no sincroniza los grupos con Cloud API: el CRM no ofrece recepción ni envío a esos grupos con firma del asesor. Véase la [comparación oficial de funciones de Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users#feature-comparison).

## Grupos de WhatsApp

El apartado **Grupos** admite un grupo autorizado de la cuenta de WhatsApp separada de CONECTAMOS. Administración central, auditoría y asesores activos incorporados a Equipo pueden consultar sus mensajes y responder con texto, fotos y audios. La API revalida sesión, perfil y pertenencia al equipo. El autor se toma de la sesión del CRM, se conserva en el historial y se añade al texto o a la descripción de la foto en WhatsApp. Los audios llevan la identificación en un mensaje inmediatamente anterior. Los mensajes recibidos muestran el nombre del participante cuando Meta lo proporciona.

`CrmGroup` y `CrmGroupMessage` se agregan mediante `npm run db:apply-crm`. El webhook compartido valida la firma de Meta y separa los eventos por cuenta, número y grupo. El historial y los estados de envío se guardan en esas tablas. La clave de intento evita un segundo envío ante un reintento del navegador. Los cambios se anuncian por SSE tras verificar acceso y los eventos de estado se aplican al mismo grupo. Los grupos quedan fuera de la asignación de clientes, las etapas y las métricas comerciales.

La pantalla indica que falta conectar el grupo hasta que se configure un grupo real. Las respuestas del CRM se envían dentro de la ventana de atención entre Meta y el grupo. Las confirmaciones visibles de entrega y lectura reflejan al menos un participante. La cuenta administra miembros y crea el grupo mediante la API de Meta. El historial indica el tipo de los adjuntos entrantes que esta versión no abre en el CRM.

### Activación del grupo real

1. Confirmar que Meta concedió el estado Cuenta empresarial oficial para la línea separada de Cloud API. Crear el grupo con la API de Meta y conservar su identificador real. [Requisitos de cuenta oficial](https://developers.facebook.com/documentation/business-messaging/whatsapp/official-business-accounts) · [Creación del grupo](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/get-started)
2. Configurar `CRM_WHATSAPP_GROUPS_WABA_ID`, `CRM_WHATSAPP_GROUPS_PHONE_NUMBER_ID`, `CRM_WHATSAPP_GROUPS_GROUP_ID` y `CRM_WHATSAPP_GROUPS_NAME` en Railway. Los identificadores de cuenta y número deben ser distintos a los del canal individual. El mismo callback `/api/integraciones/crm/whatsapp` recibe los eventos firmados de CONECTAMOS CRM. Asociar la aplicación a la nueva cuenta y configurar los campos de webhook de grupos en Meta.
3. Usar `CRM_WHATSAPP_GROUPS_ACCESS_TOKEN` con alcance a la cuenta y número nuevos y una `CRM_WHATSAPP_GRAPH_API_VERSION` compatible. Mantener `CRM_WHATSAPP_GROUPS_SEND_ENABLED` desactivado hasta validar el grupo y su recepción real. Invitar a los integrantes por el flujo de Meta.
4. Verificar un mensaje entrante y responder desde dos cuentas de asesor. Comprobar el nombre y el texto en el CRM y en WhatsApp, la revocación por retiro de Equipo y los estados de entrega del grupo. Habilitar envíos reales requiere la validación de la cuenta oficial, la línea y el grupo, además de una ventana de atención vigente.

## Tablero y eliminación definitiva

La navegación distingue Bandeja, Tablero y Equipo. El tablero consulta `GET /api/crm/board`, sin derivar sus totales de las primeras conversaciones de la bandeja. Cada etapa tiene total y página propios; la respuesta conserva totales para las siete etapas. Cambiar de página o recibir una actualización mantiene la posición de cada columna. El selector accesible Mover a etapa usa el mismo PATCH versionado e idempotente de gestión comercial; una respuesta antigua no sustituye al refresco más reciente. El asesor retirado sólo consulta su historial cerrado y no recibe controles de movimiento activos.

Eliminar historial es una acción distinta de retirar a un asesor. Requiere administrador central o auditor, permiso `canDelete` revalidado en servidor y confirmación exacta `ELIMINAR` sobre el chat seleccionado. El DELETE exige `version`, `requestId` y `confirmation`. Ante pérdida del ACK, la interfaz conserva el mismo intento, consulta el estado y repite el mismo cuerpo/UUID; GET404 por sí solo no anuncia éxito. Un envío `sending` o `uncertain` bloquea el borrado con 409 hasta su conciliación. Sólo un ACK confirmado limpia selección, mensajes, borrador, visor y bandeja de la interfaz.

La transacción elimina físicamente de la base activa mensajes, adjuntos/binarios, outbox, notas, tareas, muestras de respuesta y alias de ese chat. Conserva el padre como constancia sin nombre, teléfono ni historial visible, marcada con `deletedAt`, y mantiene la auditoría inmutable. `CrmDeletedEvent` guarda digests SHA-256 de los identificadores de eventos ya eliminados para impedir que sus reintentos reconstruyan ese contenido. No es un bloqueo universal de callbacks antiguos que nunca se hubieran recibido. Un mensaje nuevo del mismo contacto puede crear un chat nuevo sin recuperar el historial anterior. No hay archivo/restauración del chat eliminado. Las copias existentes en WhatsApp, dispositivos externos, servicios de terceros o respaldos no se purgan mediante esta acción.

## Permisos e independencia

El asesor se identifica por `PerfilVendedor.id`, no por el login base de sede. El alcance global se concede al administrador central y al auditor con perfil efectivo AUDITOR o sesión de auditor sin perfil seleccionado, sujetos a los controles de vigencia existentes. Ambos pueden asignar y reasignar manualmente a integrantes activos del CRM con sede vigente; no se exige que estén conectados o disponibles. La nueva ampliación permite también a ambos consultar candidatos, agregar/retirar integrantes y eliminar definitivamente contenido de un chat, con revalidación del rol dentro de la transacción. Administrar respuestas rápidas sigue exigiendo administrador central. Un perfil VENDEDOR seleccionado conserva su bandeja propia aunque el login base sea ADMIN o AUDITOR; otros perfiles no heredan alcance global. Bodega, facturador, apoyo y supervisor no reciben acceso por esa condición.

Página y backend validan acceso. Las transacciones vuelven a comprobar usuario, perfil, sede y sesión. Reasignar retira acceso a mensajes y medios del anterior asesor. Un contacto recurrente conserva su asesor si sigue siendo integrante activo con sede vigente, aunque esté desconectado; si el responsable dejó de ser válido, el nuevo ingreso queda pendiente para asignación manual. Ni abrir el CRM ni anunciar disponibilidad incorpora perfiles al equipo o asigna conversaciones.

Retirar a un integrante pone sus conversaciones abiertas y pendientes en `pending`, sin responsable, dentro de la misma transacción. Cancela los intentos `queued` cuyo POST aún no comenzó; conserva los resultados de envíos iniciados o inciertos para conciliación, junto con sus autores y mensajes. Las conversaciones cerradas mantienen al responsable histórico y el asesor retirado sólo puede consultarlas, sin enviar mensajes ni modificar su gestión. No se elimina ningún usuario, perfil ni historial. La interfaz confirma este efecto antes del retiro y trata el rechazo específico de presencia de un retirado sin borrar su acceso legítimo de consulta.

El webhook verifica HMAC sobre bytes originales, WABA, línea, identidad y formato. Los medios verifican MIME, firma binaria, tamaño e integridad. Las respuestas no exponen tokens, leases, bytes internos ni errores SQL.

Las tablas y conexión son propias de CONECTAMOS. No se copiaron conversaciones, clientes, números, credenciales o configuraciones FINSERPAY. No hay fallback a secretos OTP, Dapta o PayJoy ni consultas a la base de FINSERPAY. No hay datos de demostración en el producto; fixtures y HTML sintéticos están limitados a QA.

## Migración ya ejecutada y actualización

La publicación inicial corresponde al commit `8157080dbbdec6f6cfe9bd99a2430415fada9ac3` y deployment Railway `f400b3b9-2c64-4973-8b6b-3e04cedac415`, confirmado SUCCESS. En ese predeploy se ejecutó la migración aditiva: el log confirmó doce tablas y tres triggers verificados. La asignación manual y Equipo seleccionado ya están desplegados y volvieron a superar esa verificación; su evidencia se detalla en [CRM_DESPLIEGUE_PRODUCCION.md](CRM_DESPLIEGUE_PRODUCCION.md).

Para una instalación nueva o la verificación repetible del esquema, con la `DATABASE_URL` propia de CONECTAMOS:

```sh
npm ci
npm run db:apply-crm
npm run build
```

`db:apply-crm` ejecuta migraciones aditivas y repetibles durante el predeploy, con bloqueo de instalación y verificación posterior. El esquema de conversaciones individuales y grupos verifica 16 tablas y tres triggers e incluye `CrmReadState` para las lecturas del CRM. La migración de captura verifica aparte `CrmPhotoCapture` y `CrmCapturedPhoto`. Los adjuntos de Grupos y las fotos borrador permanecen asociados a sus respectivos chats. El borrado definitivo de una conversación elimina también sus fotos borrador.

El predeploy de producción conserva los pasos de CIERRE y PayJoy y ejecuta `db:apply-crm`. `db push` no sustituye el SQL porque no instala funciones/triggers. Los modelos Prisma reflejan las relaciones para evitar eliminarlas en cambios posteriores. La pertenencia al equipo reutiliza `CrmAdvisor.enabled` y `CrmRoundRobin` se conserva sin asignar chats. La versión manual anterior no necesitó DDL nuevo; esta actualización de borrado sí requiere la ampliación aditiva descrita arriba.

Administrador central y auditor incorporan perfiles desde CRM → Equipo → Agregar asesor; el selector sólo lista candidatos elegibles reales no incorporados. Equipo muestra únicamente integrantes, incluidos los temporalmente inactivos como no asignables. Ambos pueden retirar integrantes con la confirmación y efectos descritos arriba. Estos permisos están publicados; su revisión visual global con sesiones reales de ambos roles sigue pendiente.

**Conexión y disponibilidad:** el asesor debe abrir su CRM para que esa pantalla envíe el pulso de presencia, programado cada 25 segundos. Con sesión vigente y pulso de menos de 90 segundos se muestra Conectado. Entrar a otras pantallas de CONECTAMOS, incorporar al asesor o listar Equipo desde administración/auditoría no inicia su sesión de CRM ni genera presencia en su nombre. Un asesor puede estar Conectado y No disponible; para anunciar disponibilidad debe activarla desde su propio CRM. La preferencia de disponibilidad por sí sola tampoco acredita una conexión vigente. Son indicadores informativos: se puede asignar manualmente a un integrante activo aunque esté desconectado o no disponible.

## Configuración del canal y activación verificada

La configuración usa exclusivamente activos de CONECTAMOS y secretos introducidos en Railway, nunca en el repositorio. Meta confirmó la publicación de CONECTAMOS CRM, App ID `1691348399315839`. La cuenta WhatsApp/Messaging account `1449984563730130` y la línea `1419340044599740` fueron verificadas por Graph con el token propio. La suscripción conserva tanto la aplicación propia como Kapso; no se reemplazó la aplicación del proveedor de coexistencia.

Después de la autenticación del usuario en Meta, el App Secret legítimo se obtuvo en memoria de la sesión de automatización y se guardó directamente en Railway. No se conservó en archivos ni en el chat. El token de usuario del sistema tiene únicamente `whatsapp_business_messaging` y `whatsapp_business_management`, acceso Developer sobre la aplicación propia y Todo sólo sobre la cuenta WhatsApp propia. No quedan credenciales pendientes.

La revisión automática rechazó inicialmente habilitar los dos indicadores de envío y control humano. El usuario autorizó después sus valores exactos `true`, confirmó que no había bot y se aplicaron en Railway. La consulta de agentes de texto del workspace CONECTAMOS de Dapta devolvió cero filas. El workspace continúa dentro de la facturación compartida de la cuenta existente; no se afirma independencia de facturación de Dapta ni se accedió a conversaciones o configuraciones de FINSERPAY.

| Variable del servidor | Uso |
| --- | --- |
| `DATABASE_URL`, `SESSION_SECRET` | Base y sesiones existentes de CONECTAMOS |
| `CRM_WHATSAPP_ACCESS_TOKEN` | Token privado de la cuenta propia con permisos de mensajería y consulta de cuenta/plantillas |
| `CRM_WHATSAPP_APP_SECRET` | Firma del webhook |
| `CRM_WHATSAPP_VERIFY_TOKEN` | Suscripción del webhook |
| `CRM_WHATSAPP_PHONE_NUMBER_ID` | Identificador de línea propia |
| `CRM_WHATSAPP_BUSINESS_ACCOUNT_ID` | WABA propia |
| `CRM_WHATSAPP_DISPLAY_PHONE` | Número propio E.164 con `+` |
| `CRM_WHATSAPP_GRAPH_API_VERSION` | Versión Graph habilitada; sin default ni fallback |
| `CRM_WHATSAPP_SEND_ENABLED` | Configurado en `true`, con autorización expresa |
| `CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED` | Configurado en `true`, con confirmación expresa de ausencia de bot |
| `CRM_AUDIO_ENABLED` | Deshabilitado; opcional después de instalar FFmpeg con libopus |

Antes de enviar se verifica por Graph que el número y Phone Number ID pertenezcan a la WABA configurada. Completar variables no prueba la conexión. El indicador de control humano no realiza una transferencia automática en Dapta.

El callback `https://conectamos.app/api/integraciones/crm/whatsapp` ya está verificado y guardado en la aplicación publicada, con `messages` y `smb_message_echoes` suscritos en v27.0. Se observaron POST auténticos de Meta con HTTP 200. SSE requiere PostgreSQL con soporte LISTEN; no un pool limitado a transacciones.

El `GET /api/crm` autenticado devolvió `integration.configured=true`, `canSend=true`, `canTemplates=true`, `canAudio=false`, `missing=[]` y `status="configured"`. Se comprobó además una prueba real con un contacto autorizado, sin conservar aquí sus datos personales ni los identificadores de mensaje o conversación: el texto entrante «Prueba de integración CONECTAMOS» quedó persistido y la respuesta de dos líneas `Administrador:` / `PRUEBA`, enviada por el usuario desde otra sesión administrativa, quedó persistida con autor Administrador y llegó a estado `read`. La revisión sólo inspeccionó la interfaz y los registros; no ejecutó ese envío. La entrada quedó inicialmente en pendientes, sin asesor asignado. No se usaron fixtures en ese intercambio del producto.

En la revisión anterior, la sesión de asesor estaba deshabilitada, sin conversaciones asignadas y sin acceso al chat pendiente ajeno. Después del despliegue actual el perfil PRUEBAS ya estaba incorporado y activo, con presencia online y una conversación propia en atención asignada previamente por el usuario. La revisión no efectuó esa incorporación ni asignación.

Con esa sesión real se verificaron las siete columnas del Tablero, la tarjeta asignada y su selector de etapa; abrir la tarjeta llevó al chat correcto. La vista de escritorio y la de 390 px no presentaron desbordamiento horizontal de página: las columnas de 280 px utilizaron su scroll interno. El asesor no mostró botones Eliminar y el aviso de canal sano estuvo ausente. No se movió la etapa ni se ejecutaron cambios de personal, borrados o envíos durante esta QA. El viewport se restableció y la actividad CUA se cerró.

`GET /api/crm` autenticado confirmó `schemaReady=true`, configuración/envío/plantillas habilitados, `canAudio=false`, `missing=[]`, `advisorCandidates=[]` y alcance propio. Sin cookie, `/api/crm`, `/api/crm/board` y `/api/crm/events` respondieron HTTP 401; `/privacidad` y `/eliminacion-de-datos`, HTTP 200. Esta comprobación registra estados HTTP, no una nueva inspección de cabeceras.

Los avisos públicos `/privacidad` y `/eliminacion-de-datos` usan una fuente común en `lib/crm-privacy-content.ts`; el texto y el contacto `andres03bk@gmail.com` fueron aprobados por el usuario el 28 de noviembre de 2026. El registro revisable está en [CRM_PRIVACIDAD_BORRADOR.md](CRM_PRIVACIDAD_BORRADOR.md), cuyo nombre se conserva aunque el contenido ya está aprobado. Se quitó la marca de borrador y el `noindex` de las páginas. Su lectura no consulta sesión ni elimina la cookie financiera; sólo estas dos rutas se exceptúan del control global. Las solicitudes de consulta, corrección o supresión se reciben por correo y requieren revisión manual, sin prometer borrado automático o plazos no acordados.

Contratos: [colección oficial WhatsApp de Meta](https://www.postman.com/meta/whatsapp-business-platform), [verificación oficial de webhooks](https://whatsapp.github.io/WhatsApp-Nodejs-SDK/api-reference/webhooks/start/).

## Archivos

| Grupo | Archivos |
| --- | --- |
| Contratos/permisos | `lib/crm-core.ts`, `crm-types.ts`, `crm-template-types.ts` |
| Persistencia | `lib/crm-storage.ts`, `prisma/schema.prisma`, `scripts/apply-crm-schema.sql`, `verify-crm-schema.mjs` |
| Integración | `lib/crm-meta.ts`, `crm-meta-identity.ts`, `crm-meta-sticker.ts`, `crm-meta-verification-cache.ts`, `crm-meta-templates.ts`, `crm-messaging.ts` |
| Identificación | `lib/crm-signature.ts`; firma persistida en texto/caption, dependencia durable para audio/sticker y variable de plantilla |
| HTTP/SSE/audio | `lib/crm-http.ts`, `crm-realtime.ts`, `crm-audio.ts` |
| APIs | `app/api/crm/**/route.ts`; webhook `app/api/integraciones/crm/whatsapp/route.ts` |
| Interfaz | `app/dashboard/crm/`: page, loading, workspace, team-panel, commercial-board, delete-conversation, crm-ui, image-viewer, composer-tools, template-composer, quick-replies y módulos CSS |
| Navegación | `app/dashboard/page.tsx`, `_components/operations-dashboard.tsx`, `_components/sales-role-dashboard.tsx` |
| Avisos públicos | `app/privacidad/page.tsx`, `app/eliminacion-de-datos/page.tsx`, `app/_components/crm-public-policy.*`, `lib/crm-privacy-content.ts`, guards globales y excepción exacta en `lib/bodega-route-access.ts` |
| Pruebas/QA | `tests/crm-*.test.mjs`, `crm-test-helpers.mjs`, `tests/helpers/crm-ui-harness.mjs`, `crm-composer-harness.mjs`, `scripts/render-crm-ui-qa.mjs`; regresiones de sesión, bodega y navegación |
| Operación | `package.json`, `package-lock.json`, `DEPLOYMENT-RAILWAY.md`, este informe y revisión técnica |

El [inventario completo de archivos del CRM](CRM_ARCHIVOS.txt) incluye las ampliaciones posteriores. La actualización funcional `4883bbbfe0f1288c6a877576e4b0945035930d14` modifica o añade 31 archivos detallados en [CRM_DESPLIEGUE_PRODUCCION.md](CRM_DESPLIEGUE_PRODUCCION.md). También se adaptó `tests/proveedores-recibo-build.cjs` para verificar el generador PDF compilado con Turbopack y Webpack conservando sus comprobaciones. El harness de ventas se ajustó al import de permisos introducido previamente por CIERRE.

La modificación previa en `tests/payjoy-dapta-ui.test.mjs` y los archivos preexistentes sin seguimiento no pertenecen a este trabajo.

## Validación automatizada y de producción

Para la ampliación de arrastre y nombres se aprobó la ejecución completa de `npm run test:crm`: **205/205**, sin fallos ni omisiones. Incluye las 19 pruebas de tablero/arrastre, 27 de interfaz y ocho SQL de renombrado, que se solapan con ese total. ESLint de los archivos de código modificados terminó sin errores ni advertencias. Prisma se validó y se regeneró usando una URL local de validación, sin conexión a una base real. El build final Webpack completó compilación en 63 segundos, TypeScript en 93 segundos, 155/155 páginas y trazas; la prueba del PDF compilado produjo 271607 bytes, dos lecturas de fuentes, cero AFM y ningún acceso a base de datos. Las pruebas SQL comprobaron aplicación repetida de la migración y rechazo del esquema si falta `customName`.

La actualización actual aprobó suite global, regresión seleccionada, TypeScript, ESLint, builds local/Linux y PDF compilado; está desplegada con la migración verificada y QA real del tablero de asesor. Los contadores se solapan y no deben sumarse como pruebas únicas. Estas comprobaciones no acreditan adjuntos, plantillas, movimientos de etapa, gestión global de integrantes o borrados reales en producción.

| Comprobación | Resultado |
| --- | --- |
| Suite `test:crm`, versión inicial | 85 pruebas aprobadas: 83 en ejecución consolidada y dos adicionales de integración completa; 0 fallos y 0 omitidas |
| Integración completa inicial | HMAC/parser y adaptador reales + mensajería + SQL/PGlite: reparto, texto, PDF, entrega, reasignación y recuperación; únicamente HTTP del proveedor se reemplaza por fixtures |
| Regresiones iniciales de login, sesión, navegación y bodega | 52 pruebas aprobadas |
| Actualización UI, recuperación/firma, políticas, sesión/cookie financiera, bodega y navegación | 66 pruebas aprobadas en una ejecución consolidada, 0 fallos; incluyen POST resume JSON sin reupload, consulta sin envío, cancelación según flags y firma de plantilla de sólo lectura |
| Contrato ampliado de ventas | 16 pruebas aprobadas después de actualizar el harness a su dependencia real; antes, con página y prueba idénticas a HEAD, fallaban siete por import no inyectado. Incluye una comprobación adicional de los permisos de CIERRE |
| ESLint de los archivos actuales de interfaz, firmas de plantilla, fuente de políticas, scripts y nuevas pruebas UI | Aprobado sin errores ni advertencias |
| Suite global `npm run test:crm` de la versión operativa anterior | 125/125 aprobadas, 0 fallos y 0 omitidas |
| Regresión ampliada anterior de login, sesión, ventas, operaciones y BODEGA | 163/163 aprobadas, 0 fallos y 0 omitidas |
| TypeScript y ESLint del manifiesto de la versión anterior | Aprobados sin errores; ESLint sin advertencias |
| Build de producción de la versión anterior | `next build --webpack` completo: compilación, TypeScript, 155 páginas, rutas y trazas aprobados |
| PDF compilado de proveedores, versión anterior | Aprobado: PDF válido, dos lecturas de fuentes incluidas, cero intentos AFM y cero accesos a base; modelos Prisma sin cambios respecto de la migración ya publicada |
| UI de la versión manual publicada y recuperación de mensajes | 29/29 pruebas aprobadas en esa versión; el alcance entonces reservaba incorporar/retirar al administrador |
| UI de la ampliación de auditoría y recuperación de mensajes | 31/31 pruebas aprobadas, 0 fallos: auditor con candidatos y controles Agregar/Retirar, confirmación antes del retiro, respuestas rápidas reservadas al administrador y ayuda de presencia; conserva pruebas de asignación offline, histórico, firma y recuperación |
| UI actual consolidada: auditoría, tablero, borrado y recuperación | 48/48 pruebas aprobadas, 0 fallos: incluye las 31 anteriores, nueve de tablero y ocho de borrado. Totales/páginas reales, permisos de consulta, conflictos, respuestas fuera de orden, UUID estable y ACK perdido; sin ejecutar borrados de producción |
| Backend focal de la ampliación de auditoría | 27 pruebas aprobadas; los resultados se solapan con la suite global actual y no se suman como cobertura única |
| Presencia SQL `tests/crm-presence.test.mjs` | 2 pruebas aprobadas: incorporar no inventa conexión, conectado puede estar no disponible, vencimiento a 90 segundos y sesión reemplazada/inactiva no se reactiva mediante presencia |
| ESLint de UI, harness y script QA actuales | Aprobado sin errores ni advertencias |
| Suite global de la actualización manual `npm run test:crm` | 141/141 aprobadas, 0 fallos y 0 omitidas |
| Regresión ampliada de la actualización manual | 163/163 aprobadas, 0 fallos y 0 omitidas |
| TypeScript independiente y ESLint de la actualización manual | Aprobados; ESLint sin errores ni advertencias |
| Build local de la actualización manual | Webpack completo aprobado: compilación, TypeScript, 155 páginas, rutas y trazas; PDF de proveedores compilado aprobado |
| Publicación de la actualización manual | Commit `1175b0e4eb9faab2b9267e1d342b5eb477497f5c`; deployment `58b5a9af-9136-4b32-bc3c-c412af70d811` SUCCESS; Linux Turbopack, TypeScript, PDF y predeploy aprobados |
| Ejecución global final de la ampliación actual `npm run test:crm` | 182/182 aprobadas, exit 0; incluye el contrato de orden de bloqueo SQL de borrado |
| Regresión actual seleccionada: login, sesión, operaciones y ventas | 58/58 aprobadas, exit 0; alcance distinto de las 163 regresiones históricas, sin sumar contadores |
| TypeScript independiente actual | Aprobado, exit 0 |
| ESLint actual: fuentes del manifiesto y complemento de archivos nuevos | Aprobado, exit 0, sin errores ni advertencias |
| Build Webpack actual | Aprobado, exit 0: compilación en 43 segundos, TypeScript interno en 2,5 minutos, generación estática 155/155 y trazas completas |
| PDF compilado de proveedores actual | Aprobado, exit 0: PDF de 271607 bytes, dos lecturas de fuentes, cero accesos AFM y `databaseAccess=false` |
| Build Linux actual | Aprobado: compilación 8,3 segundos, TypeScript 22,6 segundos, generación 155/155 y PDF de 271607 bytes con dos lecturas de fuentes, cero AFM y sin acceso a base |
| Migración y publicación actuales | Commit `4883bbbfe0f1288c6a877576e4b0945035930d14`, 31 archivos; deployment `7a82ec4b-56ac-4938-b5ce-0f2e8204cfb0` SUCCESS; predeploy verificó 13 tablas y 3 triggers |
| QA visual actual de asesor | CUA con perfil real incorporado/activo y un chat propio: siete columnas, tarjeta/selector, abrir tarjeta al chat, escritorio y 390 px sin desbordamiento de página; scroll interno de columnas; cero botones Eliminar y banner sano ausente |
| Cobertura visual pendiente | Equipo y alcance global de administrador/auditor, movimiento real de etapa y diálogo de eliminación no comprobados con esos roles; sin borrado de chats reales durante QA |
| HTTP actual sin cookie | `/api/crm`, `/api/crm/board`, `/api/crm/events`: 401; `/privacidad` y `/eliminacion-de-datos`: 200 |
| Publicación inicial en Railway | Build Turbopack/TypeScript y prueba PDF aprobados; deployment `f400b3b9-2c64-4973-8b6b-3e04cedac415` SUCCESS |
| Instalador y verificador SQL | Aplicación repetida y estructura verificadas en pruebas; migración inicial y verificador completados también en producción |
| Despliegue operativo de configuración | `55e0df63-a1fb-47cd-8e35-8f21d04b9644` SUCCESS, commit `c58e00466ea7e72fc884c56833b84b29352864a1` |
| QA anterior en navegador | Avisos públicos comprobados en escritorio/móvil; asesor entonces deshabilitado y sin acceso a pendientes ajenos. La QA actual del asesor incorporado está registrada por separado |
| Mensajería real autorizada | Entrada persistida y respuesta firmada enviada por el usuario desde otra sesión administrativa; outbox y mensaje saliente con autor Administrador, aceptación y lectura confirmadas |

Última ejecución focal de la actualización manual y generación de vistas QA:

```sh
node --test tests/crm-delete-ui.test.mjs tests/crm-board-ui.test.mjs tests/crm-ui.test.mjs tests/crm-composer-recovery-ui.test.mjs
node scripts/render-crm-ui-qa.mjs
```

Las pruebas SQL usan PostgreSQL embebido PGlite aislado. Las pruebas de proveedor controlan el transporte sin enviar mensajes. El harness HTML identifica fixtures de QA y genera vistas de Equipo, `tablero-asesor.html`, `tablero-auditor.html`, `tablero-historial-consulta.html` y `eliminacion-confirmacion.html` dentro de `output/crm-qa/`. Ese material está separado del intercambio real autorizado y no se presenta como evidencia de producción. La aplicación sin configuración muestra el estado pendiente y no fabrica conversaciones ni resultados.

## Pendientes y límites

1. Completar revisión real del alcance global de administrador/auditor, gestión de Equipo y movimiento de etapas. El tablero del asesor ya fue revisado en escritorio/móvil; publicación y migración están aplicadas. El diálogo y borrado tienen pruebas aisladas, sin eliminar chats reales para presentar QA como terminada.
2. Probar adjuntos, audio/sticker con encabezado durable, recuperación y plantillas en el canal real; la prueba real completada fue de texto. Instalar FFmpeg sólo si se necesita grabación desde navegador. Adjuntar audio compatible no necesita conversor y `canAudio=false` refleja la grabación/conversión deshabilitada.
3. Crear/aprobar plantillas propias con la variable de identificación del asesor y probarlas en producción. `canTemplates=true` indica capacidad habilitada, no acredita un catálogo propio aprobado y compatible. Autenticación, parámetros nombrados y cabeceras multimedia siguen fuera del catálogo compatible de este alcance.
4. Funciones auxiliares de la fuente aún no portadas: reenvío entre chats, biblioteca/favoritos de stickers, marcas de no leído/lectura compartida, secciones de tablero personalizables, cierre masivo y Push. El nuevo tablero usa las siete etapas fijas; no afirma paridad con secciones personalizables de la fuente. Envío/recepción WEBP y citas están implementados. No quedan credenciales del canal pendientes.
5. Medios entrantes conservan referencia/hash del proveedor y dependen de su retención; no hay archivo perpetuo de sus binarios. Los adjuntos salientes sí tienen bytes durables locales.
6. Falta prueba de carga con múltiples procesos sobre PostgreSQL del entorno final. PGlite valida SQL y comportamiento, pero no sustituye esa prueba de operación.
7. El detalle muestra los últimos 200 mensajes y hasta 100 notas/tareas, con aviso de truncamiento. El historial de chats no eliminados permanece persistido; todavía no hay navegación de páginas anteriores en la interfaz. El tablero sí pagina independientemente cada columna.
8. La eliminación del contenido activo no purga copias de WhatsApp, dispositivos, servicios externos ni backups; conserva auditoría y digests operativos. No incluye restauración del chat eliminado.
