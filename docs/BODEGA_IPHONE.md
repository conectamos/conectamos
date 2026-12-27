# Bodega iPhone

## Integración

El módulo está en `/dashboard/bodega-iphone`. La página, la navegación y la API verifican el perfil activo. El acceso administrativo corresponde a ADMINISTRADOR y AUDITOR. Las cuentas con esos roles base tienen acceso cuando operan sin un perfil adicional seleccionado. El rol BODEGA conserva el acceso a su bodega principal.

El alta individual y por lote pasa por una vista previa. La confirmación valida de nuevo los IMEI y reserva los identificadores dentro de una transacción. Las altas habituales de `InventarioPrincipal`, `InventarioSede` e `Inventario` respetan esa reserva mediante disparadores. Los registros históricos de un equipo en sedes distintas se conservan como parte del traslado. La condición es única y la batería se puede omitir al ingresar un equipo nuevo sellado.

En **Ingresar equipos**, selecciona el **Proveedor de compra** tanto para una compra pagada como para una pendiente. Una compra pendiente exige el valor, la fecha de deuda y el vencimiento. Cada equipo conserva el proveedor original. **Editar** permite completar ese dato en equipos anteriores sin proveedor de compra cuando su ficha está disponible para edición. Retirar un proveedor lo oculta de los ingresos nuevos. Los abonos masivos agrupan equipos del mismo proveedor.

Al confirmar el despacho, una sola transacción registra el préstamo aprobado, el ingreso directo a la sede y el historial de envío y recepción. El inventario de destino queda con estado `BODEGA`, estado financiero `DEUDA` e `IPHONE ANGIE` en **DEBO A**. El registro conserva capacidad, condición y batería. El costo enviado queda registrado en el préstamo y activa **Por recuperar de las sedes** inmediatamente. Los envíos pendientes de versiones anteriores aún pueden recibirse desde Préstamos. Una devolución de un préstamo activo vuelve a Bodega iPhone y conserva el historial. Para reasignar el equipo, la devolución se confirma antes de un nuevo despacho.

La tabla y la exportación a Excel muestran **Sede destino actual** para los envíos vigentes. Los equipos disponibles, devueltos o archivados figuran como **Sin envío activo** y sus movimientos anteriores permanecen en el historial.

## Saldos y trazabilidad

| Dato | Fuente |
| --- | --- |
| Costo, ficha y alta | `BodegaIphoneEquipo` |
| Catálogo de proveedores | `BodegaIphoneProveedor` |
| Deuda y abonos al proveedor | `BodegaIphoneObligacion` y `BodegaIphonePago` |
| Recepción, cobro en sede y venta | `PrestamoSede`, `InventarioSede` y `Venta`, vinculados mediante `BodegaIphoneTraslado` |
| Historial de responsables y operaciones | `BodegaIphoneEvento` y movimientos de venta existentes |

El saldo del proveedor es el valor original menos los pagos registrados por equipo. Los pagos de proveedor se registran en el módulo como en la bodega principal existente. El campo DEBO A en sede representa una cuenta por recuperar distinta. Su pago pasa por la solicitud y aprobación de Préstamos, con los movimientos de Caja establecidos para la sede.

Los reportes por sede muestran el cobro en la sede logística de origen y la deuda en la sede de destino. El balance consolidado elimina las dos partidas internas. La obligación externa con el proveedor seleccionado se consulta en Bodega iPhone.

El indicador **Total cancelado al proveedor** suma el costo de los ingresos marcados como cancelados y los pagos registrados, incluidos los abonos parciales. **Por recuperar de las sedes** suma el costo de los envíos con cobro activo desde el ingreso al inventario de destino. Los vencimientos se calculan para la fecha de Colombia e incluyen el día actual y los cinco días siguientes en la alerta naranja. El equipo aparece como vendido cuando su registro de sede está en `VENDIDO`. La venta, sus reversos y los movimientos de sede son independientes del saldo del proveedor.

**Equipos enviados** suma el stock en sede y los vendidos con saldo por recuperar de la sede. Cada grupo permite consultar sus IMEI. Las devoluciones, los equipos eliminados y las ventas saldadas conservan su historial y quedan fuera del contador.

Los lotes aplican sus cambios en una sola transacción. La clave de solicitud hace idempotentes las altas y los pagos. Cada fila muestra las acciones **Editar**, **Enviar a sede**, **Devolver a bodega** y **Eliminar**, según el estado del equipo. **Editar** permite corregir los datos descriptivos de los equipos disponibles y los equipos en sede que siguen en stock, con actualización de su ficha vinculada. El costo y la fecha de ingreso quedan fijados al registrar una obligación o efectuar el primer envío.

Al seleccionar hasta 200 equipos aparecen **Editar selección**, **Devolver a bodega** y **Eliminar selección**. La edición masiva aplica los campos marcados y conserva los demás datos de cada ficha. Los equipos seleccionados deben cumplir las reglas de la acción. Si falla la validación o cambia el estado de uno, el lote se revierte completo.

**Devolver a bodega** confirma que ya llegó el equipo desde la sede. El regreso de un equipo en stock con cobro vigente cierra el préstamo y deja de sumar su costo a **Por recuperar de las sedes**. La compra y sus pagos conservan su estado. Los cobros aprobados, los pagos pendientes de aprobación y las ventas requieren sus flujos existentes.

**Eliminar** archiva los equipos disponibles o devueltos cuando no tienen un envío activo. El IMEI queda reservado. En **Equipos eliminados** se conservan la ficha, las obligaciones y los pagos al proveedor, el historial de traslados y la opción de restaurar. Las deudas pendientes permanecen en los indicadores financieros y se pueden pagar desde la ficha archivada.

## Respaldo y cambio de versión

El respaldo local previo al cambio está en `../tmp/bodega-iphone-respaldo-20261221-122620/`, junto al repositorio. Contiene las copias de los archivos versionados de las rutas compartidas, el dashboard, el esquema y el manifiesto, además del commit y el estado inicial del árbol de trabajo. El archivo `fuentes-adicionales-baseline.zip` conserva las demás rutas compartidas desde ese mismo commit.

Antes de solicitar autorización para un cambio productivo

1. Aplicar `scripts/apply-bodega-iphone-schema.sql` sobre una base de pruebas independiente. Probar alta, reintento, colisión de IMEI, cobro de sede, pago a proveedor, venta y devolución con datos de prueba.
2. Preparar un respaldo completo de PostgreSQL con el mecanismo de respaldo y retención del entorno. Si se usa `pg_dump`, generar un archivo en formato personalizado con `pg_dump --format=custom --file=bodega-iphone-previo.dump` usando la conexión autorizada por el operador. Guardarlo en almacenamiento cifrado con el acceso habitual a respaldos.
3. Verificar el respaldo con `pg_restore --list bodega-iphone-previo.dump` y ensayar su restauración en una base apartada. Registrar la fecha de corte, versión y posibilidad de recuperación a un punto en el tiempo.
4. Con autorización, aplicar el SQL de forma transaccional antes de desplegar la aplicación. Verificar los disparadores contra un conjunto de datos representativo y comprobar el acceso con ambos perfiles autorizados. Probar un despacho y validar su recepción con una sede de prueba.

Si la instalación está vacía, puede volver a la versión anterior de la aplicación y ejecutar `scripts/revert-bodega-iphone-schema.sql`. El script aborta si encuentra equipos iPhone.

Si ya existen operaciones, suspender altas y despachos nuevos conservando los componentes de cobro, recepción y trazabilidad. Respaldar y conciliar préstamos, ventas, pagos y Caja posteriores al corte. La reversión en este escenario requiere una corrección que conserve dichos registros y los saldos por cobrar. Restaurar el respaldo anterior sobre producción eliminaría operaciones posteriores y requiere una decisión expresa del operador.

### Catálogo de proveedores

Aplicar `scripts/apply-bodega-iphone-proveedores-schema.sql` después del esquema base de Bodega iPhone y antes de desplegar la aplicación con el selector. La migración incorpora IPHONE ANGIE al catálogo y vincula las obligaciones previas con ese proveedor. Si ya se registraron deudas de distintos proveedores, conservar el catálogo y el historial ante una reversión.

Para la ficha de compra y el archivo de equipos, aplicar luego `scripts/apply-bodega-iphone-compra-schema.sql` y `scripts/apply-bodega-iphone-archivo-schema.sql` antes de desplegar la aplicación. La primera conserva el proveedor de las obligaciones existentes. Las compras pagadas cuyo proveedor era desconocido quedan disponibles para completar al editar.

### Catálogo de referencias

El selector de Bodega iPhone acepta referencias escritas y permite guardar las que se quieran reutilizar. Desde **Gestionar catálogo** se puede editar o quitar una referencia. Los equipos registrados y sus movimientos conservan el nombre con el que se guardaron.

El paso previo al despliegue de Railway aplica `scripts/apply-bodega-iphone-referencias-schema.sql` con `npm run db:apply-bodega-iphone-referencias`. El ingreso con referencia escrita funciona mientras el catálogo no esté disponible.

### Condiciones del equipo

El formulario y los filtros incluyen Nuevo, Usado, CPO, Activo y Reacondicionado en caja. La batería se puede dejar vacía en los equipos nuevos sellados. El paso previo al despliegue amplía las condiciones con `npm run db:apply-bodega-iphone-condiciones`.
