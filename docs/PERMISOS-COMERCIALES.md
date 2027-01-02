# Registro como administrador y visibilidad de PAYJOY

El administrador central puede crear registros desde Registrar venta sin cambiar a un perfil vendedor. La nueva operación guarda la cuenta real en usuarioRegistroId y conserva perfilVendedorId cuando existe un perfil seleccionado. El asesor mostrado se toma de esa identidad administrativa. El servidor ignora identidades de autor enviadas por el formulario.

La sede se toma de la selección validada del formulario. Se mantienen las comprobaciones de sede activa, inventario, documento, duplicados, lista negra y proveedor. Guardar el registro conserva el flujo posterior de aprobación y conversión a venta. No genera una venta comercial ni una factura automáticamente en este paso.

Los perfiles vendedor, apoyo operativo y supervisor de tienda mantienen sus permisos de registro. Auditor, bodega, facturador y perfiles desconocidos no adquieren permiso de creación por el rol de la cuenta base.

## Perfil auditor de Laura Gómez

La clave PAYJOY_PERFILES_OCULTOS de ConfiguracionSistema contiene IDs de perfiles. El instalador identifica una sola vez el perfil auditor activo Laura Gómez, normalizando espacios y acentos, y guarda su ID. Una ausencia o coincidencia ambigua detiene la publicación y revierte la transacción. La marca de instalación conserva el ID y la revisión aplicada. Los siguientes despliegues conservan esa asignación sin volver a identificar por nombre.

Cada sesión consulta la restricción del perfil seleccionado. Para Laura se ocultan el módulo, los accesos y el ranking de PAYJOY. Se bloquean también las páginas y APIs específicas, las extensiones y las consultas a PAYJOY desde Inconsistencias. SUMASPAY y ADDI conservan su funcionamiento. Los demás auditores y administradores mantienen sus permisos anteriores.

Las ventas de PAYJOY que forman parte de los registros comerciales siguen en las ventas, cifras y cierres correspondientes. Este ajuste restringe el módulo y las consultas específicas del proveedor.

## Conservación de datos

La migración hace opcional el vínculo al perfil y añade el vínculo a la cuenta creadora. No atribuye registros históricos a ningún usuario ni modifica sus importes. No cambia caja, inventario, utilidad ni la integración fiscal.

La prepublicación ejecuta instalar-permisos-comerciales-railway.mjs al final del comando existente, solo para el servicio y ambiente autorizados de CONECTAMOS. La migración y la configuración de Laura se confirman como una sola transacción con comparación de saldos de control. No requiere db push ni crea perfiles, ventas o facturas de prueba.
