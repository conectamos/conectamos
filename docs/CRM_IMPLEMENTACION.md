# CRM de CONECTAMOS

28 de noviembre de 2026. El CRM y su actualización de permisos de auditores, reparto ponderado, identificación de mensajes y avisos públicos están publicados en el commit `bafa6bd94d293935d668550dd6e83743885ef0f4` y desplegados con éxito en Railway (`d43bf7f7-b9be-41c7-88f1-4123bed5e1d1`). La migración inicial ya se ejecutó en producción; esta actualización no requiere cambios de esquema. La activación real de WhatsApp permanece pendiente del App Secret propio, publicación de la app y prueba de mensajes.

## Revisión y reutilización

Ver [CRM_REVISION_TECNICA.md](CRM_REVISION_TECNICA.md). Se revisaron ambos proyectos antes de modificar la aplicación. La fuente principal fue el CRM avanzado de FINSERPAY en `.worktrees/recaudo-por-corte-20261014`, HEAD revisado `80923658`; la raíz contiene una versión anterior. FINSERPAY se mantuvo en lectura.

Se adaptaron transporte Meta, validación de identidad/archivos, plantillas, outbox con leases, protección HTTP, conversión de audio, broker LISTEN/NOTIFY y componentes de interfaz. Persistencia y permisos se ajustaron a los perfiles y sedes reales de CONECTAMOS. El reparto automático, presencia y etapas comerciales son ampliaciones necesarias que no existían en la fuente.

## Funciones

| Área | Resultado |
| --- | --- |
| Asesor | CRM en perfil VENDEDOR; bandeja y archivos exclusivamente de sus clientes asignados |
| Administración y auditoría | Administrador central y auditor acceden a todas las conversaciones, bandejas por asesor y asignación/reasignación; sólo el administrador central configura receptores y respuestas rápidas |
| Reparto | Round Robin ponderado, persistente y transaccional, con peso de 1 a 5 según conversión; conserva responsable del contacto recurrente; pendientes sin candidatos; deduplicación |
| Presencia | Sesión real, usuario/perfil/sede vigentes, habilitación y disponibilidad; presencia vence en 90 segundos |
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

Los resultados por asesor utilizan una ventana de 30 días. **Atendidos** cuenta clientes únicos con una respuesta sustantiva confirmada del asesor; el mensaje auxiliar que identifica un audio o sticker no acredita atención por sí solo. **Ventas** cuenta clientes de ese grupo cuya venta fue atribuida al asesor responsable al registrar el cambio a Venta realizada y que continúan en esa etapa. No se inventan fechas o responsables históricos: sólo se usan los registros disponibles desde la activación de este seguimiento. **Conversión = ventas / atendidos**. El indicador puede mostrarse con muestras pequeñas, pero la bonificación del reparto exige al menos cinco atendidos.

Con cinco o más atendidos, el peso es `1 + floor(4 × ventas / atendidos)`, limitado a 5; sin muestra suficiente es 1. Cada asesor elegible recibe hasta su peso de conversaciones seguidas antes de avanzar al siguiente turno. El peso mínimo conserva participación en la rotación. **Asignados** sigue mostrando la cartera actual; no es el denominador de conversión. La media de respuesta usa muestras reales persistidas; sin muestras aparece “Sin datos”. Estos indicadores no calculan comisiones.

La tarjeta general “Conversión comercial” del CRM conserva un resumen distinto: conversaciones actualmente en Venta realizada / total de clientes de la cobertura consultada. No es la fórmula de reparto; la cohorte de 30 días y el peso pertenecen a los resultados por asesor del panel Equipo.

El autor del mensaje es el usuario autenticado que lo envió, conservado en el historial; no se sustituye por el asesor al que se reasigne después la conversación. Si un mensaje histórico carece de autor, la interfaz indica “Autor no disponible”. El texto y las captions compatibles incluyen el nombre normalizado por el servidor. Audio y sticker utilizan dos mensajes: primero la identificación y después el archivo, que espera la aceptación de esa identificación. Un intento incierto conserva el borrador bloqueado; GET sólo consulta y “Continuar envío” utiliza el mismo intento y los bytes persistidos mediante POST explícito, sin volver a cargar el archivo. La cancelación depende de las capacidades comprobadas por el servidor.

Las plantillas sólo se habilitan si contienen una variable aprobada inequívoca en una línea `Asesor: {{n}}` o `Asesora: {{n}}`. El catálogo muestra ese valor de sólo lectura, la vista previa conserva las demás variables y el servidor vuelve a completar la firma con la identidad autenticada al enviar. No se modifica el texto fijo aprobado por Meta para añadir una firma arbitraria.

## Permisos e independencia

El asesor se identifica por `PerfilVendedor.id`, no por el login base de sede. El alcance global se concede al administrador central y al auditor con perfil efectivo AUDITOR o sesión de auditor sin perfil seleccionado, sujetos a los controles de vigencia existentes. Ambos pueden asignar y reasignar; habilitar/deshabilitar receptores y administrar respuestas rápidas exige administrador central, también dentro de la transacción. Un perfil VENDEDOR seleccionado conserva su bandeja propia aunque el login base sea ADMIN o AUDITOR; otros perfiles no heredan alcance global. Bodega, facturador, apoyo y supervisor no reciben acceso por esa condición.

Página y backend validan acceso. Las transacciones vuelven a comprobar usuario, perfil, sede y sesión. Reasignar retira acceso a mensajes y medios del anterior asesor. La disponibilidad queda ligada a sesión/presencia frescas; se descartan sesiones reemplazadas, vencidas o revocadas. Un contacto recurrente conserva su asesor aunque esté temporalmente desconectado; administración puede reasignarlo.

El webhook verifica HMAC sobre bytes originales, WABA, línea, identidad y formato. Los medios verifican MIME, firma binaria, tamaño e integridad. Las respuestas no exponen tokens, leases, bytes internos ni errores SQL.

Las tablas y conexión son propias de CONECTAMOS. No se copiaron conversaciones, clientes, números, credenciales o configuraciones FINSERPAY. No hay fallback a secretos OTP, Dapta o PayJoy ni consultas a la base de FINSERPAY. No hay datos de demostración en el producto; fixtures y HTML sintéticos están limitados a QA.

## Migración ya ejecutada y actualización

La publicación inicial corresponde al commit `8157080dbbdec6f6cfe9bd99a2430415fada9ac3` y deployment Railway `f400b3b9-2c64-4973-8b6b-3e04cedac415`, confirmado SUCCESS. En ese predeploy se ejecutó la migración aditiva: el log confirmó doce tablas y tres triggers verificados. Consultar [CRM_DESPLIEGUE_PRODUCCION.md](CRM_DESPLIEGUE_PRODUCCION.md). Esa evidencia corresponde a la versión inicial; no acredita que la actualización local ni el canal WhatsApp ya estén activos.

Para una instalación nueva o la verificación repetible del esquema, con la `DATABASE_URL` propia de CONECTAMOS:

```sh
npm ci
npm run db:apply-crm
npm run build
```

`db:apply-crm` ejecuta SQL aditivo y repetible en una transacción, con bloqueo de instalación y verificación posterior de tipos, columnas, índices, restricciones, relaciones y triggers. Crea doce tablas: `CrmAdvisor`, `CrmRoundRobin`, `CrmConversation`, `CrmContactAlias`, `CrmMessage`, `CrmNote`, `CrmTask`, `CrmQuickReply`, `CrmAudit`, `CrmRequest`, `CrmReply` y `CrmResponseSample`. No cambia tablas financieras ni ejecuta DDL en peticiones.

El predeploy de producción ya conserva los pasos de CIERRE y PayJoy y añade `db:apply-crm`. `db push` no sustituye el SQL porque no instala funciones/triggers. Los modelos Prisma reflejan las relaciones para evitar eliminarlas en cambios posteriores. Los cambios actuales de reparto, permisos, firmas y cancelación reutilizan estas tablas, auditoría y metadatos; no requieren una migración adicional de columnas según el esquema actual.

Los asesores empiezan deshabilitados para recibir chats. Administración los habilita en CRM → Equipo; cada asesor activa su disponibilidad.

## Configuración del canal y activación en curso

La configuración usa exclusivamente activos de CONECTAMOS y secretos introducidos en el servidor, nunca en el repositorio. La preparación de la aplicación Meta propia, el onboarding de coexistencia y la activación del canal se están realizando; su estado operativo y comprobaciones se registran en [CRM_DESPLIEGUE_PRODUCCION.md](CRM_DESPLIEGUE_PRODUCCION.md). Preparar un workspace, aprobar políticas o completar variables no acredita por sí solo recepción, envío ni entrega desde este CRM. La prueba completa con WhatsApp real sigue pendiente de confirmación.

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
| `CRM_WHATSAPP_SEND_ENABLED` | `true` para habilitar envíos |
| `CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED` | `true` tras configurar control humano; coordinar un eventual bot con su proveedor |
| `CRM_AUDIO_ENABLED` | Opcional: `true` después de instalar FFmpeg con libopus |

Antes de enviar se verifica por Graph que el número y Phone Number ID pertenezcan a la WABA configurada. Completar variables no prueba la conexión. El indicador de control humano no realiza una transferencia automática en Dapta.

Callback a registrar en la aplicación Meta de CONECTAMOS: `https://conectamos.app/api/integraciones/crm/whatsapp`, eventos `messages`; `smb_message_echoes` es opcional para coexistencia. SSE requiere PostgreSQL con soporte LISTEN; no un pool limitado a transacciones.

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
| Interfaz | `app/dashboard/crm/`: page, loading, workspace, crm-ui, image-viewer, composer-tools, template-composer, quick-replies y módulos CSS |
| Navegación | `app/dashboard/page.tsx`, `_components/operations-dashboard.tsx`, `_components/sales-role-dashboard.tsx` |
| Avisos públicos | `app/privacidad/page.tsx`, `app/eliminacion-de-datos/page.tsx`, `app/_components/crm-public-policy.*`, `lib/crm-privacy-content.ts`, guards globales y excepción exacta en `lib/bodega-route-access.ts` |
| Pruebas/QA | `tests/crm-*.test.mjs`, `crm-test-helpers.mjs`, `tests/helpers/crm-ui-harness.mjs`, `crm-composer-harness.mjs`, `scripts/render-crm-ui-qa.mjs`; regresiones de sesión, bodega y navegación |
| Operación | `package.json`, `package-lock.json`, `DEPLOYMENT-RAILWAY.md`, este informe y revisión técnica |

Inventario exacto: [CRM_ARCHIVOS.txt](CRM_ARCHIVOS.txt). También se adaptó `tests/proveedores-recibo-build.cjs` para verificar el generador PDF compilado tanto con Turbopack como con Webpack, conservando las mismas comprobaciones de recursos, fuentes y ausencia de acceso a la base. La regresión ampliada detectó que el harness de `tests/sales-dashboard-contract.test.mjs` no inyectaba el import real de `access-control` introducido previamente por CIERRE; se corrigió sólo el harness y se comprobó la exclusión de CIERRE para vendedor/supervisor. No se modificaron la página ni las reglas financieras.

La modificación previa en `tests/payjoy-dapta-ui.test.mjs` y los archivos preexistentes sin seguimiento no pertenecen a este trabajo.

## Validación verificada y actualización en curso

Los resultados históricos corresponden a la publicación inicial. La actualización actual añade permisos de auditor, reparto ponderado, firmas, recuperación y políticas. Su validación global y despliegue ya pasaron. Los contadores de las siguientes filas se solapan y no deben sumarse como un total de pruebas únicas.

| Comprobación | Resultado |
| --- | --- |
| Suite `test:crm`, versión inicial | 85 pruebas aprobadas: 83 en ejecución consolidada y dos adicionales de integración completa; 0 fallos y 0 omitidas |
| Integración completa inicial | HMAC/parser y adaptador reales + mensajería + SQL/PGlite: reparto, texto, PDF, entrega, reasignación y recuperación; únicamente HTTP del proveedor se reemplaza por fixtures |
| Regresiones iniciales de login, sesión, navegación y bodega | 52 pruebas aprobadas |
| Actualización UI, recuperación/firma, políticas, sesión/cookie financiera, bodega y navegación | 66 pruebas aprobadas en una ejecución consolidada, 0 fallos; incluyen POST resume JSON sin reupload, consulta sin envío, cancelación según flags y firma de plantilla de sólo lectura |
| Contrato ampliado de ventas | 16 pruebas aprobadas después de actualizar el harness a su dependencia real; antes, con página y prueba idénticas a HEAD, fallaban siete por import no inyectado. Incluye una comprobación adicional de los permisos de CIERRE |
| ESLint de los archivos actuales de interfaz, firmas de plantilla, fuente de políticas, scripts y nuevas pruebas UI | Aprobado sin errores ni advertencias |
| Suite global actual `npm run test:crm` | 125/125 aprobadas, 0 fallos y 0 omitidas |
| Regresión ampliada de login, sesión, ventas, operaciones y BODEGA | 163/163 aprobadas, 0 fallos y 0 omitidas |
| TypeScript y ESLint del manifiesto CRM | Aprobados sin errores; ESLint sin advertencias |
| Build de producción de la actualización | `next build --webpack` completo: compilación, TypeScript, 155 páginas, rutas y trazas aprobados |
| PDF compilado de proveedores | Aprobado: PDF válido, dos lecturas de fuentes incluidas, cero intentos AFM y cero accesos a base; modelos Prisma sin cambios respecto de la migración ya publicada |
| Publicación inicial en Railway | Build Turbopack/TypeScript y prueba PDF aprobados; deployment `f400b3b9-2c64-4973-8b6b-3e04cedac415` SUCCESS |
| Instalador y verificador SQL | Aplicación repetida y estructura verificadas en pruebas; migración inicial y verificador completados también en producción |
| QA en navegador de producción | Avisos públicos comprobados, política revisada visualmente en escritorio/móvil y ambas páginas móviles sin desbordamiento; CRM abierto con sesión real de asesor y bandeja vacía. No se verificaron visualmente mensajes, firmas o formularios con clientes reales ni la sesión administrativa |

Última ejecución consolidada de interfaz y fronteras de acceso:

```sh
node --test tests/crm-composer-recovery-ui.test.mjs tests/crm-ui.test.mjs tests/session-activity-guard.test.mjs tests/crm-public-session-boundary.test.mjs tests/bodega-boundary.test.mjs tests/operations-dashboard-contract.test.mjs
node scripts/render-crm-ui-qa.mjs
node scripts/render-crm-privacy-draft.mjs
```

Las pruebas SQL usan PostgreSQL embebido PGlite aislado. Las pruebas de proveedor controlan el transporte sin enviar mensajes. El harness HTML señala expresamente que contiene fixtures de QA. No se presentó ese material como una integración operativa. La aplicación sin configuración muestra el estado pendiente y no fabrica conversaciones ni resultados.

## Pendientes y límites

1. Terminar la verificación global y publicar la actualización local; completar la activación del canal propio, suscripción de webhook y prueba real de recepción, reparto, firma de texto/medios, envío, entrega y recuperación con un contacto autorizado. La migración inicial ya fue aplicada en producción.
2. Instalar FFmpeg para grabar desde navegador. Adjuntar audio compatible no necesita conversor.
3. Crear/aprobar plantillas propias con la variable de identificación del asesor. Autenticación, parámetros nombrados y cabeceras multimedia siguen fuera del catálogo compatible de este alcance.
4. Funciones auxiliares de la fuente aún no portadas: reenvío entre chats, biblioteca/favoritos de stickers, marcas de no leído/lectura compartida, tablero con secciones, cierre masivo y Push. Envío/recepción de WEBP, citas y etapas sí están implementados. Son límites funcionales, separados de las credenciales pendientes.
5. Medios entrantes conservan referencia/hash del proveedor y dependen de su retención; no hay archivo perpetuo de sus binarios. Los adjuntos salientes sí tienen bytes durables locales.
6. Falta prueba de carga con múltiples procesos sobre PostgreSQL del entorno final. PGlite valida SQL y comportamiento, pero no sustituye esa prueba de operación.
7. El detalle muestra los últimos 200 mensajes y hasta 100 notas/tareas, con aviso de truncamiento. El historial completo permanece persistido; todavía no hay navegación de páginas anteriores en la interfaz.
