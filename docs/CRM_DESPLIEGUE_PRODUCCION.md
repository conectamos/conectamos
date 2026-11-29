# Despliegue del CRM — CONECTAMOS

Actualizado el 28 de noviembre de 2026, hora de Colombia.

## Estado operativo

El CRM de CONECTAMOS está publicado en producción y el canal propio de WhatsApp está **configurado y habilitado**. Se verificó un intercambio real autorizado: mensaje entrante persistido, respuesta firmada enviada por el usuario desde una sesión administrativa y confirmación de lectura. No quedan credenciales de Meta pendientes.

La ampliación de gestión de Equipo para auditoría, ayuda de presencia, Tablero comercial, eliminación definitiva del contenido activo y retirada del aviso de canal sano está publicada y desplegada SUCCESS. Pruebas, builds local/Linux, migración y QA real del tablero de asesor están comprobados. La revisión global de administrador/auditor y el diálogo de eliminación real permanecen fuera de la cobertura visual realizada.

| Publicación | Evidencia |
| --- | --- |
| Repositorio | `conectamos/conectamos`, cuenta propietaria `conectamos` |
| Base funcional de Tablero y borrado | [`4883bbbfe0f1288c6a877576e4b0945035930d14`](https://github.com/conectamos/conectamos/commit/4883bbbfe0f1288c6a877576e4b0945035930d14): 31 archivos modificados o añadidos |
| Despliegue comprobado de esa base | `7a82ec4b-56ac-4938-b5ce-0f2e8204cfb0` — **SUCCESS**, commit `4883bbbfe0f1288c6a877576e4b0945035930d14` |
| Asignación manual y Equipo seleccionado | [`1175b0e4eb9faab2b9267e1d342b5eb477497f5c`](https://github.com/conectamos/conectamos/commit/1175b0e4eb9faab2b9267e1d342b5eb477497f5c): 22 archivos modificados o añadidos |
| Despliegue de la actualización manual | `58b5a9af-9136-4b32-bc3c-c412af70d811` — **SUCCESS**, commit `1175b0e4eb9faab2b9267e1d342b5eb477497f5c` |
| Informe posterior de la versión manual | [`c53c6bf4a244a720d7b74d8170a942bde1be7413`](https://github.com/conectamos/conectamos/commit/c53c6bf4a244a720d7b74d8170a942bde1be7413): registro documental, sobre el código manual anterior |
| Despliegue posterior de informes | `3196bcc7-4b7c-4dc5-b5a2-3f4c82bbd126` — **SUCCESS**, commit `c53c6bf4a244a720d7b74d8170a942bde1be7413`; mismo código funcional manual de `1175b0e4eb9faab2b9267e1d342b5eb477497f5c` |
| Actualización de código | [`bafa6bd94d293935d668550dd6e83743885ef0f4`](https://github.com/conectamos/conectamos/commit/bafa6bd94d293935d668550dd6e83743885ef0f4): 45 archivos modificados o añadidos |
| Actualización posterior de informes | [`c58e00466ea7e72fc884c56833b84b29352864a1`](https://github.com/conectamos/conectamos/commit/c58e00466ea7e72fc884c56833b84b29352864a1): sólo los dos informes de implementación y despliegue, sobre el código anterior |
| Activación de WhatsApp comprobada anteriormente | `55e0df63-a1fb-47cd-8e35-8f21d04b9644` — **SUCCESS**, commit `c58e00466ea7e72fc884c56833b84b29352864a1` |
| Entorno | Railway, proyecto `talented-harmony`, servicio `conectamos`, `production`, dominio `conectamos.app` |
| Publicación inicial y migración | Commit `8157080dbbdec6f6cfe9bd99a2430415fada9ac3`; despliegue `f400b3b9-2c64-4973-8b6b-3e04cedac415` — **SUCCESS** |

La base `1916d8eb9372d5bf030dc688fbe2af908f8c9717` y sus restricciones de CIERRE para vendedores y supervisores se conservaron. Se excluyeron el cambio previo de `tests/payjoy-dapta-ui.test.mjs` y los artefactos locales `output/` y `tmp/`. No se modificaron FINSERPAY ni el servicio de la tienda.

En el despliegue actual, Linux completó compilación en 8,3 segundos, TypeScript en 22,6 segundos, generación 155/155, PDF compilado y arranque. El PDF tuvo 271607 bytes, dos lecturas de fuentes, cero accesos AFM y `databaseAccess=false`. El predeploy confirmó `CRM CONECTAMOS: 13 tablas y 3 triggers verificados`.

## Etiquetas del catálogo de financieras

La ampliación de etiquetas sustituye la escritura libre por el selector **Financiera**, alimentado por `CatalogoPersonalVenta` con `tipo='FINANCIERA'`. La API del CRM entrega únicamente `tagOptions` con identificador/nombre y `tagOptionsError`; no expone tasas ni los grupos de personal del catálogo. El backend revalida nuevas etiquetas y conserva las históricas aunque su financiera haya sido retirada. Un savepoint permite seguir consultando conversaciones si el catálogo falla. No requiere migración ni modifica los módulos financieros.

Pasaron **217 pruebas CRM**, ESLint de los archivos modificados, build Webpack/TypeScript, 155 páginas y PDF compilado de proveedores. Las nueve pruebas SQL del catálogo y treinta de interfaz están incluidas en ese total. Esta ampliación modifica o añade estos **18 archivos**:

```text
app/dashboard/crm/crm.module.css
app/dashboard/crm/financial-tags.tsx
app/dashboard/crm/workspace.tsx
docs/CRM_ARCHIVOS.txt
docs/CRM_DESPLIEGUE_PRODUCCION.md
docs/CRM_IMPLEMENTACION.md
docs/CRM_REVISION_TECNICA.md
lib/crm-core.ts
lib/crm-storage.ts
lib/crm-types.ts
tests/crm-board.test.mjs
tests/crm-core.test.mjs
tests/crm-deletion.test.mjs
tests/crm-financial-tags.test.mjs
tests/crm-storage.test.mjs
tests/crm-ui.test.mjs
tests/helpers/crm-composer-harness.mjs
tests/helpers/crm-ui-harness.mjs
```

## Ampliación de arrastre y nombres

Código [`9b16aedf6999af958a7571f91c83d51b7640c2aa`](https://github.com/conectamos/conectamos/commit/9b16aedf6999af958a7571f91c83d51b7640c2aa); deployment `5bc2a6ff-6ca3-445f-8b6f-f450b6b84464` terminó en **SUCCESS**. Linux compiló en 8,4 segundos, verificó TypeScript en 24,4 segundos, generó 155/155 páginas y aprobó el PDF compilado. El predeploy volvió a verificar trece tablas y tres triggers con `customName` incluido en el verificador estricto.

CUA comprobó la interfaz desplegada y la configuración autenticada completa: envío habilitado, `schemaReady=true`, `missing=[]`. PRUEBAS está activo y conectado, pero al terminar esta entrega tiene cero chats asignados. Por ello no se ejecutaron arrastres o renombrados reales en producción ni se alteraron otros clientes para presentar esa prueba como completada. La cobertura de esos gestos y del guardado corresponde a las pruebas automatizadas; la revisión de la tarjeta real en la base anterior sigue siendo evidencia histórica diferenciada.

El arrastre de tarjetas guarda la etapa mediante el PATCH existente; renombrar usa la acción `rename` con versión e identificador de intento. Ambos conservan los permisos del chat y requieren confirmación positiva del servidor. Se conservan el selector de etapa y la opción de recuperar el nombre de WhatsApp.

Validación de esta ampliación: **205/205 pruebas CRM**, ESLint sin avisos, Prisma válido y cliente regenerado, build Webpack con TypeScript y 155/155 páginas, y PDF compilado correctos. El inventario acumulado comprende 96 archivos; esta entrega modifica o añade estos **22**:

```text
app/dashboard/crm/client-name-editor.tsx
app/dashboard/crm/commercial-board.tsx
app/dashboard/crm/crm.module.css
app/dashboard/crm/workspace.tsx
docs/CRM_ARCHIVOS.txt
docs/CRM_DESPLIEGUE_PRODUCCION.md
docs/CRM_IMPLEMENTACION.md
docs/CRM_REVISION_TECNICA.md
lib/crm-core.ts
lib/crm-storage.ts
lib/crm-types.ts
prisma/schema.prisma
scripts/apply-crm-schema.sql
scripts/verify-crm-schema.mjs
tests/crm-board-ui.test.mjs
tests/crm-core.test.mjs
tests/crm-rename.test.mjs
tests/crm-routes.test.mjs
tests/crm-storage.test.mjs
tests/crm-ui.test.mjs
tests/helpers/crm-composer-harness.mjs
tests/helpers/crm-ui-harness.mjs
```

## Archivos de la base de Tablero y borrado

El [commit funcional actual](https://github.com/conectamos/conectamos/commit/4883bbbfe0f1288c6a877576e4b0945035930d14) modifica o añade estos **31 archivos**, obtenidos con `git show --format= --name-only 4883bbbfe0f1288c6a877576e4b0945035930d14`. [CRM_ARCHIVOS.txt](CRM_ARCHIVOS.txt) contiene **96 archivos**: es el inventario completo acumulado del CRM, no la cantidad de archivos de este commit. Se excluyen el cambio previo de PayJoy y los artefactos QA/temporales.

```text
app/api/crm/[id]/route.ts
app/api/crm/advisors/route.ts
app/api/crm/board/route.ts
app/dashboard/crm/commercial-board.tsx
app/dashboard/crm/crm.module.css
app/dashboard/crm/delete-conversation.tsx
app/dashboard/crm/team-panel.tsx
app/dashboard/crm/workspace.tsx
docs/CRM_ARCHIVOS.txt
docs/CRM_DESPLIEGUE_PRODUCCION.md
docs/CRM_IMPLEMENTACION.md
docs/CRM_REVISION_TECNICA.md
lib/crm-core.ts
lib/crm-storage.ts
lib/crm-types.ts
prisma/schema.prisma
scripts/apply-crm-schema.sql
scripts/render-crm-ui-qa.mjs
scripts/verify-crm-schema.mjs
tests/crm-assignment-policy.test.mjs
tests/crm-board-ui.test.mjs
tests/crm-board.test.mjs
tests/crm-core.test.mjs
tests/crm-delete-ui.test.mjs
tests/crm-deletion.test.mjs
tests/crm-presence.test.mjs
tests/crm-routes.test.mjs
tests/crm-storage.test.mjs
tests/crm-ui.test.mjs
tests/helpers/crm-composer-harness.mjs
tests/helpers/crm-ui-harness.mjs
```

## Base de datos

La ampliación posterior de arrastre y edición de nombres reutiliza los endpoints y permisos del CRM. El arrastre no requiere DDL; la edición persistente añade únicamente `CrmConversation.customName` nullable mediante el instalador aditivo `db:apply-crm`. No cambia credenciales ni requiere otra integración de WhatsApp. Se conserva el nombre original recibido de WhatsApp y la opción de restaurarlo.

La migración inicial aditiva y transaccional del CRM ya se ejecutó en producción. El log confirmó `Script executed successfully` y `CRM CONECTAMOS: 12 tablas y 3 triggers verificados`. El verificador comprobó restricciones, relaciones, índices, auditoría inmutable y cursor de asignación.

El predeploy conserva los instaladores existentes:

```sh
npm run db:apply-cierre && npm run db:apply-payjoy-extensiones && npm run db:apply-crm
```

La versión manual anterior reutilizó el esquema de doce tablas sin nueva migración. El predeploy actual ya añadió y verificó **`CrmDeletedEvent` y `CrmConversation.deletedAt`**, con trece tablas en total. No queda esa migración pendiente. Equipo sigue usando `CrmAdvisor.enabled`; no se ejecuta DDL desde peticiones ni se cambian tablas financieras.

## Meta y coexistencia

| Activo | Identificador o estado confirmado |
| --- | --- |
| Portfolio propio | Conectamos — `1855457242128989` |
| Aplicación propia | CONECTAMOS CRM — `1691348399315839` |
| Publicación de la aplicación | **Publicada**; Meta mostró «Tu aplicación se ha publicado correctamente» y la insignia Publicada |
| Cuenta WhatsApp / Messaging account | `1449984563730130` |
| Phone Number ID | `1419340044599740` |
| Número empresarial exclusivo | `+573142641769` |
| Nombre mostrado en Meta | Conectamos Sd8 |
| Estado de la línea | Conectado; aprobada |
| Versión Graph | `v27.0` |
| Callback verificado y guardado | `https://conectamos.app/api/integraciones/crm/whatsapp` |
| Campos suscritos | `messages` y `smb_message_echoes` |

Con el token de la aplicación propia, Graph API Explorer verificó el recurso de la línea y `/{WABA_ID}/phone_numbers`. Las respuestas confirmaron el ID, número y pertenencia reales. La consulta `/{WABA_ID}/subscribed_apps` posterior al POST de alta mostró tanto CONECTAMOS CRM (`1691348399315839`) como Kapso (`1087358919742996`). La aplicación propia se añadió sin reemplazar ni eliminar Kapso.

La coexistencia con WhatsApp Business App se preparó mediante el onboarding de Dapta/Kapso. El CRM usa directamente la aplicación y las credenciales Graph propias de CONECTAMOS; no se creó un adaptador de transporte Dapta ni se exportaron sus credenciales.

El workspace Dapta **CONECTAMOS**, ID `29274026-f4a5-4396-bac7-0a5319db4266`, sigue dentro de la misma cuenta y facturación que el espacio existente de FINSERPAY. Su listado de canales se mostró vacío; la verificación directa de Meta y la prueba real del CRM acreditan el canal propio. La consulta de agentes de texto de ese workspace devolvió **cero agentes**. El usuario confirmó expresamente que no hay bot y autorizó el control humano.

No se consultaron conversaciones ni se modificaron datos, agentes, líneas o configuraciones de FINSERPAY durante esta preparación. No se importó historial al CRM. El registro operativo de la coexistencia no constituye una validación completa de todas las funciones de Dapta.

## Credenciales y habilitación

El token propio se emitió para el usuario del sistema **Employee**, ID `61596877177741`, sin caducidad declarada y sólo con `whatsapp_business_messaging` y `whatsapp_business_management`. Sus permisos de activos son Developer exclusivamente sobre CONECTAMOS CRM y Todo exclusivamente sobre la cuenta real `1449984563730130`, según el alcance aprobado.

Después de que el usuario autenticara su cuenta en Meta, se obtuvo el App Secret legítimo de la aplicación propia y se guardó directamente en Railway, servicio CONECTAMOS de producción. El valor se manejó en memoria de la sesión de automatización; no se escribió en el repositorio, en archivos ni en el chat.

La revisión automática rechazó inicialmente habilitar los dos indicadores operativos. El usuario autorizó después de forma expresa los valores exactos `CRM_WHATSAPP_SEND_ENABLED=true` y `CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED=true`, confirmó que no había bot y ambos se aplicaron en Railway.

| Variable | Estado comprobado |
| --- | --- |
| `CRM_WHATSAPP_ACCESS_TOKEN` | Token propio guardado en Railway |
| `CRM_WHATSAPP_APP_SECRET` | App Secret propio guardado en Railway |
| `CRM_WHATSAPP_VERIFY_TOKEN` | Guardado y utilizado para verificar el callback |
| `CRM_WHATSAPP_BUSINESS_ACCOUNT_ID` | `1449984563730130` |
| `CRM_WHATSAPP_PHONE_NUMBER_ID` | `1419340044599740` |
| `CRM_WHATSAPP_DISPLAY_PHONE` | `+573142641769` |
| `CRM_WHATSAPP_GRAPH_API_VERSION` | `v27.0` |
| `CRM_WHATSAPP_SEND_ENABLED` | `true` |
| `CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED` | `true` |
| Audio grabado / conversión FFmpeg | Deshabilitado; función opcional |

No se incluyen aquí valores secretos, códigos, contenido de QR ni direcciones de sesión. No se modificaron `DATABASE_URL`, `SESSION_SECRET` ni las credenciales de otras integraciones.

## Verificación real de producción

La consulta autenticada `GET /api/crm` devolvió:

```json
{
  "configured": true,
  "canSend": true,
  "canTemplates": true,
  "canAudio": false,
  "missing": [],
  "status": "configured"
}
```

Esos campos corresponden a `integration`. Además de esa comprobación de configuración, se observaron POST auténticos de Meta al callback con HTTP 200 a las **22:57:03 y 22:58:19 UTC** del 28 de noviembre.

Con autorización del usuario se comprobó el siguiente intercambio con un contacto personal autorizado. Se omiten su número, nombre y todos los identificadores de cliente, mensaje y conversación:

| Paso | Evidencia, hora de Bogotá |
| --- | --- |
| Entrada real | «Prueba de integración CONECTAMOS», fecha del mensaje 17:58:18; recepción a las 17:58:19; persistido en `CrmMessage` |
| Asignación inicial | Conversación en pendientes, sin asesor asignado |
| Respuesta real del CRM | Dos líneas: `Administrador:` y `PRUEBA`; autor persistido Administrador |
| Outbox | `CrmReply` creado 17:58:45, inicio de envío 17:58:46 y aceptación 17:58:47 |
| Entrega | Estado `read` a las 17:59:07; el `CrmMessage` saliente conserva el mismo autor y estado |

**La respuesta la envió el usuario desde otra sesión administrativa.** La sesión de revisión sólo comprobó la interfaz y la persistencia; no ejecutó ese envío. Se comprobaron los dos mensajes propios de este intercambio real, sin utilizar fixtures en el producto. Otros registros del canal no forman parte de esta validación ni se detallan aquí.

En la revisión anterior, el asesor estaba deshabilitado, sin conversaciones propias ni acceso al chat pendiente ajeno. La revisión posterior al despliegue actual utilizó el mismo perfil PRUEBAS ya incorporado y activo: el usuario le había asignado el chat de prueba preexistente. Ese estado actual y su cobertura se detallan más abajo.

## Asignación manual y equipo seleccionado

La asignación manual, gestión de Equipo por auditoría, tablero y eliminación están desplegados. La política conserva la mensajería y las firmas que ya funcionan:

- Los chats nuevos quedan pendientes hasta que administrador central o auditor los asigna. Recibir mensajes, conectarse, cambiar disponibilidad o incorporar integrantes no asigna conversaciones automáticamente.
- Equipo muestra sólo integrantes incorporados al CRM. Administrador central y auditor pueden consultar candidatos reales elegibles, agregar/retirar integrantes y asignar/reasignar conversaciones, con revalidación del rol. Las respuestas rápidas continúan administradas sólo por el administrador central.
- Al retirar un integrante se desasignan sus chats abiertos en una transacción y quedan pendientes. Se cancelan únicamente los envíos que no iniciaron el POST; los iniciados o inciertos se conservan para conciliación. No se eliminan usuarios, perfiles, mensajes ni historial comercial.
- El asesor retirado conserva consulta de su historial cerrado, sin edición ni reapertura. Si vuelve a entrar un mensaje para un responsable retirado o inválido, la conversación queda pendiente; un responsable vigente se conserva.
- La asignación manual admite integrantes activos con sede vigente aunque estén desconectados. Conexión y disponibilidad se muestran como información; no activan reparto. Las métricas de conversión de 30 días se mantienen para supervisión, sin ponderar asignaciones.
- Firma del actor autenticado persistida en texto y captions. Audio y sticker dependen de un encabezado durable previo, excluido de las métricas de atención y espera.
- Recuperación y continuación de intentos persistidos, cancelación atómica antes de iniciar el POST y conservación de resultados inciertos para conciliación.
- Interfaz de auditor, métricas de conversión y autor histórico; avisos públicos aprobados. La tabla heredada `CrmRoundRobin` se conserva sin escrituras del flujo de asignación actual.

**Cómo interpretar presencia:** abrir el CRM propio del asesor permite emitir su pulso cada 25 segundos; Conectado requiere un pulso de menos de 90 segundos y una sesión vigente. La actividad en otras pantallas de CONECTAMOS, agregar integrantes o listar Equipo desde una cuenta gestora no inicia la sesión de esos asesores ni anuncia presencia por ellos. Puede mostrarse Conectado junto con No disponible: el asesor activa su disponibilidad por separado desde el CRM. Una preferencia guardada no acredita por sí sola una conexión vigente. Estos estados son informativos y la asignación manual admite integrantes activos desconectados o no disponibles. Esta explicación no atribuye a una causa concreta los estados observados en una captura sin comprobar sus sesiones.

## Tablero y eliminación publicados

El Tablero comercial agrupa clientes por las siete etapas comerciales. Usa totales reales y páginas independientes de 20 por columna, conservadas durante el refresco; no convierte los primeros 40 chats de la bandeja en el total del negocio. La tarjeta abre la conversación y su selector accesible cambia la etapa mediante PATCH versionado y requestId estable. Asesor consulta su alcance propio; administrador y auditor, el global. El historial cerrado del retirado conserva controles de sólo lectura.

Administrador y auditor pueden solicitar la eliminación definitiva desde un chat autorizado. Se exige escribir `ELIMINAR` y enviar versión/requestId/confirmación al DELETE. La operación borra físicamente contenido y adjuntos de la base activa; conserva una constancia sin contenido visible, auditoría inmutable y digests SHA-256 en `CrmDeletedEvent` que bloquean reintentos de eventos ya eliminados. No se promete bloqueo universal de callbacks antiguos nunca recibidos. Un ingreso nuevo del mismo contacto crea otro historial. Envíos `sending` o `uncertain` bloquean el borrado hasta conciliación. Ante ACK perdido, GET404 no equivale a éxito: se consulta y se repite el mismo DELETE/UUID hasta confirmar el resultado. No existe archivo/restauración.

La acción no purga las copias de WhatsApp, dispositivos, servicios externos ni respaldos. No se han borrado conversaciones reales para comprobar esta función durante QA. El aviso de éxito del canal sano queda oculto; los errores y avisos de configuración pendiente permanecen.

## Validación

| Validación | Resultado |
| --- | --- |
| Suite consolidada `npm run test:crm`, versión manual publicada | **141/141 aprobadas**, cero fallos y omitidas |
| Regresiones de la versión manual publicada: sesión, login, ventas, operaciones y BODEGA | **163/163 aprobadas**, cero fallos y omitidas |
| TypeScript de la versión manual publicada | Aprobado |
| ESLint del manifiesto de la versión manual publicada | Aprobado, sin errores ni advertencias |
| Build local de la actualización manual | Webpack completo aprobado: compilación, TypeScript, 155 páginas, rutas y trazas; PDF compilado de proveedores aprobado |
| Build Railway del código publicado | Linux Turbopack, TypeScript, páginas, PDF de proveedores, predeploy y arranque aprobados |
| SQL de las publicaciones anteriores | Pruebas aisladas PGlite y verificador de producción de doce tablas aprobados; la ampliación actual a trece está registrada por separado |
| Avisos públicos | `/privacidad` y `/eliminacion-de-datos` públicos, HTTP 200, contacto aprobado; revisión de escritorio/móvil sin desbordamiento |
| Canal real | Entrada y respuesta firmada persistidas, aceptación y lectura verificadas |
| UI/recuperación de la ampliación de auditoría | **31/31 aprobadas**; anteriormente eran 29 en la versión manual base. Incluye candidatos y Agregar/Retirar de auditoría, confirmación y respuestas rápidas restringidas al administrador |
| UI actual consolidada: auditoría, tablero, borrado y recuperación | **48/48 aprobadas**: 31 anteriores, nueve de tablero y ocho de borrado; incluye páginas/totales, versión, respuestas fuera de orden, ACK perdido y limpieza local tras confirmación. Sin borrados reales |
| Backend focal de la ampliación | **27 pruebas aprobadas**, con revalidación de gestores del equipo |
| SQL de presencia `tests/crm-presence.test.mjs` | **2 pruebas aprobadas**: incorporar no crea conexión; pulso reciente puede estar no disponible; vence en 90 segundos y no sustituye la vigencia de sesión |
| Ejecución global final actual `npm run test:crm` | **182/182 aprobadas**, exit 0; incluye el contrato de orden de bloqueo SQL de borrado |
| Regresión actual seleccionada: login, sesión, operaciones y ventas | **58/58 aprobadas**, exit 0; selección distinta de la regresión histórica de 163 |
| TypeScript independiente actual | Aprobado, exit 0 |
| ESLint actual: manifiesto y archivos nuevos | Aprobado, exit 0, sin errores ni advertencias |
| Build Webpack actual | Aprobado, exit 0: compilación 43 segundos, TypeScript interno 2,5 minutos, generación estática 155/155 y trazas completas |
| PDF compilado de proveedores actual | Aprobado, exit 0: 271607 bytes, dos lecturas de fuentes, cero accesos AFM y `databaseAccess=false` |
| Build Linux actual | Compilación 8,3 segundos, TypeScript 22,6 segundos, generación 155/155, PDF de 271607 bytes/dos fuentes/cero AFM/sin base y arranque aprobados |
| Migración y publicación actuales | `7a82ec4b-56ac-4938-b5ce-0f2e8204cfb0` SUCCESS, commit `4883bbbfe0f1288c6a877576e4b0945035930d14`; 13 tablas y 3 triggers verificados |
| QA CUA real de asesor actual | Perfil PRUEBAS integrante activo/online, un chat propio asignado por el usuario; siete columnas, tarjeta y selector visibles, abrir tarjeta al chat, escritorio y móvil de 390 px sin overflow de página |
| Exclusiones de la QA visual actual | No se movieron etapas ni se alteró personal, enviaron mensajes o borraron chats; no se revisaron alcance global de administrador/auditor ni su modal de eliminación. Asesor con cero botones Eliminar |
| HTTP sin cookie actual | `/api/crm`, `/api/crm/board`, `/api/crm/events`: 401; `/privacidad` y `/eliminacion-de-datos`: 200. Sólo se registran estados HTTP |

Las suites automatizadas usan fixtures y PGlite aislado; sus resultados no se presentan como una prueba real de reparto, adjuntos o plantillas. Los contadores de otras ejecuciones focales se solapan con las suites y no deben sumarse.

Los avisos de privacidad y eliminación están publicados y registrados en Meta con el contacto aprobado `andres03bk@gmail.com`. La última comprobación sin cookie confirmó los estados HTTP indicados en la tabla; no inspeccionó cabeceras de las respuestas de error.

Después del despliegue manual se abrió de nuevo el CRM con la sesión real de asesor y se comprobó la conexión de actualización en vivo. `GET /api/crm` confirmó la configuración completa y el envío habilitado; la respuesta incluyó el catálogo de candidatos vacío para el asesor, sin exponer la selección de personal reservada a los perfiles gestores. La entrada original de prueba y su respuesta firmada con estado `read` se volvieron a comprobar en la base después del despliegue: autor y datos permanecieron conservados. No se alteraron integrantes reales para simular una prueba de alta o retiro. Esas comprobaciones anteriores no acreditan todavía la nueva ampliación para auditoría ni QA visual de sus controles.

Después del despliegue actual, CUA comprobó con la sesión real de asesor PRUEBAS su condición de integrante activo, presencia online y una conversación propia en atención que el usuario había asignado previamente. El Tablero mostró las siete columnas, la tarjeta de ese cliente y el selector de etapa. Abrir la tarjeta llevó a su chat. Escritorio y viewport móvil de 390 px no tuvieron desbordamiento horizontal de página: las columnas de 280 px usaron desplazamiento interno. Se verificaron cero botones Eliminar para ese asesor y ausencia del aviso de canal sano. El viewport se restableció y la actividad CUA finalizó.

La consulta autenticada `GET /api/crm` confirmó `schemaReady=true`, `configured=true`, `canSend=true`, `canTemplates=true`, `canAudio=false`, `missing=[]` y `advisorCandidates=[]`, con alcance propio. La revisión no ejecutó movimientos de etapa, cambios de personal, borrados ni envíos reales. No se presenta como prueba global de administrador/auditor ni como validación visual de su diálogo de eliminación.

## Operación y comprobaciones pendientes

1. Completar la revisión real del alcance global de administrador/auditor, gestión de Equipo y movimientos de etapa. Publicación y migración están aplicadas; la QA del tablero del asesor ya está completada en escritorio y móvil.
2. En **CRM → Equipo**, administrador central o auditor incorpora únicamente los asesores elegidos para atender el canal y asigna manualmente cada conversación pendiente a un integrante activo. Ambos gestionan el retiro; respuestas rápidas sigue reservado al administrador. La disponibilidad se muestra como información.
3. Completar una revisión real de administrador y auditor de todas las bandejas, asignación/reasignación y métricas. La respuesta administrativa real ya está acreditada; no sustituye esa revisión completa.
4. Mantener diferenciada la cobertura: tablero del asesor comprobado visualmente; paginación/movimiento, permisos de gestores y borrado cubiertos por pruebas aisladas. El modal de eliminación de administrador/auditor no se revisó en producción y no se borran chats reales para simular QA.
5. Probar adjuntos, audio/sticker con encabezado, recuperación de envíos y plantillas en el canal real. La prueba real completada fue de texto.
6. Crear o aprobar plantillas propias compatibles que incluyan la variable de identificación del asesor. `canTemplates=true` habilita la capacidad del canal; no demuestra la existencia de plantillas propias aprobadas y compatibles.
7. Instalar y habilitar FFmpeg sólo si se necesita grabación desde el navegador. Adjuntar audio ya compatible no requiere ese conversor.
8. Mantener los límites funcionales y operativos detallados en [CRM_IMPLEMENTACION.md](CRM_IMPLEMENTACION.md), incluidos retención de medios entrantes, paginación histórica y prueba de carga multiproceso.

No quedan secretos de Meta por configurar. Estas tareas pendientes corresponden a operación, cobertura de prueba real y funciones opcionales.
