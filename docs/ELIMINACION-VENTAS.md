# Eliminar una venta desde ADMIN

En Ventas, abrir el detalle con el botón de tres puntos y elegir Eliminar venta. La acción pertenece al administrador central. Auditor y los perfiles operativos conservan su consulta.

El diálogo consulta la venta y su facturación antes de permitir la confirmación. Muestra el IMEI, la sede y la factura vinculada cuando existe. Requiere un motivo y una confirmación explícita. Abrir o cancelar el diálogo conserva la operación y sus documentos.

## Efectos de la confirmación

- Si existe una factura compatible y verificable, el flujo usa la nota crédito vinculada y espera su confirmación antes de retirar la venta.
- La operación sale de las ventas activas y sus totales se actualizan como en el flujo de eliminación anterior.
- El equipo vuelve a bodega cuando su inventario corresponde a la venta y mantiene sus valores de compra. Una unidad con otra venta activa o movimiento incompatible requiere revisión.
- Se registra el movimiento de inventario, el usuario, el perfil cuando existe y el motivo.
- La venta original y sus referencias se conservan en un archivo inmutable consultable. Su identidad permanece reservada.
- El registro original queda anulado y de solo lectura. Puede crearse un registro nuevo para volver a vender el equipo.
- Los documentos fiscales originales se conservan. La reversión comercial completa se registra cuando se completa la eliminación, incluso si la factura de enero comprende únicamente el crédito.
- La cola existente de CIERRE recibe el evento de retirada y conserva sus eventos históricos. Los cierres e informes guardados permanecen conservados.

La devolución material de dinero al cliente y los acuerdos con la financiera se gestionan por separado. Este flujo registra la corrección operativa y fiscal de la venta.

## Casos que requieren conciliación

Un envío incierto, un documento sin identificar o una factura histórica sin desglose verificable requiere conciliación antes de eliminar. El sistema conserva la venta mientras el documento o el inventario no se hayan podido verificar. Los reintentos utilizan la nota ya confirmada y evitan duplicar la eliminación.

## Instalación

La prepublicación ejecuta instalar-eliminacion-ventas-railway.mjs exclusivamente en el servicio autorizado de CONECTAMOS. Instala IdentidadVenta y VentaEliminada y conserva la relación del fiscal con su identidad permanente. Copia las identidades existentes y comprueba que los saldos y registros operativos permanecen sin cambios.

La instalación habilita la función. No ejecuta eliminaciones comerciales ni crea notas crédito.

## Ajustes de presentación

El listado de Facturación conserva el estado, el número y los enlaces al documento. Los datos de venta, inicial y desglose de IVA siguen guardados, sin repetirse debajo del estado de cada fila.

En Ventas, las etiquetas del resultado y del indicador muestran Utilidad. Las cifras mantienen su cálculo. ACCEPTED corresponde al estado aceptado que devuelve Siigo y se conserva como dato del documento.
