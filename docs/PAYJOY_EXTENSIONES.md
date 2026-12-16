# Extensiones PayJoy

Implementación revisada el 15 de diciembre de 2026. La pantalla `/vendedor/payjoy/extensiones` usa la API interna `/api/payjoy/extensiones`.

## Integración existente y búsqueda de dispositivos

`lib/payjoy-retail.ts` ya usa la Retail Partner API, con clave exclusivamente en servidor (`PAYJOY_RETAIL_API_KEY`, con los alias existentes `PAYJOY_PARTNER_API_KEY` / `PAYJOY_API_KEY`). `lookup-customer.php` acepta `customerLocator`: teléfono, device tag, IMEI de 15/16 dígitos o ID interno PayJoy. Su contrato público no incluye cédula ni devuelve una colección de dispositivos. `customer.id` no equivale a la cédula. Fuente: [Lookup Customer](https://www.payjoy.com/apidocs/endpoints.html#lookup-customer).

La cédula se busca en `RegistroVendedorVenta` de CONECTAMOS, con el ámbito del perfil y sede, registros activos y financiación PayJoy. Se deduplican IMEI y se informa cuando se alcanza el límite local de 100 registros. El resultado no certifica todos los equipos del cliente en PayJoy. Los cortes de cartera nunca amplían esa búsqueda ni los permisos del perfil.

Al seleccionar un equipo se reutiliza el cliente Retail para resolver su IMEI a `deviceTag`, sin la restricción de crédito creado hoy/ayer del registro de ventas. En la validación operativa se observó HTTP 200 con únicamente `{"valid":true}`, tanto por IMEI como por tag. Esa respuesta no verifica la identidad del equipo y se distingue como `DEVICE_UNRESOLVED`.

Si Retail entrega esa respuesta vacía, o verifica el IMEI pero omite el tag, se consulta como respaldo la asociación importada en `payjoy_cortes_guardados`: pareja exacta IMEI/documento del registro comercial ya autorizado, dentro de los últimos 120 cortes. Debe existir un único tag y la comprobación inversa del tag debe devolver únicamente la misma pareja. No se elige entre asociaciones contradictorias, no se crean tablas durante esta lectura y no se envía la cédula a PayJoy. Las opciones siempre se consultan en vivo al servicio de extensiones, nunca se toman del reporte importado.

Si no existe asociación o Retail rechaza la consulta por IMEI, se ofrece la entrada manual. Todos los perfiles habilitados pueden gestionar por código equipos de cualquier asesor o sede, incluso sin venta local. El asesor puede pegar el código o el enlace oficial `https://pay.payjoy.com/extensions/device/{deviceTag}`. El navegador extrae únicamente el código y el servidor vuelve a validar su formato.

Con el código ya identificado, el único servicio externo que se consulta es Extensiones. Los cortes locales permiten verificar un IMEI asociado al código y detectar conflictos. Una asociación ambigua sigue bloqueada. Si no hay coincidencia, se usa el código sin atribuirle un cliente ni un IMEI. La disponibilidad siempre la decide PayJoy. Un fallo de autorización de Retail (`RETAIL_AUTH`) al buscar por IMEI se distingue de una denegación de Extensiones al consultar (`AUTH`) o seleccionar (`SELECT_AUTH`). El registro técnico de autorización indica solo la etapa.

`lib/payjoy.ts` consulta saldo y vencimiento por tag; sus importes de cuotas y `paymentOptions` no se usan como opciones de extensión.

## Servicio de extensiones verificado

La ruta de [PayJoy Pay](https://pay.payjoy.com/extensions/device/) carga una aplicación web. El valor que sigue a `device/` corresponde a `deviceTag`. Se revisaron [config.js](https://pay.payjoy.com/config.js) y [main.d83ecde9.js](https://pay.payjoy.com/js/main.d83ecde9.js), y se compararon las opciones reales con la pantalla de PayJoy sin aplicar prórrogas.

El contrato observado, separado de la API Retail, usa `https://extensions.payjoy.io/api/v1/extensions/`:

1. `POST app-www-token/`: `deviceTag`, `sub` con formato `<deviceTag>@app.www` y `channel: APP-WWW`; devuelve `token`.
2. `POST` a la base: `deviceTag`, `channel`, `idempotencyKey`, `requesterEmail` con el mismo formato técnico; devuelve `id` y `currentValidThrough`.
3. `GET <id>/options/`: devuelve opciones con `extensionType`, `minTime` en horas, `status`, `reasonsKey`, `uiReasonKeys`, `uiReasons` y `extensionData`.
4. `POST <id>/select/`: envía `idempotencyKey`, `extension_type`, `extension_time`, `extension_reason`. El portal confirma éxito únicamente con `success: true` y `status: GRANTED`; muestra `newValidThrough`.

El portal oficial intenta hasta tres veces la lectura `GET <id>/options/` si falla la petición o el procesamiento de sus opciones. CONECTAMOS conserva ese límite para errores de transporte, timeout o respuesta no verificable, con el mismo ID de solicitud. No repite autenticación, creación ni ejecución y detiene inmediatamente errores de autorización, solicitud inexistente, rechazo o límite de consultas. No se supone un estado de elegibilidad pendiente: cada respuesta debe pasar la validación completa. Los fallos de formato registran únicamente la etapa técnica en el log del servidor, sin payloads ni identificadores del cliente.

Todas estas llamadas y tokens permanecen en servidor. El token existe solo durante la llamada y no se guarda en la base, historial ni navegador. Las URLs externas son fijas, sin redirecciones; no se aceptan destinos del cliente. Los motivos y opciones proceden de la respuesta real. Se conserva la regla observada de elegibilidad: estado no vacío distinto de `denied`, excluyendo país no disponible; no se inventa un enum positivo. Los motivos emparejan `uiReasonKeys` con `uiReasons` separado por `#`, con el filtro del portal para `not connected to the internet`.

Este contrato se obtuvo de la aplicación oficial, no de una especificación pública versionada para integradores. PayJoy puede cambiarlo; se validan las respuestas y se detiene la gestión si dejan de coincidir. No se implementa una API de búsqueda por cédula que no se haya verificado. La validación con una cuenta/dispositivo real y la habilitación contractual del canal deben verificarse en el entorno operativo antes de usarlo con clientes.

## Confirmación, permisos e idempotencia

Consulta y gestión: vendedor, apoyo operativo, supervisor, administrador y auditor con sesión válida. El auditor también puede confirmar extensiones, según la autorización operativa del 27 de octubre de 2026. Bodega y facturador se deniegan aunque el login base tenga otro rol. La consulta manual por tag admite equipos de cualquier asesor/sede; la búsqueda por cédula y selección por `registroId` mantienen el ámbito comercial de perfil y sede aunque la cuenta base sea de administrador o auditor. Página, API y servicio validan permisos. Los POST requieren JSON y un origen público configurado; se rechazan solicitudes marcadas como `cross-site`.

Cuando una consulta está `LISTA` y tiene opciones, «Revisar gestión» permanece visible para los perfiles autorizados. Se habilita al elegir una opción disponible y, cuando corresponde, un motivo válido. La ayuda indica qué selección falta; los estados cerrados o indeterminados no permiten iniciar otra confirmación.

`PayJoyExtensionOperation` registra usuario, perfil, nombre del asesor, sede, referencia del registro local, últimos cuatro dígitos de documento, ID PayJoy cuando existe, dispositivo, opciones obtenidas, selección/motivo, fechas, respuesta mínima y estado. No duplica documentos completos, teléfono, domicilio ni respuestas sin filtrar. El historial muestra las últimas 30 gestiones de la misma identidad y sede. Las consultas manuales nuevas guardan el código y el IMEI si se verifica, sin vincular una venta, documento o cliente. Las operaciones iniciadas desde un registro local conservan su vínculo y vuelven a validar su pertenencia antes de confirmar.

La pantalla conserva el orden del portal, oculta las opciones excluidas por país y muestra las denegadas sin permitir seleccionarlas. La opción `align_to_salary_pay_date` se presenta como «Esperar hasta el día de tu pago». La duración técnica de esa opción no se anuncia como una prórroga fija. Las otras duraciones se toman de la respuesta.

«Actualizar opciones» crea una consulta nueva. En una sola transacción se vence la oferta `LISTA` de la misma persona y origen y se reserva la nueva consulta. Si gana la confirmación, la recarga no libera el bloqueo ni envía otra selección. Ante una respuesta perdida se conserva la clave del intento. Al revalidar se comparan los pares de identificador y etiqueta de cada motivo independientemente del orden de presentación.

La consulta crea una intención persistente antes de llamar al proveedor. Una clave única impide repetir esa intención, y `activeDeviceKey` evita operaciones simultáneas sobre el mismo equipo incluso con diferentes asesores o claves. La confirmación reclama atómicamente la operación, vuelve a consultar opciones y comprueba que la selección y el motivo siguen vigentes. Solo entonces ejecuta el POST externo. No hay reintentos automáticos de ejecución.

La comparación antes de ejecutar valida todos los valores de la opción y sus detalles, sin depender del orden de claves de los objetos, que PostgreSQL JSONB puede modificar. Un cambio real sigue bloqueando el envío. La selección guardada se presenta como «Opción seleccionada»; solo una respuesta explícita `GRANTED` anuncia una extensión exitosa.

Estados: `PREPARANDO`, `LISTA`, `SIN_OPCIONES`, `EJECUTANDO`, `EXITOSA`, `RECHAZADA`, `INDETERMINADA`, `ERROR`, `EXPIRADA`. Las ofertas caducan localmente a los 15 minutos, como política de CONECTAMOS. Un éxito conserva el bloqueo durante 15 minutos para evitar confirmaciones repetidas desde otra consulta. Una ejecución sin respuesta verificable, o un fallo al guardar su respuesta, queda `INDETERMINADA` y mantiene el bloqueo sin caducidad. Un proceso interrumpido durante ejecución también pasa a ese estado tras dos minutos. Actualizar la página solo lee el historial.

No se libera automáticamente una gestión indeterminada. El administrador debe verificarla en PayJoy antes de cualquier reconciliación operativa; no se inventa un endpoint remoto de consulta de resultado ni se marca como fallida por timeout. No hay botón de desbloqueo que permita saltarse esta comprobación.

## Preparación del entorno

La tabla nueva es aditiva, sin modificar ventas ni cartera existentes. Antes de abrir el módulo en un entorno con base configurada:

```sh
npm run db:apply-payjoy-extensiones
npm run prisma:generate
npm run build
```

La instalación SQL es idempotente: `scripts/apply-payjoy-extensions-schema.sql`, dentro de una transacción con límites de espera de bloqueos y ejecución. El comando verifica después las 26 columnas y los seis índices de `PayJoyExtensionOperation` mediante `scripts/verify-payjoy-extensions-schema.mjs`, sin leer registros de clientes. La ampliación de [ficha de crédito y seguimiento](PAYJOY_CREDITO.md) incorpora en el mismo script `PayJoyCreditCheck`, con 17 columnas y seis índices, y verifica ambas tablas; debe aplicarse antes de activar esa ampliación. No hay creación de tablas durante las peticiones. Si falta la tabla, la API informa que el módulo requiere actualización y no ejecuta operaciones de PayJoy.

En Railway, el servicio `conectamos` ejecuta `npm run db:apply-cierre` y luego `npm run db:apply-payjoy-extensiones` como paso previo al despliegue. Un fallo de migración o de verificación impide activar esa versión. Conservar ambos comandos en futuros despliegues. La validación con un dispositivo real se realiza por separado después de publicar, con confirmación explícita en pantalla.

No se agregan credenciales nuevas para el servicio público de extensiones. La clave Retail existente permite resolver los IMEI de los registros; la consulta manual por tag no requiere esa clave. No usar variables `NEXT_PUBLIC_*` para credenciales. El entorno debe permitir HTTPS hacia `partner.payjoy.com` y `extensions.payjoy.io`.

La protección de origen acepta únicamente `APP_URL` y el dominio HTTPS indicado por `RAILWAY_PUBLIC_DOMAIN`. Esto permite funcionar detrás del proxy de Railway aunque Next.js reciba una URL interna. `Host` y `X-Forwarded-*` no amplían los orígenes permitidos. Sin configuración, producción rechaza los POST; solo en desarrollo se permite el origen exacto de una URL local (`localhost`, `127.0.0.1` o `::1`).

## Verificación

`npm run test:payjoy-extensiones` ejecuta el código real con infraestructura y respuestas sustituidas únicamente dentro de las pruebas: autenticación, identificadores, opciones, motivos, rechazos, respuestas ambiguas, permisos, ámbito, idempotencia, concurrencia y protección de la API. Ninguna prueba otorga extensiones reales. El módulo de producción no contiene datos simulados.

Resultado de la implementación: 61 pruebas específicas aprobadas, incluyendo orígenes públicos detrás del proxy, rechazo de encabezados falsificados y cierre de acceso sin configuración en producción; ESLint de los archivos modificados, TypeScript y `npm run build` aprobados. Se revisó la pantalla real en un servidor de pruebas aislado, incluyendo el flujo de confirmación e historial, escritorio y anchos de 390/768 píxeles. La captura de escritorio está en `output/payjoy-extensiones/vista-escritorio.png`. Las pruebas de regresión de CIERRE, cartera y dashboard operativo pasaron. Tres comprobaciones antiguas de marcado en `dashboard-payjoy-advisors-access-contract.test.mjs` fallan también al ejecutarse contra los archivos de `HEAD` previos a estos cambios; se conservaron sin alterar el ranking.

Corrección tras la primera consulta real: 82 pruebas específicas aprobadas, incluyendo respuesta Retail vacía, asociación exacta e inversa en ambos sentidos, conflictos, concurrencia entre registro y tag, preservación del ámbito comercial y apertura del formulario manual. El diagnóstico no ejecutó ninguna extensión.

Corrección de confirmación y lecturas: 90 pruebas aprobadas. Se reprodujo con una operación real que JSONB cambiaba únicamente el orden de campos y provocaba un falso `OPTIONS_CHANGED` antes del envío. La regresión cubre ese orden, cambios reales y reenvíos; las pruebas de proveedor verifican el límite de tres lecturas, sin repetir ningún POST. Las comprobaciones reales se limitaron a consultar opciones.
