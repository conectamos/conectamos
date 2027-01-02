# CONECTAMOS · IVA y utilidad
La corrección de facturación del laboratorio conserva los importes comerciales de la revisión 8. Véase la [auditoría y fundamento normativo](IVA-AUDITORIA.md).

## Ventas en pausa para revisión

La aplicación evalúa el precio final aprobado, con IVA incluido y después de descuentos, sin descontar comisiones ni separar medios de pago. El límite de $2.500.000 se aplica al envío de ventas y se compara en centavos. El tratamiento de IVA proviene de las reglas por producto y fecha.

| Caso | Resultado con el interruptor encendido |
| --- | --- |
| Pago directo, incluso si se combinan efectivo, transferencia o voucher, sin crédito positivo | En pausa por contado. El asesor adjunta el soporte de la venta o del pago. |
| Crédito positivo, con o sin cuota inicial, por un total de hasta $2.500.000 | Puede emitirse una factura si se cumplen los demás requisitos. |
| Venta desde $2.500.000,01, incluso con varios créditos o servicios | En pausa por monto. Se conservan ambos motivos si también es de contado. |
| Lote independiente de inventario | Se evalúa el total del lote. Hasta $2.000.000 puede usar un medio inmediato o a plazo según el emisor. Un exceso de monto o un producto incompatible con la regla detiene el lote antes de reservar los equipos. |

En **Facturación → En pausa** se ve el motivo de cada venta aprobada. Se mantienen la salida de inventario, los movimientos de caja, la utilidad y el IVA generado. No se solicita factura ni borrador a Siigo. Se bloquean el envío automático, el envío individual, el lote de pendientes y la asignación de un número manual a estas ventas. El interruptor general conserva su funcionamiento, sin liberar estas operaciones. No hay reenvío programado ni vencimiento automático de la pausa. El motivo original queda registrado en el desglose fiscal. Las ventas con una pausa guardada por el tope anterior siguen pausadas. Por ejemplo, una venta nueva financiada por $2.100.000 puede enviarse si cumple los demás requisitos, y una venta anterior del mismo importe con una pausa registrada se conserva en revisión. Los documentos ya emitidos conservan sus procesos de consulta y nota.

**Revisión inmediata con contabilidad.** Para un obligado a facturar, la DIAN exige expedir la factura al realizar la operación, con independencia de la forma de pago, salvo excepción legal aplicable. La pausa operativa por monto o forma de pago no concede una excepción. Validar el procedimiento de emisión o contingencia antes de ponerlo en uso. [Concepto DIAN 15975 de 2026, apartados 3 a 7](https://normograma.dian.gov.co/dian/compilacion/docs/oficio_dian_15975_2026.htm).

## Qué hace el interruptor de ventas

| Situación | Resultado esperado |
| --- | --- |
| Apagado al confirmar una venta | Se guarda la venta local y se marca como omitida por pausa. En el laboratorio se guarda también el desglose fiscal. La aplicación no solicita a Siigo una factura ni un borrador. |
| Se enciende de nuevo | Las ventas omitidas siguen fuera de la emisión automática y del lote de pendientes. Como antes, el panel puede contarlas como pendientes y mostrar «Omitida por pausa». Un usuario con permiso puede solicitar la emisión individual de una venta con desglose si es elegible por monto y financiación. Las ventas históricas sin desglose se revisan aparte. |
| Se apaga durante la preparación de una emisión | Se conserva el funcionamiento original. La pausa no cancela una emisión ya iniciada. Consultar el documento y conciliarlo antes de reintentar. |
| Siigo devuelve documento sin aceptación de la DIAN | Se conserva su identificador. En Facturación se consulta el mismo documento. El número no se marca como facturado hasta la aceptación. Una respuesta de borrador, rechazo o diferencia de valores requiere revisión. |
| Fallo de comunicación sin respuesta verificable | Revisar primero la existencia del documento por clave, cliente, fecha y total. Una clave estable por venta reduce duplicados. No asumir que un error de red equivale a ausencia de factura. |

La pausa solo controla el envío de facturas de venta de este flujo. Las notas crédito, los lotes de inventario para stands y los documentos creados fuera de CONECTAMOS requieren revisión separada. El interruptor no elimina la venta, el asiento de caja, el movimiento de inventario ni los registros de auditoría. Tampoco modifica la obligación o el momento legal de facturar.

## Operación comercial

1. En **Nuevo inventario** de bodega principal o sedes, ingresar el costo total por equipo, soporte, proveedor y fecha real. En **¿CON IVA?** marcar **Sí** para separar el 19 % incluido (total × 19 / 119), o **No** y elegir el tratamiento sin IVA. Aplica a cargas individuales y masivas. El descontable inicia en cero. Confirmar el total o una parte según el soporte. Por ejemplo, con total de $1.190.000, el IVA es $190.000. Si se recupera todo, el costo contable es $1.000.000. Si solo se recuperan $75.000, es $1.115.000. La deuda con el proveedor mantiene el total. En **Costo** se ve el IVA por equipo y al desplegarlo, el detalle. Bodega iPhone conserva su alta independiente con transcripción del soporte. La aplicación no verifica el soporte con la DIAN.
2. Los traslados conservan la identidad de la compra. Las compras antiguas sin desglose quedan sin clasificación y conservan el costo histórico. El año no identifica por sí solo el tratamiento. Las bajas o modificaciones de adquisiciones protegidas que requieran ajuste contable quedan bloqueadas. El paquete no emite ajustes de compra.
3. En **Registros del vendedor** indicar el precio final. Al contado con un único medio se completa el valor de ese pago. En operaciones mixtas deben cuadrar los cobros y créditos brutos. Se admiten las financieras del registro con los dos campos de cobro existentes. Una tercera inicial positiva requiere conciliación para evitar omitirla. Al cambiar de día en Bogotá o al volver a la pestaña se consulta la vigencia de nuevo. La aprobación verifica la regla directamente en el servidor.
4. En **Ventas** se necesita un registro de cliente vinculado. La aprobación usa la tarifa por categoría del equipo en la fecha de entrega en Bogotá. Administración central puede indicar un descuento efectivo ya incluido en el precio y un servicio accesorio prestado al entregar. Se admite una tarifa por categoría y vigencia para telefonía, electrodomésticos y servicio. Servicios independientes, ventas con causación distinta y excepciones por referencia requieren revisión previa.
5. El cálculo de una venta por $1.700.000 al 19 % conserva $1.428.571,43 netos y $271.428,57 de IVA. En pantalla, redondeado a pesos, se ven $1.428.571 y $271.429. El precio cobrado sigue siendo $1.700.000. El descuento no se resta una segunda vez.
6. La utilidad es el ingreso sin IVA menos costo contable, intermediación de cada financiera, comisión de voucher, comisión de la venta y salida asociada. El costo contable es compra total menos IVA efectivamente descontable. La comisión de voucher del 5 % se redondea a centavos una sola vez y la diferencia ingresa a caja. Un desembolso posterior no crea otra venta.
7. La factura se solicita automáticamente al convertir el registro en venta, con el interruptor encendido y cuando la operación cumple los controles de emisión. El destinatario es el comprador final y su identificación. Las financieras se conservan como origen del pago. Siigo recibe en **Efectivo** el crédito bruto cubierto por las financieras, sin plazo ni saldo a cargo del comprador. La intermediación disminuye la utilidad. El importe del documento conserva el crédito bruto antes de esa comisión. En enero de 2027 la inicial se registra en la caja de CONECTAMOS y como componente pendiente de facturación para contabilidad. Desde febrero se incorpora a la factura de la nueva venta y usa el medio directo correspondiente.

### Ejemplo de un equipo de $1.000.000 financiado en su totalidad

| Concepto | Importe |
|---|---:|
| Precio final y pago en Efectivo en el simulador de Siigo | $1.000.000 |
| Base gravable | $840.336,13 |
| IVA incluido del 19 % | $159.663,87 |
| Comisión financiera ilustrativa | $50.000 |
| Neto a recibir de la financiera | $950.000 |
| Saldo del cliente con CONECTAMOS | $0 |

La comisión reduce la utilidad en $50.000. El valor del equipo, la base y el IVA permanecen iguales. El abono de la financiera se concilia contra el crédito original. Antes de utilizar el medio **Efectivo**, verificar dónde lo contabiliza Siigo y cómo se cruza el abono bancario sin duplicar ingresos ni inflar la caja física.

Cada venta nueva guarda una instantánea del documento que se enviará y del componente pendiente para contabilidad. La fecha es la aprobación en Bogotá. Para enero de 2027 el documento comprende la suma de los créditos brutos, con IVA incluido. Desde el 1 de febrero comprende la venta completa. La utilidad y el IVA generado en CONECTAMOS siempre se calculan sobre el precio completo. El panel de Facturación muestra ambos importes y la inicial pendiente. Las ventas anteriores sin esta instantánea mantienen su documento original. No se realizan actualizaciones retroactivas ni emisiones adicionales de iniciales. La gestión posterior del componente pendiente corresponde a contabilidad según el tratamiento autorizado.

Con NOTE 17, inicial de $100.000 y crédito SUMASPAY de $1.000.000, el documento de enero usa el comprador final, producto 001 y cantidad 1 por $1.000.000, base $840.336,13 e IVA de $159.663,87. CONECTAMOS conserva $1.100.000 de venta, base $924.369,75 e IVA generado de $175.630,25 para el cálculo de utilidad. El componente inicial pendiente es $100.000, con $84.033,62 netos y $15.966,38 de IVA. La Bolsa IVA recoge solamente los $159.663,87 confirmados en la factura, y su nota crédito revierte ese mismo documento.

### Configuración de la simulación

- **Telefonía y electrodomésticos gravados al 19 %** usan el producto `001`. El catálogo anterior lo vinculaba al impuesto `2131`. Confirmar la cuenta, la tarifa y el ID de impuesto en cada ambiente. El formulario requiere ingresar el impuesto. La venta se detiene antes de consultar al comprador si el producto está inactivo, tiene otro impuesto o lleva gravámenes adicionales. Servicios y otras tarifas mantienen su regla propia. Cambiar el código de una sede por sí solo no programa una vigencia.
- **Venta financiada** toma el medio Efectivo activo de la sede emisora, sin vencimiento. El simulador usa `910`. La pausa de contado se evalúa sobre la venta en CONECTAMOS antes de convertir los pagos para Siigo.
- **Lote independiente de inventario** usa el medio y plazo del emisor. El escenario de MOVIL SOLUTIONS comparte el centro 114 con ONLINE y lleva transferencia 915 inmediata. Stand Jesus lleva crédito 911 a 15 días. Los 15 perfiles del ensayo parten de `001`. El código `002` solo se utiliza como control de rechazo para telefonía gravada.
- **Configuración de sedes.** En «Consultar catálogos», «Autocompletar» muestra `001` como producto de telefonía en todas las sedes de la lista completa, aunque se hayan aplicado filtros. «Guardar Siigo sugerido» guarda únicamente el producto. Conserva resolución, centro de costo, vendedor, plazos, medios de pago, estado de Siigo y envío de correos. Las sedes eliminadas quedan fuera. Los demás campos pendientes de edición se mantienen en pantalla.
- **Control del guardado.** El servidor comprueba la lista y los códigos anteriores en una sola transacción. Si otra persona cambió un producto o retiró una sede, se debe actualizar la página y revisar la lista. El registro de aplicación `SIIGO_PRODUCTO_SEDES` identifica al usuario, la fecha, los códigos anteriores y el nuevo producto cuando hubo cambios. Repetir la operación sobre sedes ya configuradas no realiza escrituras.
- **Catálogo.** Si el catálogo indica que `001` está inactivo, los dos botones quedan bloqueados. El catálogo general es paginado. La ausencia de `001` en la primera página no cambia la sugerencia. El adaptador comprueba producto activo e impuesto correspondiente antes de emitir.
- **Cobros directos** usan `SIIGO_MEDIOS_VENTA_JSON`, un mapa por ID de la sede emisora. Para las ventas ordinarias de stands se usa el ID de ONLINE. El ejemplo ficticio `{"1":{"TRANSFERENCIA":915,"VOUCHER":913}}` solo define los dos medios directos para la sede de prueba 1. No copiar los números a otras sedes sin identificar el banco y la clase de tarjeta. Si falta un medio usado en la venta, se repite un identificador o hay vencimiento, se detiene la emisión. Si una sede necesita varios bancos o tarjetas diferenciados dentro de un mismo canal, este mapa de un ID por canal requiere ampliación.
- **Descuentos** por valor o porcentaje se calculan a partir del descuento incluido en el precio. La prueba admite hasta dos decimales en el porcentaje y exige reproducir los importes al centavo. Es una precaución local. Una diferencia exige revisión. El precio antes de IVA admite hasta seis decimales según la [especificación de factura](https://developers.siigo.com/docs/siigoapi/invoice/1-create-invoice/).
- **Control de emisión** conserva comprador, tipo de comprobante, consecutivo manual, centro de costo, vendedor, pagos, vencimientos, porcentajes y referencia de la factura en el registro de eventos previo al envío. Dos operaciones no pueden reservar el mismo consecutivo manual para el mismo tipo. Ante una respuesta incierta, comprobar el estado antes de volver a intentar. El cambio de sede o de configuración no modifica los datos de conciliación.
- **Nota crédito total del documento** usa las imputaciones originales y su propio número cuando la numeración de notas es manual. Una nota de resultado incierto queda pendiente de consulta. La confirmación se registra en la fecha de la nota. Una nota que cancela únicamente el documento del crédito de enero revierte ese importe en la Bolsa IVA y conserva la venta comercial completa y su utilidad. La reversión comercial automática se mantiene cuando la nota cubre toda la venta. Coordinar la devolución del dinero, el equipo y la reversión de comisiones con los responsables de cada cuenta.

## Lectura del panel

En **Inicio** y en **IVA y utilidad**, la **Bolsa IVA** muestra el IVA facturado neto mensual y acumulado hasta el mes seleccionado. Se consulta en general o por sede. Es un indicador informativo, sin movimientos de caja. Cuenta una vez cada factura aceptada y conciliada de Siigo. Resta las notas crédito totales aceptadas en su propia fecha y mantiene el desglose de ventas minoristas y stands. Se usa la fecha del documento. No incluye solicitudes en pausa, facturas pendientes o rechazadas, borradores, números digitados a mano ni documentos externos sin verificar. Empieza con el primer documento confirmado que se registre con esta versión. Para un documento de stand pendiente, usar **Acciones → Consultar estado en Siigo** sobre un equipo vinculado.

El **IVA generado** incluye también las ventas aprobadas en pausa. Puede diferir de la bolsa. El IVA descontable de compras se resta al estimar el saldo por pagar y al calcular el costo contable, nunca al total facturado.

En **IVA y utilidad** se elige mes y cobertura general, por sede o central. El saldo es una estimación de generado menos descontable documentado. El margen se calcula sobre las ventas netas sin IVA. Las notas totales confirmadas afectan el período de la nota. Caja y los reportes de ventas mantienen los importes de cada operación, antes de notas. El stock corresponde a la ubicación actual. El descontable corresponde al origen y fecha de compra.

Verificar avisos de cobertura para períodos con históricos sin desglose o facturas de stand. Los lotes de stand se manejan al costo bruto y se excluyen del indicador minorista hasta conciliar NIT y venta independiente. El mismo equipo no se factura por ambos circuitos sin conciliación. El saldo no equivale a una declaración ni incorpora retenciones, saldos arrastrados o todos los ajustes posibles.

## Verificación previa en el panel

En **IVA y utilidad → Reglas de IVA → Programar una nueva regla**, completar los campos y elegir **Verificar en Siigo**. Esa acción valida la entrada y consulta los catálogos de la cuenta configurada. No registra reglas, terceros ni documentos. Usar una cuenta de homologación durante las pruebas. La pantalla muestra una simulación de $1.700.000 con la tarifa seleccionada y los avisos de las sedes activas, con la resolución ONLINE para ventas de stand.

Revisar el código exacto del [producto o servicio](https://developers.siigo.com/docs/siigoapi/productos/listar-productos/), el [impuesto](https://developers.siigo.com/docs/siigoapi/catalog/2-get-taxes/), la numeración, los decimales, la modalidad de descuentos y los [medios de pago](https://developers.siigo.com/docs/siigoapi/catalog/7-get-payment-methods/). El panel contrasta el vendedor y el centro de costo con los catálogos disponibles. Advierte si hay centros compartidos entre emisores o si el predeterminado difiere. Las sedes que usan ONLINE como emisor se agrupan para ese control. Ningún aviso cambia la asignación. El panel no comprueba la autorización de la resolución, el asiento real ni la aceptación por la DIAN. El [contrato de creación de facturas](https://developers.siigo.com/docs/siigoapi/invoice/1-create-invoice/) y la respuesta de homologación deben contrastarse con el XML.

**Programar regla** es la acción que guarda una nueva vigencia. El resultado de la consulta se descarta si cambian los campos.

## Cómo comprobar la utilidad con una financiera

Para un equipo gravado al 19 % con el impuesto incluido, sumar la cuota inicial y los créditos brutos. Dividir ese total entre 1,19 y redondear la base a centavos. La diferencia es el IVA. Cada financiera calcula la intermediación sobre su propio crédito bruto. Restar del ingreso sin IVA el costo contable, la intermediación, las comisiones de los medios de pago, la comisión de venta y las salidas. Si se parte del crédito bruto se descuenta la intermediación una sola vez.

El NOTE 17 256GB del ensayo cuesta $785.000 de inventario histórico, sin IVA recuperable. Con $100.000 de inicial y $1.000.000 de crédito, el precio es $1.100.000, la base es $924.369,75 y el IVA es $175.630,25. Quedan $139.369,75 antes de intermediación, comisión y salidas. Con una comisión de venta de $10.000 y una salida de $5.000, los resultados del ejemplo son los siguientes.

| Escenario ilustrativo | Intermediación sobre $1.000.000 | Utilidad |
|---|---:|---:|
| PAYJOY sin intermediación | $0 | $124.369,75 |
| PAYJOY al 3 % | $30.000 | $94.369,75 |
| ADDI al 5 % | $50.000 | $74.369,75 |

Estos porcentajes son datos ficticios del ensayo. La aprobación usa la configuración de cada financiera. Los tres casos dejan $85.000 de efectivo en caja. No se reescribe el costo ni se crea una compra retroactiva.

### NOTE 17 nuevo con IVA incluido en la compra

Ingresar el total por equipo de la factura del proveedor y marcar «¿CON IVA?» en «Sí». Si corresponde recuperar todo el IVA, elegir «Confirmo el descuento total». El sistema separa el IVA incluido de la compra y resta del costo únicamente el monto descontable. El pago al proveedor se conserva por el total. La venta sigue en $1.100.000 con $175.630,25 de IVA.

| Tratamiento del equipo | Total al proveedor | IVA pagado | Descontable | Costo contable | Utilidad antes de intermediación, comisión y salida | IVA generado menos descontable |
|---|---:|---:|---:|---:|---:|---:|
| Histórico sin IVA | $785.000 | $0 | $0 | $785.000 | $139.369,75 | $175.630,25 |
| Nuevo, IVA incluido y totalmente descontable | $785.000 | $125.336,13 | $125.336,13 | $659.663,87 | $264.705,88 | $50.294,12 |
| Nuevo, IVA incluido sin descuento | $785.000 | $125.336,13 | $0 | $785.000 | $139.369,75 | $175.630,25 |
| Nuevo, precio de $785.000 antes de IVA y descuento total | $934.150 | $149.150 | $149.150 | $785.000 | $139.369,75 | $26.480,25 |

Con el segundo tratamiento y los mismos gastos de $15.000, la utilidad es $249.705,88 para PAYJOY al 0 %, $219.705,88 para PAYJOY al 3 % y $199.705,88 para ADDI al 5 %. Las tasas son de prueba. El IVA de la venta se calcula sobre el precio completo. La diferencia entre impuestos es ilustrativa para la compra y la venta juntas. El informe por sede asigna el descontable a la sede de compra y el generado a la sede vendedora, en las fechas correspondientes.

## Prueba integral en memoria

Para cubrir los 15 perfiles, ejecutar `node --experimental-strip-types --test --test-concurrency=2 tests/iva-autocompletar-sedes.test.mjs tests/admin-sede-delete-ui.test.mjs tests/iva-homologacion-sedes.test.mjs tests/iva-lotes-sedes.test.mjs tests/iva-flujo-integral.test.mjs tests/sale-review-workspace.test.mjs`. Se comprueban diez emisores directos, una venta de Stand Solutions por ONLINE y cuatro lotes por sede de origen. El caso adicional de Stand Solutions como lote comprueba el permiso de inventario en un escenario independiente. No habilita esa modalidad en ninguna sede.

Ejecutar `node --experimental-strip-types --test tests/iva-flujo-integral.test.mjs` desde el laboratorio con las dependencias instaladas. Cada caso crea una base PGlite temporal con datos ficticios. Se ejecutan las rutas de alta en bodega, despacho, registro del vendedor, reglas de IVA, aprobación, arqueo e informes de caja. Los adaptadores de prueba sustituyen las conexiones de Prisma, la sesión, los catálogos y el transporte de Siigo. Los archivos Excel diario y mensual se vuelven a leer en memoria para cotejar la venta, el IMEI, la caja y la utilidad.

La fecha simulada del 18 de enero permite probar una vigencia futura programada el día anterior. La fecha del ensayo no programa la salida a producción. Se rechazan la aprobación anticipada, el costo obsoleto y un precio distinto de la suma de pagos. Los reintentos dejan una sola salida por venta.

Con $1.700.000 de precio, $1.190.000 de compra y $190.000 descontables, el costo contable es $1.000.000. Al neto de $1.428.571,43 se restan ese costo, $50.000 de comisión financiera, $10.000 de comisión de venta y $5.000 de salida. La utilidad es $363.571,43. De $300.000 recibidos en efectivo quedan $285.000 en caja. La comisión financiera ya disminuye el desembolso a $1.350.000 y no se vuelve a descontar de la caja física. El IVA generado de $271.428,57 menos $190.000 descontables de la compra central deja un saldo estimado de $81.428,57.

En **Inicio** se consultan los registros operativos. Para comparar meses cerrados, usar el cierre guardado en **Reportes**. Allí el balance operativo refleja activos menos pasivos antes de liquidar el IVA. El proceso automático conserva todos los cierres existentes, incluso las dos primeras versiones de noviembre de 2026. La reparación de esas versiones se conserva solo para mantenimiento explícito y no se llama desde la aplicación.

## Ensayo y condiciones de salida

- Partir de la revisión `58cbd90b8c3b424b41b8219a81de449c2b313ca7` y una base de prueba independiente con el esquema completo. El código requiere los tres scripts. Ejecutarlos en orden en ese ambiente con parada ante errores. Se administran por SQL explícito, sin `db push` ni limpieza de datos.
  1. [Reglas, ventas y reversiones](../scripts/apply-iva.sql)
  2. [Adquisiciones y conservación de costos](../scripts/apply-iva-compras.sql)
  3. [Eventos y lotes de Siigo](../scripts/apply-iva-siigo.sql)
- En la instalación inicial de CONECTAMOS, la etapa previa a publicar ejecuta [el instalador de IVA](../scripts/instalar-iva-railway.mjs) al final del comando existente de Railway. Solo actúa en el servicio y ambiente autorizados. Comprueba las 15 configuraciones, instala los tres scripts como una sola transacción y registra las reglas para telefonía y electrodomésticos gravados al 19 % desde el 1 de enero de 2027, producto `001`, impuesto `2131`. Compara saldos de control y revierte la instalación ante una diferencia. Las ventas existentes quedan intactas. Los siguientes despliegues comprueban las reglas iniciales sin volver a insertarlas.
- El administrador central programa los cambios desde `/dashboard/iva` para una fecha futura de Bogotá. Una categoría sin regla vigente bloquea la aprobación. Los servicios requieren su propia configuración. Revisar los medios directos de tarjeta y transferencia por emisor. Si falta el medio necesario, la venta se conserva, la factura queda pendiente de revisión y se debe conciliar antes del reintento.
- Validar la fecha de causación con contabilidad, especialmente entregas anteriores, pagos anticipados de servicios y facturas en pausa. Revisar condiciones particulares de cada emisor y sus compras descontables. El supuesto de esta versión es entrega simultánea a la aprobación de venta.
- Restaurar el respaldo en un ambiente aislado sin notificaciones, tareas externas ni credenciales de producción. Comparar conteos y totales previos de ventas, facturas, inventario, utilidades, cierres y cartera antes y después de los scripts. Separar permisos de lectura y configuración. No reutilizar respaldos en desarrollo sin tratar los datos personales.
- En una empresa de prueba de Siigo validar catálogo de impuestos, productos, resolución, decimales, descuentos por valor y porcentaje, medios de pago, envío electrónico y respuesta de la DIAN. Comparar XML y PDF con el precio de venta, revisar el caso mixto, la nota total, el reintento tras una respuesta perdida y los lotes. No se efectuaron estas operaciones externas en el laboratorio.
- Para cualquier cambio en producción se necesita autorización expresa independiente del permiso para generar la copia. En una contingencia, pausar nuevos envíos, identificar documentos en curso y conciliar por identificador. Conservar las tablas de auditoría y los documentos ya generados. Una restauración sobre ventas posteriores exige conciliación previa.
