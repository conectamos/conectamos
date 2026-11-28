# CRM de CONECTAMOS

28 de noviembre de 2026. Implementación local; activación y migración de producción pendientes.

## Revisión y reutilización

Ver [CRM_REVISION_TECNICA.md](CRM_REVISION_TECNICA.md). Se revisaron ambos proyectos antes de modificar la aplicación. La fuente principal fue el CRM avanzado de FINSERPAY en `.worktrees/recaudo-por-corte-20261014`, HEAD revisado `80923658`; la raíz contiene una versión anterior. FINSERPAY se mantuvo en lectura.

Se adaptaron transporte Meta, validación de identidad/archivos, plantillas, outbox con leases, protección HTTP, conversión de audio, broker LISTEN/NOTIFY y componentes de interfaz. Persistencia y permisos se ajustaron a los perfiles y sedes reales de CONECTAMOS. El reparto automático, presencia y etapas comerciales son ampliaciones necesarias que no existían en la fuente.

## Funciones

| Área | Resultado |
| --- | --- |
| Asesor | CRM en perfil VENDEDOR; bandeja y archivos exclusivamente de sus clientes asignados |
| Administración | Todas las conversaciones, bandejas por asesor, asignación/reasignación, habilitación de receptores y supervisión |
| Reparto | Round Robin persistente y transaccional; conserva responsable del contacto recurrente; pendientes sin candidatos; deduplicación |
| Presencia | Sesión real, usuario/perfil/sede vigentes, habilitación y disponibilidad; presencia vence en 90 segundos |
| Mensajes | Texto, citas, JPEG/PNG, PDF, audio, video, stickers WEBP, visor y medios privados |
| Gestión | Cierre/reapertura, notas, tareas, etiquetas y respuestas rápidas administradas |
| Comercial | Las siete etapas solicitadas, filtros, clientes atendidos, ventas y conversión por asesor |
| Plantillas | Catálogo real, variables, vista previa y confirmación; revisión del catálogo antes de enviar; contacto fuera de ventana de texto |
| Audio grabado | Conversor OGG/Opus; necesita FFmpeg y habilitación del servidor |
| Tiempo real | PostgreSQL LISTEN/NOTIFY → SSE, revalidación, reconexión y consulta periódica de respaldo |
| Entrega | Outbox durable y estados reales; un POST ambiguo queda pendiente y no se repite automáticamente |

Etapas: Nuevo cliente, En atención, En estudio de crédito, Crédito aprobado, Venta realizada, Seguimiento pendiente y Venta no concretada. Son clasificaciones comerciales; no crean ni aprueban créditos financieros.

Conversión significa conversaciones actualmente en Venta realizada / clientes actualmente asignados. Una reasignación mueve estos conteos. Atendidos identifica clientes con una respuesta confirmada del asesor. La media de respuesta usa muestras reales persistidas; sin muestras aparece “Sin datos”. No son comisiones ni atribución histórica inmutable.

## Permisos e independencia

El asesor se identifica por `PerfilVendedor.id`, no por el login base de sede. Administración usa `esAdministradorCentral`; un vendedor no hereda privilegios ADMIN del login base. Auditor, bodega, facturador, apoyo y supervisor no reciben acceso por esa condición.

Página y backend validan acceso. Las transacciones vuelven a comprobar usuario, perfil, sede y sesión. Reasignar retira acceso a mensajes y medios del anterior asesor. La disponibilidad queda ligada a sesión/presencia frescas; se descartan sesiones reemplazadas, vencidas o revocadas. Un contacto recurrente conserva su asesor aunque esté temporalmente desconectado; administración puede reasignarlo.

El webhook verifica HMAC sobre bytes originales, WABA, línea, identidad y formato. Los medios verifican MIME, firma binaria, tamaño e integridad. Las respuestas no exponen tokens, leases, bytes internos ni errores SQL.

Las tablas y conexión son propias de CONECTAMOS. No se copiaron conversaciones, clientes, números, credenciales o configuraciones FINSERPAY. No hay fallback a secretos OTP, Dapta o PayJoy ni consultas a la base de FINSERPAY. No hay datos de demostración en el producto; fixtures y HTML sintéticos están limitados a QA.

## Migración y activación

En el servidor de CONECTAMOS, con su `DATABASE_URL` real:

```sh
npm ci
npm run db:apply-crm
npm run build
```

`db:apply-crm` ejecuta SQL aditivo y repetible en una transacción, con bloqueo de instalación y verificación posterior de tipos, columnas, índices, restricciones, relaciones y triggers. Crea doce tablas: `CrmAdvisor`, `CrmRoundRobin`, `CrmConversation`, `CrmContactAlias`, `CrmMessage`, `CrmNote`, `CrmTask`, `CrmQuickReply`, `CrmAudit`, `CrmRequest`, `CrmReply` y `CrmResponseSample`. No cambia tablas financieras ni ejecuta DDL en peticiones.

Aplicar antes de habilitar al equipo. Puede añadirse el comando al predeploy existente conservando los demás pasos. `db push` no sustituye el SQL porque no instala funciones/triggers. Los modelos Prisma reflejan las relaciones para evitar eliminarlas en cambios posteriores.

Los asesores empiezan deshabilitados para recibir chats. Administración los habilita en CRM → Equipo; cada asesor activa su disponibilidad.

No se ejecutó la migración sobre bases externas durante el desarrollo.

## Configuración independiente pendiente

El entorno local no contiene variables `CRM_*` ni conexión de producción. No se verificó una línea real de CONECTAMOS ni se enviaron mensajes reales.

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

Contratos: [colección oficial WhatsApp de Meta](https://www.postman.com/meta/whatsapp-business-platform), [verificación oficial de webhooks](https://whatsapp.github.io/WhatsApp-Nodejs-SDK/api-reference/webhooks/start/).

## Archivos

| Grupo | Archivos |
| --- | --- |
| Contratos/permisos | `lib/crm-core.ts`, `crm-types.ts`, `crm-template-types.ts` |
| Persistencia | `lib/crm-storage.ts`, `prisma/schema.prisma`, `scripts/apply-crm-schema.sql`, `verify-crm-schema.mjs` |
| Integración | `lib/crm-meta.ts`, `crm-meta-identity.ts`, `crm-meta-sticker.ts`, `crm-meta-verification-cache.ts`, `crm-meta-templates.ts`, `crm-messaging.ts` |
| HTTP/SSE/audio | `lib/crm-http.ts`, `crm-realtime.ts`, `crm-audio.ts` |
| APIs | `app/api/crm/**/route.ts`; webhook `app/api/integraciones/crm/whatsapp/route.ts` |
| Interfaz | `app/dashboard/crm/`: page, loading, workspace, crm-ui, image-viewer, composer-tools, template-composer, quick-replies y módulos CSS |
| Navegación | `app/dashboard/page.tsx`, `_components/operations-dashboard.tsx`, `_components/sales-role-dashboard.tsx` |
| Pruebas/QA | `tests/crm-*.test.mjs`, `crm-test-helpers.mjs`, `tests/helpers/crm-ui-harness.mjs`, `scripts/render-crm-ui-qa.mjs` |
| Operación | `package.json`, `package-lock.json`, `DEPLOYMENT-RAILWAY.md`, este informe y revisión técnica |

Inventario exacto: [CRM_ARCHIVOS.txt](CRM_ARCHIVOS.txt). También se adaptó `tests/proveedores-recibo-build.cjs` para verificar el generador PDF compilado tanto con Turbopack como con Webpack, conservando las mismas comprobaciones de recursos, fuentes y ausencia de acceso a la base.

La modificación previa en `tests/payjoy-dapta-ui.test.mjs` y los archivos preexistentes sin seguimiento no pertenecen a este trabajo.

## Validación

| Comprobación | Resultado |
| --- | --- |
| Suite `test:crm` | 85 pruebas aprobadas: 83 en ejecución consolidada y dos pruebas adicionales de integración completa; 0 fallos y 0 omitidas |
| Integración completa | HMAC/parser y adaptador reales + mensajería real + SQL/PGlite: reparto, texto, PDF, entrega, reasignación y recuperación tras pérdida de confirmación; únicamente HTTP del proveedor se reemplaza por fixtures |
| Regresiones de login, sesión, navegación comercial/operativa y acceso de bodega | 52 pruebas aprobadas |
| ESLint de todos los archivos CRM, navegación modificada, pruebas y scripts | Aprobado sin errores ni advertencias |
| Prisma generate | Aprobado con los modelos y relaciones nuevos; sin conexión a base externa |
| TypeScript independiente y chequeo dentro del build | Aprobados |
| `npx next build --webpack` | Compilación de producción completa aprobada, incluidas páginas, rutas y trazas |
| `npm run test:proveedores:build` | Aprobado sobre el bundle de producción Webpack: PDF válido, dos fuentes TTF incluidas, cero accesos AFM y cero accesos a base |
| `npm run build` con Turbopack | No completó: fallo del entorno Windows al crear junctions de dependencias, incluso con caché limpia; no se cambió el compilador por defecto del proyecto |
| Instalador y verificador SQL | Migración aplicada dos veces y estructura verificada: doce tablas, tres triggers de notificación y protección inmutable de auditoría |
| QA visual | Ocho pruebas SSR/contratos; no se obtuvo captura de navegador porque el Chrome controlado no accedió al servidor local |

Comandos de regresión ejecutados:

```sh
node --test tests/login-resilience-contract.test.mjs tests/session-activity-guard.test.mjs tests/sales-dashboard-contract.test.mjs tests/operations-dashboard-contract.test.mjs tests/bodega-route-access.test.mjs
npx tsc --noEmit --incremental false
node scripts/render-crm-ui-qa.mjs
```

Las pruebas SQL usan PostgreSQL embebido PGlite aislado. Las pruebas de proveedor controlan el transporte sin enviar mensajes. El harness HTML señala expresamente que contiene fixtures de QA. No se presentó ese material como una integración operativa. La aplicación sin configuración muestra el estado pendiente y no fabrica conversaciones ni resultados.

## Pendientes y límites

1. Aplicar migración/despliegue, configurar secretos y número propios, suscribir webhook y comprobar recepción, reparto, envío y entrega reales con un contacto autorizado.
2. Instalar FFmpeg para grabar desde navegador. Adjuntar audio compatible no necesita conversor.
3. Crear/aprobar plantillas propias. Autenticación, parámetros nombrados y cabeceras multimedia se muestran como no compatibles en este alcance.
4. Funciones auxiliares de la fuente aún no portadas: reenvío entre chats, biblioteca/favoritos de stickers, marcas de no leído/lectura compartida, tablero con secciones, cierre masivo y Push. Envío/recepción de WEBP, citas y etapas sí están implementados. Son límites funcionales, separados de las credenciales pendientes.
5. Medios entrantes conservan referencia/hash del proveedor y dependen de su retención; no hay archivo perpetuo de sus binarios. Los adjuntos salientes sí tienen bytes durables locales.
6. Falta prueba de carga con múltiples procesos sobre PostgreSQL del entorno final. PGlite valida SQL y comportamiento, pero no sustituye esa prueba de operación.
7. El detalle muestra los últimos 200 mensajes y hasta 100 notas/tareas, con aviso de truncamiento. El historial completo permanece persistido; todavía no hay navegación de páginas anteriores en la interfaz.
