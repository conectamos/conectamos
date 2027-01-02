# Publicacion de Conectamos en Railway

## CRM independiente

Antes de habilitar el nuevo CRM, ejecutar `npm run db:apply-crm` con la base propia de CONECTAMOS y realizar el build habitual. La configuración de Meta, el webhook, las variables exclusivas `CRM_WHATSAPP_*`, FFmpeg opcional y las pruebas de activación están en [docs/CRM_IMPLEMENTACION.md](docs/CRM_IMPLEMENTACION.md). Usar número, cuenta y secretos propios de CONECTAMOS.

## Guía general de publicación

Esta guia esta pensada para alguien que no sabe de servidores y quiere publicar la app de la forma mas simple posible.

## Lo que vas a usar

- Railway para subir la aplicacion
- PostgreSQL dentro de Railway
- Un dominio propio opcional

## Antes de empezar

Necesitas:

- una cuenta en GitHub
- una cuenta en Railway
- este proyecto subido a un repositorio privado o publico de GitHub

## Variables de entorno obligatorias

En Railway debes crear estas variables:

- `DATABASE_URL`
- `SESSION_SECRET`
- `NUOVOPAY_API_TOKEN`

Para emitir facturas desde Siigo tambien agrega:

- `SIIGO_USERNAME`
- `SIIGO_ACCESS_KEY`
- `SIIGO_PARTNER_ID`

Para consultar creditos SUMASPAY desde el registro del asesor tambien agrega:

- `SUMASCONSULTA_URL`
- `SUMASCONSULTA_USUARIO`
- `SUMASCONSULTA_CLAVE`

Para consultar creditos ESMIOPCION desde el registro del asesor tambien agrega:

- `ESMIOPCIONCONSULTA_URL`
- `ESMIOPCIONCONSULTA_USUARIO`
- `ESMIOPCIONCONSULTA_CLAVE`
- `ESMIOPCIONCONSULTA_PERFIL`
- `ESMIOPCIONCONSULTA_PIN`

Para las notificaciones push de vencimientos de proveedores agrega:

- `WEB_PUSH_PUBLIC_KEY`
- `WEB_PUSH_PRIVATE_KEY`
- `WEB_PUSH_SUBJECT`
- `CRON_SECRET`
- `APP_URL`

`WEB_PUSH_SUBJECT` debe ser un contacto `mailto:` o una URL `https://`.
`CRON_SECRET` debe ser una cadena larga y aleatoria. `APP_URL` debe apuntar
al dominio publico de la aplicacion, por ejemplo
`https://conectamos.app`. La clave privada y `CRON_SECRET` nunca se exponen
al navegador; la API de suscripcion solo entrega la clave VAPID publica.

Para generar un par VAPID nuevo sin guardarlo en archivos ejecuta:

```bash
npm run proveedores:vapid
```

El comando imprime `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` y
`WEB_PUSH_SUBJECT` para que los copies en las variables de Railway.

### Cron diario para proveedores

Crea un servicio Cron de Railway con el mismo repositorio. En este repositorio
la aplicacion esta en la raiz, por lo que `Root Directory` debe quedar vacio.
Comparte las variables `APP_URL` y `CRON_SECRET` con ese servicio y configura:

- Schedule: `0 13 * * *`
- Start Command: `npm run proveedores:notificar`

Railway interpreta el horario en UTC. `0 13 * * *` ejecuta el aviso todos
los dias a las 8:00 a. m. de Bogota. El endpoint usa `CRON_SECRET` y registra
una sola entrega por factura, suscripcion y fecha de Bogota, de modo que una
repeticion del mismo cron no duplica la notificacion.

Opcionales para Siigo:

- `SIIGO_API_BASE_URL`
- `SIIGO_AUTH_URL`
- `SIIGO_DEFAULT_COUNTRY_CODE`
- `SIIGO_DEFAULT_STATE_CODE`
- `SIIGO_DEFAULT_CITY_CODE`
- `SIIGO_DEFAULT_POSTAL_CODE`

La resolucion/documento, vendedor, forma de pago, ciudad y opciones de envio se configuran por sede en `Dashboard > Sedes`. Si faltan las variables de credenciales o la sede no esta configurada, la app no envia nada a Siigo y muestra el dato pendiente en el modulo de facturacion.

### Variables para facturacion con Siigo

- `SIIGO_USERNAME`: usuario API generado en Siigo Nube.
- `SIIGO_ACCESS_KEY`: access key generado en Siigo Nube.
- `SIIGO_PARTNER_ID`: nombre de la app, por ejemplo `CONECTAMOSAPP`.
- `SIIGO_API_BASE_URL`: opcional; si no se define usa `https://api.siigo.com/v1` para los metodos de API.
- `SIIGO_AUTH_URL`: opcional; si no se define usa `https://api.siigo.com/auth`.
- `SIIGO_DEFAULT_COUNTRY_CODE`: por defecto `CO`.
- `SIIGO_DEFAULT_STATE_CODE`: respaldo opcional si una sede no tiene codigo de departamento.
- `SIIGO_DEFAULT_CITY_CODE`: respaldo opcional si una sede no tiene codigo de ciudad.
- `SIIGO_DEFAULT_POSTAL_CODE`: codigo postal de respaldo.

### Variables para consulta SUMASPAY

- `SUMASCONSULTA_URL`: URL de SUMAS Consulta. Si se define como `https://sumasparati.mundosumas.com/auth/login`, la app usa automaticamente `https://sumasparati.mundosumas.com/api/` para consultar.
- `SUMASCONSULTA_USUARIO`: usuario de SUMAS Consulta usado para leer creditos SUMASPAY.
- `SUMASCONSULTA_CLAVE`: clave de SUMAS Consulta.

### Variables para consulta ESMIOPCION

- `ESMIOPCIONCONSULTA_URL`: URL del portal AppMikro de ESMIOPCION, por ejemplo `https://esmio.appmikro.com/commerce/home`. La app consulta automaticamente el backend `https://esmioback.appmikro.com/`.
- `ESMIOPCIONCONSULTA_USUARIO`: usuario de la tienda en ESMIOPCION.
- `ESMIOPCIONCONSULTA_CLAVE`: clave de la tienda en ESMIOPCION.
- `ESMIOPCIONCONSULTA_PERFIL`: nombre visible, usuario, documento o id del perfil que se selecciona despues de iniciar sesion.
- `ESMIOPCIONCONSULTA_PIN`: PIN del perfil configurado.
- `ESMIOPCIONCONSULTA_API_URL`: opcional; URL base del backend AppMikro si ESMIO cambia de subdominio.

### Parametros Siigo por sede

En `Dashboard > Sedes`, cada sede puede activar Siigo y definir:

- Documento/resolucion de factura de venta (`document-types?type=FV`).
- Vendedor Siigo (`users`).
- Forma de pago (`payment-types?document_type=FV`).
- Centro de costo, pais, departamento, ciudad y codigo postal.
- Si envia a DIAN y/o por correo al crear la factura.

### Preparación fiscal en un entorno independiente

La revisión 8 del laboratorio integra `main` en `58cbd90`. La [guía de operación](docs/IVA-OPERACION.md) incluye la prueba local del autocompletado de telefonía en `001` para los 15 perfiles y los ejemplos de PAYJOY y ADDI con inventario anterior y nuevo. Se usan datos ficticios y un simulador local de Siigo. El proceso mensual conserva los cierres ya guardados. En el laboratorio, las ventas nuevas superiores a $2.500.000 con IVA y las de contado quedan en pausa de envío. Las pausas ya registradas se conservan. Se requiere revisar con contabilidad el procedimiento de facturación oportuna antes de activar estas reglas. Los lotes de inventario admiten un medio inmediato a cero días y siguen sujetos al límite de $2.000.000 por lote y a la coincidencia de producto y regla.

El comando de predespliegue existente de CONECTAMOS ejecuta al final de `db:apply-crm` el paso `scripts/instalar-iva-railway.mjs`. Solo en el servicio de producción autorizado se instala el esquema de IVA en una transacción y se crean las dos reglas iniciales de bienes. El instalador verifica el esquema, la configuración mínima de las sedes y los totales históricos. Los documentos sin desglose fiscal original se conservan y requieren conciliación independiente. En ambientes de ensayo, usar los tres scripts de la guía de operación y datos ficticios.

- En cada regla se definen el código de producto y el identificador de [impuesto en Siigo](https://developers.siigo.com/docs/siigoapi/catalog/2-get-taxes/). Telefonía y electrodomésticos gravados al 19 % usan `001`. Confirma el impuesto activo del producto en el ambiente elegido. Las exclusiones no llevan identificador.
- Verifica en los [tipos de comprobante](https://developers.siigo.com/docs/siigoapi/invoice/7-get-document-types) la precisión decimal, modalidad de numeración y consecutivo manual. Para `Value` se transmite el descuento antes de IVA. Para `Percentage` se exige un porcentaje de hasta dos decimales que reproduzca los importes al centavo.
- Una venta elegible genera una [factura](https://developers.siigo.com/docs/siigoapi/invoice/1-create-invoice/) por el total con un renglón por concepto. El medio Efectivo de la sede recibe el crédito bruto cubierto por las financieras y cualquier efectivo directo sin generar cartera del comprador. Los cobros directos por transferencia o tarjeta requieren un mapa `SIIGO_MEDIOS_VENTA_JSON` por ID de sede emisora. Ver [guía de operación](docs/IVA-OPERACION.md). Valida con contabilidad las cuentas, la conciliación de desembolsos y el centro de costo. Las ventas ordinarias de stands usan ONLINE. El lote independiente de inventario usa la configuración del stand y su propio plazo.
- La fecha de emisión corresponde al día del envío en Bogotá. El precio y la regla son los guardados en la venta. Las [notas crédito](https://developers.siigo.com/docs/siigoapi/credit-note/1-create-credit-note/) utilizan ese mismo desglose. Solo una nota total confirmada revierte la venta a efectos fiscales.
- Los emisores automático, manual y por lote comparten una [clave de idempotencia](https://developers.siigo.com/docs/siigoapi/idempotencia/) por venta. Ante un fallo revisa los eventos `SiigoEventoFiscal` y el documento en Siigo. Un reintento desde el panel conserva la clave. Nunca borres la referencia para forzar una emisión.
- Pruebas locales sin credenciales ni red mediante `node --test tests/iva-siigo.test.mjs tests/iva-homologacion.test.mjs tests/iva-homologacion-sedes.test.mjs tests/iva-verificar.test.mjs`. Ejecuta `node tests/iva-homologacion-diagnostico.mjs` para ver los controles individuales. Antes de cualquier despliegue falta validar la configuración efectiva de Siigo en una cuenta de pruebas y comprobar la respuesta electrónica.

### Ejemplo de `SESSION_SECRET`

Usa una cadena larga y dificil de adivinar, por ejemplo un texto de 32 a 64 caracteres.

## Paso 1. Subir el proyecto a GitHub

Si todavia no lo tienes en GitHub:

1. Crea un repositorio nuevo
2. Sube la carpeta `C:\conectamos-web\conectamos`
3. Confirma que en GitHub se vea el codigo del proyecto

## Paso 2. Crear el proyecto en Railway

1. Entra a Railway
2. Pulsa `New Project`
3. Elige `Deploy from GitHub repo`
4. Selecciona tu repositorio

### Importante si subes la carpeta padre completa

Si en GitHub subes `C:\conectamos-web` completo, tu app real esta dentro de:

```text
conectamos
```

En Railway debes abrir la configuracion del servicio y definir:

- `Root Directory` = `conectamos`

Si no haces eso, Railway intentara construir desde la carpeta equivocada.

## Paso 3. Crear la base de datos

1. Dentro del proyecto en Railway, pulsa `New`
2. Elige `Database`
3. Elige `PostgreSQL`
4. Railway generara una base nueva

## Paso 4. Conectar la app con la base de datos

1. En el servicio de PostgreSQL, copia la variable `DATABASE_URL`
2. En el servicio de la app, abre `Variables`
3. Agrega:
   - `DATABASE_URL`
   - `SESSION_SECRET`
   - `NUOVOPAY_API_TOKEN`
   - variables `SIIGO_*` si ya vas a emitir facturas desde Siigo

## Paso 5. Comandos de build y arranque

Railway normalmente detecta Node solo, pero si te pide comandos usa estos:

### Build Command

```bash
npm install && npm run prisma:generate && npm run build
```

### Start Command

```bash
npm run start:standalone
```

## Paso 6. Crear tablas en produccion

Las migraciones se ejecutan como paso de despliegue, nunca desde una solicitud
de login. En una base existente, aplica primero los perfiles y el estado de
sesion; despues aplica Proveedores:

```bash
npm run db:ensure-vendor-profiles
npm run db:apply-session-state
npm run db:apply-proveedores
```

Los scripts usan cambios aditivos (`IF NOT EXISTS`). El script de sesion limita
el tiempo de espera de locks para no dejar bloqueado el despliegue.

En una instalacion completamente nueva y vacia puedes crear el resto del
esquema con:

```bash
npm run db:push
```

Luego, si hace falta, ejecuta tambien:

```bash
npm run prisma:generate
```

## Paso 7. Crear o revisar el usuario admin

Cuando la base ya este conectada:

- verifica que exista tu usuario admin
- confirma que puedes iniciar sesion
- prueba inventario, ventas, prestamos, caja y panel financiero

## Paso 8. Poner dominio

Puedes usar el dominio gratis de Railway o conectar uno propio:

1. Entra al servicio de la app
2. Abre `Settings` o `Networking`
3. Agrega un dominio personalizado
4. Railway te dira que registros DNS crear
5. En tu proveedor de dominio, pega esos DNS

## Paso 9. Despues de publicar

Cada vez que hagas cambios:

1. pruebas localmente
2. subes cambios a GitHub
3. Railway redeploya solo
4. si cambias la base, aplica una migracion revisada y especifica. Para el
   estado de sesion y Proveedores ejecuta, en ese orden:

```bash
npm run db:ensure-vendor-profiles
npm run db:apply-session-state
npm run db:apply-proveedores
```

## Recomendacion importante

Antes de abrir la app a todas las sedes:

- prueba con 1 o 2 sedes reales
- confirma login, ventas, prestamos, caja, arqueo y reportes
- haz respaldo de la base de datos
- define `SESSION_SECRET` antes de publicar
- si el token de Nuovo Pay ha sido compartido o mostrado, regeneralo

## Enlaces oficiales

- Next.js self-hosting: https://nextjs.org/docs/app/guides/self-hosting
- Railway docs: https://docs.railway.com
- Prisma deploy: https://www.prisma.io/docs/orm/prisma-client/deployment/deploy-database-changes-with-prisma-migrate
