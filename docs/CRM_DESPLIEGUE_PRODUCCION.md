# Despliegue del CRM — CONECTAMOS

Actualizado el 28 de noviembre de 2026, hora de Colombia.

## Estado de producción

- Repositorio: `conectamos/conectamos`, cuenta propietaria `conectamos`.
- Commit del CRM publicado: [`8157080dbbdec6f6cfe9bd99a2430415fada9ac3`](https://github.com/conectamos/conectamos/commit/8157080dbbdec6f6cfe9bd99a2430415fada9ac3).
- La base `1916d8eb9372d5bf030dc688fbe2af908f8c9717` y sus restricciones de CIERRE para vendedores y supervisores se conservaron.
- Railway: proyecto `talented-harmony`, servicio `conectamos`, entorno `production`, dominio `conectamos.app`.
- Despliegue inicial `f400b3b9-2c64-4973-8b6b-3e04cedac415`: **SUCCESS**. Compilación, predeploy e inicio de la aplicación completados.
- El despliegue `c1ac2680-2dbd-483e-9014-23fe93a11268`, iniciado automáticamente al guardar el token propio de WhatsApp, terminó en **SUCCESS**. Utiliza el mismo commit `8157080dbbdec6f6cfe9bd99a2430415fada9ac3`; todavía no incorpora los cambios locales posteriores descritos abajo. El predeploy volvió a verificar las doce tablas y tres triggers y la aplicación inició correctamente.
- No se modificaron el proyecto FINSERPAY ni el servicio de la tienda.

El predeploy conserva los instaladores existentes e incluye el CRM:

```sh
npm run db:apply-cierre && npm run db:apply-payjoy-extensiones && npm run db:apply-crm
```

La migración inicial aditiva y transaccional del CRM ya se ejecutó en producción. El log confirmó `Script executed successfully` y `CRM CONECTAMOS: 12 tablas y 3 triggers verificados`. El verificador comprobó restricciones, relaciones, índices, auditoría inmutable y cursor de asignación. **Los cambios locales posteriores no requieren una nueva migración.**

Las comprobaciones posteriores al despliegue inicial verificaron HTTP 200 en la página principal y HTTP 401 sin sesión en `/api/crm` y `/api/crm/events`, con caché privada deshabilitada. Una sesión real de asesor abrió su bandeja propia vacía y mostró la interfaz de actualización en vivo. Esto no acredita todavía recepción de eventos ni entrega de mensajes reales. La revisión administrativa autenticada sigue pendiente.

## Identidad de Meta y línea verificadas

| Activo | Identificador o estado confirmado |
| --- | --- |
| Portfolio propio | Conectamos — `1855457242128989` |
| Aplicación propia | CONECTAMOS CRM — `1691348399315839` |
| Publicación de la aplicación | Sin publicar |
| Cuenta WhatsApp / Messaging account | `1449984563730130` |
| Phone Number ID | `1419340044599740` |
| Número exclusivo de CONECTAMOS | `+573142641769` |
| Nombre mostrado en Meta | Conectamos Sd8 |
| Estado de la línea en Meta | Conectado; aprobada |

Con el token de la aplicación propia, Graph API Explorer verificó el recurso de la línea y el listado `/{WABA_ID}/phone_numbers`. Ambas respuestas confirmaron la identidad y pertenencia reales de la cuenta y el número indicados. El identificador del portfolio no se utiliza como WABA ID.

La suscripción `/{WABA_ID}/subscribed_apps` se comprobó antes y después del alta de la aplicación propia. Inicialmente figuraba Kapso (`1087358919742996`). El POST de suscripción de CONECTAMOS CRM respondió `success: true`; la consulta posterior mostró **ambas aplicaciones**, CONECTAMOS CRM y Kapso. Se añadió la aplicación propia sin reemplazar ni eliminar la suscripción de Kapso.

La suscripción de la aplicación a la cuenta no sustituye la configuración y validación de su callback. El webhook propio todavía no está configurado y la aplicación continúa sin publicar.

## Credenciales y controles operativos

Se emitió un token de usuario del sistema **Employee**, ID `61596877177741`, para la aplicación propia `1691348399315839`, sin caducidad declarada y únicamente con los permisos:

- `whatsapp_business_messaging`.
- `whatsapp_business_management`.

El usuario del sistema tiene acceso Developer solamente a la aplicación propia y acceso Todo solamente a la cuenta real WhatsApp/Messaging account `1449984563730130`, conforme al alcance autorizado por el usuario. El token se guardó en Railway y se confirmó el nombre de la variable; su valor no se conserva en este informe ni en el repositorio.

| Variable de Railway | Estado |
| --- | --- |
| `CRM_WHATSAPP_ACCESS_TOKEN` | Token propio guardado e incorporado al despliegue `c1ac2680` |
| `CRM_WHATSAPP_APP_SECRET` | **Única credencial pendiente**: App Secret de CONECTAMOS CRM |
| `CRM_WHATSAPP_BUSINESS_ACCOUNT_ID` | Configurada con `1449984563730130`; identidad verificada por Graph |
| `CRM_WHATSAPP_PHONE_NUMBER_ID` | Configurada con `1419340044599740`; identidad verificada por Graph |
| `CRM_WHATSAPP_DISPLAY_PHONE` | `+573142641769`; coincide con la línea verificada |
| `CRM_WHATSAPP_VERIFY_TOKEN` | Generado y guardado; disponible para la validación final del callback |
| `CRM_WHATSAPP_GRAPH_API_VERSION` | `v27.0` |
| `CRM_WHATSAPP_SEND_ENABLED` | `false` |
| `CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED` | `false` |

El valor del Verify Token se recuperó únicamente para completar el callback y no se imprime aquí. Tampoco se incluyen tokens de acceso, App Secret, códigos, contenido de QR ni direcciones de sesión.

No se modificaron `DATABASE_URL`, `SESSION_SECRET` ni las credenciales de otras integraciones. Los controles de envío y de confirmación de control humano permanecen deshabilitados; no equivalen a credenciales ni sustituyen las verificaciones pendientes.

## Coexistencia y Dapta

La línea conserva su conexión con WhatsApp Business App mediante el onboarding de coexistencia abierto por Dapta a través de Kapso. La identidad de la cuenta y la línea está acreditada por Meta y Graph. La conexión del CRM propio se prepara con la aplicación y credenciales Graph de CONECTAMOS; no depende de exportar credenciales de Dapta ni requiere un adaptador nuevo de proveedor en el código actual.

El workspace de Dapta **CONECTAMOS**, ID `29274026-f4a5-4396-bac7-0a5319db4266`, está dentro de la misma cuenta y facturación de Dapta que el espacio existente de FINSERPAY. No constituye una cuenta contratante ni una factura independiente. Su listado de canales continúa vacío; ese listado no invalida la verificación directa de los activos realizada en Meta. No se ha acreditado un puente de mensajes desde Dapta hacia este CRM.

No se consultaron conversaciones ni se modificaron datos, agentes, líneas o configuraciones de FINSERPAY durante esta preparación. No se importó historial de conversaciones al CRM de CONECTAMOS.

## Cambios locales en validación

Los siguientes cambios adicionales están implementados localmente y cuentan con pruebas focales aprobadas. Todavía no se han publicado en un nuevo commit ni forman parte del despliegue basado en `8157080dbbdec6f6cfe9bd99a2430415fada9ac3`:

- Acceso global al CRM para administradores centrales y auditores, incluida la asignación y reasignación de conversaciones. Los asesores conservan acceso únicamente a sus clientes. La habilitación de asesores y la gestión de respuestas rápidas permanecen restringidas al administrador.
- Distribución automática ponderada por conversión de los últimos 30 días. Se cuentan clientes únicos atendidos con evidencia de envío satisfactorio y ventas atribuidas al asesor responsable al registrar el cambio comercial. Desde cinco clientes atendidos, el peso es `1 + floor(4 × conversión)`, limitado a cinco; sin muestra suficiente el peso es uno. Se conservan la disponibilidad, la asignación previa del cliente, los bloqueos contra duplicados y turnos acotados para evitar exclusión de asesores.
- Firma del asesor autenticado en el texto o pie de los mensajes enviados. Audio y sticker usan un encabezado durable asociado al contenido. Los encabezados auxiliares no cuentan como atención, venta ni respuesta para las métricas y no eliminan la espera del cliente antes de enviar el contenido real.
- Reanudación de intentos persistidos y cancelación atómica de envíos pendientes que todavía no iniciaron el POST al proveedor. Las reasignaciones cancelan esos intentos pendientes; los envíos ya iniciados o de resultado incierto se conservan para conciliación.
- Interfaz adaptada para los permisos de auditor, el reparto por conversión y la identificación histórica del autor de cada mensaje saliente.

La suite global consolidada, las regresiones, TypeScript, ESLint y el build de producción Webpack ya pasaron. La publicación de esta revisión está **en curso**:

| Comprobación o publicación | Estado actual |
| --- | --- |
| Pruebas focales de los cambios locales | Aprobadas |
| Suite CRM consolidada | 125/125 aprobadas, cero omitidas |
| Regresiones de sesión, login, ventas, operaciones y BODEGA | 163/163 aprobadas, cero omitidas |
| TypeScript independiente | Aprobado: `node node_modules/typescript/bin/tsc --noEmit --incremental false` |
| ESLint del manifiesto CRM | Aprobado sin errores ni advertencias |
| Compilación de la revisión | Build completo Webpack aprobado: 155 páginas, rutas y trazas generadas |
| Nuevo commit con los cambios locales | Pendiente de registrar |
| Despliegue del nuevo commit | Pendiente de registrar |
| Redespliegue del token, prefijo `c1ac2680` | SUCCESS; mismo commit publicado inicialmente |

## Activación pendiente

1. Obtener el **App Secret de CONECTAMOS CRM** y guardarlo en `CRM_WHATSAPP_APP_SECRET` de Railway sin escribirlo en archivos ni registros.
2. Completar y comprobar el redespliegue de la configuración. Registrar el estado final del despliegue `c1ac2680` y del despliegue posterior que publique los cambios locales.
3. Publicar las páginas de privacidad y eliminación de datos y configurar sus direcciones en Meta. El usuario autorizó los textos con el contacto `andres03bk@gmail.com`, su publicación y la activación de la aplicación una vez configurada. Estas páginas todavía no están desplegadas.
4. Configurar el callback `https://conectamos.app/api/integraciones/crm/whatsapp` con el Verify Token guardado, completar el reto de verificación y suscribir `messages`. Revisar también `smb_message_echoes` para la coexistencia, si está disponible en la configuración de la cuenta.
5. Publicar CONECTAMOS CRM en Meta. La aplicación sigue sin publicar y no se considera operativa para la recepción de webhooks de producción.
6. Confirmar el control humano del canal y la coordinación con cualquier automatización existente antes de habilitar `CRM_WHATSAPP_HUMAN_CONTROL_CONFIRMED` y `CRM_WHATSAPP_SEND_ENABLED`.
7. Realizar la revisión autenticada de administrador y auditor: bandejas globales, permisos, habilitación de asesores, disponibilidad, asignación y reasignación.
8. Ejecutar una prueba real autorizada de entrada, persistencia, actualización en vivo, reparto, respuesta firmada, adjunto y estados de entrega. Verificar también la conservación de la asignación cuando el cliente vuelve a escribir.

**No se han enviado mensajes reales ni completado una prueba integral de mensajería en producción.** El canal y las funciones locales pendientes de publicación no se presentan como activados. El detalle de la implementación base y sus verificaciones se conserva en [CRM_IMPLEMENTACION.md](CRM_IMPLEMENTACION.md).
