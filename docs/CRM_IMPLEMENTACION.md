# CRM de CONECTAMOS

28 de noviembre de 2026. El CRM está operativo en producción con la aplicación Meta propia publicada, configuración completa y envío habilitado. Se verificó un intercambio real autorizado: entrada persistida, respuesta firmada enviada por el usuario desde una sesión administrativa y confirmación de lectura. La versión operativa de permisos de auditores, identificación de mensajes y avisos públicos corresponde al código `bafa6bd94d293935d668550dd6e83743885ef0f4` (45 archivos), con informes posteriores en `c58e00466ea7e72fc884c56833b84b29352864a1`. El despliegue operativo `55e0df63-a1fb-47cd-8e35-8f21d04b9644`, basado en ese último commit, terminó en SUCCESS.

La actualización de **asignación exclusivamente manual y equipo seleccionado del CRM** está publicada en `1175b0e4eb9faab2b9267e1d342b5eb477497f5c` (22 archivos) y desplegada con éxito en Railway (`58b5a9af-9136-4b32-bc3c-c412af70d811`). La configuración de WhatsApp y la conservación de la entrada y respuesta reales se volvieron a comprobar después del despliegue. La migración inicial ya se ejecutó; esta actualización reutiliza el esquema y no requiere DDL adicional.

## Revisión y reutilización

Ver [CRM_REVISION_TECNICA.md](CRM_REVISION_TECNICA.md). Se revisaron ambos proyectos antes de modificar la aplicación. La fuente principal fue el CRM avanzado de FINSERPAY en `.worktrees/recaudo-por-corte-20261014`, HEAD revisado `80923658`; la raíz contiene una versión anterior. FINSERPAY se mantuvo en lectura.

Se adaptaron transporte Meta, validación de identidad/archivos, plantillas, outbox con leases, protección HTTP, conversión de audio, broker LISTEN/NOTIFY y componentes de interfaz. Persistencia y permisos se ajustaron a los perfiles y sedes reales de CONECTAMOS. La selección de integrantes del equipo CRM, presencia informativa y etapas comerciales son adaptaciones propias. La asignación de conversaciones queda bajo control manual de administración y auditoría.

## Funciones

| Área | Resultado |
| --- | --- |
| Asesor | CRM en perfil VENDEDOR; bandeja y archivos exclusivamente de sus clientes asignados |
| Administración y auditoría | Administrador central y auditor acceden a todas las conversaciones, bandejas por asesor y asignación/reasignación manual; sólo el administrador central agrega/retira integrantes y administra respuestas rápidas |
| Equipo seleccionado | Sólo integrantes incorporados al CRM; Agregar utiliza candidatos VENDEDOR reales y vigentes, separados del equipo; Retirar conserva usuarios, perfiles e historial |
| Asignación | Nuevos chats pendientes; administrador/auditor asigna a un integrante activo, incluso desconectado; conserva responsable recurrente vigente; sin autoasignación por llegada, incorporación o presencia |
| Presencia | Sesión real, usuario/perfil/sede vigentes y estado informativo de conexión/disponibilidad; presencia vence en 90 segundos y no decide la asignación manual |
| Mensajes | Texto, citas, JPEG/PNG, PDF, audio, video, stickers WEBP, visor y medios privados; autor real persistido y visible en cada mensaje saliente |
| Identificación en WhatsApp | Nombre autenticado en texto/caption; audio y sticker con mensaje previo firmado; plantillas con variable aprobada de asesor, completada por el servidor |
| Gestión | Cierre/reapertura, notas, tareas, etiquetas y respuestas rápidas administradas |
| Comercial | Las siete etapas solicitadas, filtros, clientes atendidos, ventas y conversión por asesor |
| Plantillas | Catálogo real, variables, vista previa y confirmación; revisión del catálogo antes de enviar; contacto fuera de ventana de texto |
| Audio grabado | Conversor OGG/Opus; necesita FFmpeg y habilitación del servidor |
| Tiempo real | PostgreSQL LISTEN/NOTIFY → SSE, revalidación, reconexión y consulta periódica de respaldo |
| Entrega | Outbox durable y estados reales; un POST ambiguo queda pendiente y no se repite automáticamente |
| Avisos públicos | `/privacidad` y `/eliminacion-de-datos`, texto/contacto aprobados por el usuario el 28 de noviembre; acceso sin sesión y revisión manual de solicitudes |

Etapas: Nuevo cliente, En atención, En estudio de crédito, Crédito aprobado, Venta realizada, Seguimiento pendiente y Venta no concretada. Son clasificaciones comerciales; no crean ni aprueban créditos financieros.

Los resultados por asesor utilizan una ventana de 30 días y son **informativos**. **Atendidos** cuenta clientes únicos con una respuesta sustantiva confirmada del asesor; el mensaje auxiliar que identifica un audio o sticker no acredita atención por sí solo. **Ventas** cuenta clientes de ese grupo cuya venta fue atribuida al asesor responsable al registrar el cambio a Venta realizada y que continúan en esa etapa. No se inventan fechas o responsables históricos: sólo se usan los registros disponibles desde la activación de este seguimiento. **Conversión = ventas / atendidos**. Estas métricas no asignan conversaciones ni establecen bonificaciones.

**Asignados** muestra la cartera actual; no es el denominador de conversión por asesor. La media de respuesta usa muestras reales persistidas; sin muestras aparece “Sin datos”. La tarjeta general “Conversión comercial” conserva un resumen distinto: conversaciones actualmente en Venta realizada / total de clientes de la cobertura consultada. Ninguno de estos indicadores calcula comisiones.

El autor del mensaje es el usuario autenticado que lo envió, conservado en el historial; no se sustituye por el asesor al que se reasigne después la conversación. Si un mensaje histórico carece de autor, la interfaz indica “Autor no disponible”. El texto y las captions compatibles incluyen el nombre normalizado por el servidor. Audio y sticker utilizan dos mensajes: primero la identificación y después el archivo, que espera la aceptación de esa identificación. Un intento incierto conserva el borrador bloqueado; GET sólo consulta y “Continuar envío” utiliza el mismo intento y los bytes persistidos mediante POST explícito, sin volver a cargar el archivo. La cancelación depende de las capacidades comprobadas por el servidor.

Las plantillas sólo se habilitan si contienen una variable aprobada inequívoca en una línea `Asesor: {{n}}` o `Asesora: {{n}}`. El catálogo muestra ese valor de sólo lectura, la vista previa conserva las demás variables y el servidor vuelve a completar la firma con la identidad autenticada al enviar. No se modifica el texto fijo aprobado por Meta para añadir una firma arbitraria.

## Permisos e independencia

El asesor se identifica por `PerfilVendedor.id`, no por el login base de sede. El alcance global se concede al administrador central y al auditor con perfil efectivo AUDITOR o sesión de auditor sin perfil seleccionado, sujetos a los controles de vigencia existentes. Ambos pueden asignar y reasignar manualmente a integrantes activos del CRM con sede vigente; no se exige que estén conectados o disponibles. Agregar/retirar integrantes y administrar respuestas rápidas exige administrador central, también dentro de la transacción. Un perfil VENDEDOR seleccionado conserva su bandeja propia aunque el login base sea ADMIN o AUDITOR; otros perfiles no heredan alcance global. Bodega, facturador, apoyo y supervisor no reciben acceso por esa condición.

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

`db:apply-crm` ejecuta SQL aditivo y repetible en una transacción, con bloqueo de instalación y verificación posterior de tipos, columnas, índices, restricciones, relaciones y triggers. Crea doce tablas: `CrmAdvisor`, `CrmRoundRobin`, `CrmConversation`, `CrmContactAlias`, `CrmMessage`, `CrmNote`, `CrmTask`, `CrmQuickReply`, `CrmAudit`, `CrmRequest`, `CrmReply` y `CrmResponseSample`. No cambia tablas financieras ni ejecuta DDL en peticiones.

El predeploy de producción ya conserva los pasos de CIERRE y PayJoy y añade `db:apply-crm`. `db push` no sustituye el SQL porque no instala funciones/triggers. Los modelos Prisma reflejan las relaciones para evitar eliminarlas en cambios posteriores. La pertenencia al equipo reutiliza `CrmAdvisor.enabled`; se conservan las tablas existentes, incluida `CrmRoundRobin`, sin usar ésta para asignar chats. La actualización manual de equipo, permisos y cancelación no requiere migración adicional ni DDL nuevo.

El administrador incorpora perfiles desde CRM → Equipo → Agregar asesor; el selector sólo lista candidatos elegibles reales no incorporados. Equipo muestra únicamente integrantes, incluidos los temporalmente inactivos como no asignables. El auditor no puede agregar ni retirar. La disponibilidad es informativa y no incorpora asesores, distribuye pendientes ni condiciona la asignación manual.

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

La sesión propia de asesor usada para la revisión permaneció deshabilitada, con cero conversaciones asignadas y sin acceso a esa conversación pendiente. Esto comprueba esa separación concreta de alcance; no sustituye una revisión administrativa completa, una sesión real de auditor ni una prueba del nuevo flujo manual de Equipo.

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
| Interfaz | `app/dashboard/crm/`: page, loading, workspace, team-panel, crm-ui, image-viewer, composer-tools, template-composer, quick-replies y módulos CSS |
| Navegación | `app/dashboard/page.tsx`, `_components/operations-dashboard.tsx`, `_components/sales-role-dashboard.tsx` |
| Avisos públicos | `app/privacidad/page.tsx`, `app/eliminacion-de-datos/page.tsx`, `app/_components/crm-public-policy.*`, `lib/crm-privacy-content.ts`, guards globales y excepción exacta en `lib/bodega-route-access.ts` |
| Pruebas/QA | `tests/crm-*.test.mjs`, `crm-test-helpers.mjs`, `tests/helpers/crm-ui-harness.mjs`, `crm-composer-harness.mjs`, `scripts/render-crm-ui-qa.mjs`; regresiones de sesión, bodega y navegación |
| Operación | `package.json`, `package-lock.json`, `DEPLOYMENT-RAILWAY.md`, este informe y revisión técnica |

Inventario exacto: [CRM_ARCHIVOS.txt](CRM_ARCHIVOS.txt), con 84 archivos y el nuevo `team-panel.tsx`. El código operativo anterior está en `bafa6bd94d293935d668550dd6e83743885ef0f4`; `c58e00466ea7e72fc884c56833b84b29352864a1` modifica sólo informes. La actualización manual/equipo incorpora cambios de código pendientes de publicación, sin cambios de esquema. También se adaptó `tests/proveedores-recibo-build.cjs` para verificar el generador PDF compilado tanto con Turbopack como con Webpack, conservando las mismas comprobaciones de recursos, fuentes y ausencia de acceso a la base. La regresión ampliada detectó que el harness de `tests/sales-dashboard-contract.test.mjs` no inyectaba el import real de `access-control` introducido previamente por CIERRE; se corrigió sólo el harness y se comprobó la exclusión de CIERRE para vendedor/supervisor. No se modificaron la página ni las reglas financieras.

La modificación previa en `tests/payjoy-dapta-ui.test.mjs` y los archivos preexistentes sin seguimiento no pertenecen a este trabajo.

## Validación automatizada y de producción

Las suites de las versiones publicadas anteriores están aprobadas y se verificó el intercambio real de texto descrito arriba. La nueva actualización de asignación manual/equipo está en validación global; su ejecución focal de interfaz ya está aprobada. Los contadores de las siguientes filas se solapan y no deben sumarse como un total de pruebas únicas. La evidencia histórica no se presenta como aprobación de la nueva actualización ni acredita adjuntos, plantillas o gestión manual del equipo en producción.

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
| UI de asignación manual/equipo y recuperación de mensajes | 29/29 pruebas aprobadas, 0 fallos: incorporación de candidato seleccionado, confirmación/cancelación/rechazo de retiro, auditor sin gestión de equipo, asignación offline, histórico retirado de consulta y carrera de presencia; incluye regresiones de firma y recuperación |
| ESLint de UI, harness y script QA actuales | Aprobado sin errores ni advertencias |
| Suite global de la actualización manual `npm run test:crm` | 141/141 aprobadas, 0 fallos y 0 omitidas |
| Regresión ampliada de la actualización manual | 163/163 aprobadas, 0 fallos y 0 omitidas |
| TypeScript independiente y ESLint de la actualización manual | Aprobados; ESLint sin errores ni advertencias |
| Build local de la actualización manual | Webpack completo aprobado: compilación, TypeScript, 155 páginas, rutas y trazas; PDF de proveedores compilado aprobado |
| Publicación de la actualización manual | Commit `1175b0e4eb9faab2b9267e1d342b5eb477497f5c`; deployment `58b5a9af-9136-4b32-bc3c-c412af70d811` SUCCESS; Linux Turbopack, TypeScript, PDF y predeploy aprobados |
| QA visual de Equipo y modal de retiro | Pendiente de revisión CUA; artefactos HTML SSR disponibles. No se declara verificación visual del flujo nuevo |
| Publicación inicial en Railway | Build Turbopack/TypeScript y prueba PDF aprobados; deployment `f400b3b9-2c64-4973-8b6b-3e04cedac415` SUCCESS |
| Instalador y verificador SQL | Aplicación repetida y estructura verificadas en pruebas; migración inicial y verificador completados también en producción |
| Despliegue operativo de configuración | `55e0df63-a1fb-47cd-8e35-8f21d04b9644` SUCCESS, commit `c58e00466ea7e72fc884c56833b84b29352864a1` |
| QA en navegador de producción | Avisos públicos comprobados en escritorio/móvil sin desbordamiento; sesión real de asesor deshabilitada con bandeja propia vacía y sin acceso a pendientes ajenos; configuración autenticada habilitada. No se completó QA administrativa global ni sesión real de auditor |
| Mensajería real autorizada | Entrada persistida y respuesta firmada enviada por el usuario desde otra sesión administrativa; outbox y mensaje saliente con autor Administrador, aceptación y lectura confirmadas |

Última ejecución focal de la actualización manual y generación de vistas QA:

```sh
node --test tests/crm-ui.test.mjs tests/crm-composer-recovery-ui.test.mjs
node scripts/render-crm-ui-qa.mjs
```

Las pruebas SQL usan PostgreSQL embebido PGlite aislado. Las pruebas de proveedor controlan el transporte sin enviar mensajes. El harness HTML señala expresamente que contiene fixtures de QA. Genera, entre otras vistas, `output/crm-qa/equipo-asignacion-manual.html`, `equipo-auditor.html` y `equipo-confirmar-retiro.html`. Ese material está separado del intercambio real autorizado y no se presentó como evidencia de producción. La aplicación sin configuración muestra el estado pendiente y no fabrica conversaciones ni resultados.

## Pendientes y límites

1. Incorporar los asesores elegidos y completar la comprobación operativa con administrador/auditor de asignación/reasignación manual, retorno de clientes y retiro con chats abiertos pendientes e historial cerrado conservado. La actualización está validada y desplegada; sus acciones de personal se comprobaron con pruebas aisladas, sin cambiar integrantes reales para presentar esa cobertura como una prueba de producción. WhatsApp y la conservación del intercambio de texto real quedaron comprobados tras el despliegue. No queda una migración adicional pendiente.
2. Probar adjuntos, audio/sticker con encabezado durable, recuperación y plantillas en el canal real; la prueba real completada fue de texto. Instalar FFmpeg sólo si se necesita grabación desde navegador. Adjuntar audio compatible no necesita conversor y `canAudio=false` refleja la grabación/conversión deshabilitada.
3. Crear/aprobar plantillas propias con la variable de identificación del asesor y probarlas en producción. `canTemplates=true` indica capacidad habilitada, no acredita un catálogo propio aprobado y compatible. Autenticación, parámetros nombrados y cabeceras multimedia siguen fuera del catálogo compatible de este alcance.
4. Funciones auxiliares de la fuente aún no portadas: reenvío entre chats, biblioteca/favoritos de stickers, marcas de no leído/lectura compartida, tablero con secciones, cierre masivo y Push. Envío/recepción de WEBP, citas y etapas sí están implementados. Son límites funcionales; no quedan credenciales del canal pendientes.
5. Medios entrantes conservan referencia/hash del proveedor y dependen de su retención; no hay archivo perpetuo de sus binarios. Los adjuntos salientes sí tienen bytes durables locales.
6. Falta prueba de carga con múltiples procesos sobre PostgreSQL del entorno final. PGlite valida SQL y comportamiento, pero no sustituye esa prueba de operación.
7. El detalle muestra los últimos 200 mensajes y hasta 100 notas/tareas, con aviso de truncamiento. El historial completo permanece persistido; todavía no hay navegación de páginas anteriores en la interfaz.
