# MARKETING IA en CONECTAMOS

El menú administrativo abre `/dashboard/marketing-ia`. Los administradores centrales pueden conceder acceso por cuenta y perfil desde **Integraciones**. Los permisos de borradores, sincronización, reglas y análisis se conceden por separado. Todos los accesos requieren una sesión activa y el perfil efectivo de CONECTAMOS.

## Funciones de esta entrega

- Consulta y sincronización de cuenta, campañas, conjuntos, anuncios e Insights por periodo. Las cifras son de Meta y muestran el momento de sincronización. El sistema conserva cada intervalo solicitado, con consultas de hasta 93 días.
- Pausa y reactivación manual de campañas existentes desde **Campañas**, reservadas a administradores centrales. La tabla muestra el estado efectivo devuelto por Meta y cada comprobación de cambios se registra en la auditoría existente.
- Borradores internos con versiones y una imagen privada JPG, PNG o WEBP de hasta 5 MB. El formulario puede cargar el borrador **iPhone a crédito · Tolima** para editarlo. Se aplica un máximo inicial de 50.000 COP diarios y el destino WhatsApp de CONECTAMOS.
- Simulación de anuncios con reglas ajustables. Para evaluar una ventana de tres días, sincroniza ese intervalo completo. Las decisiones se conservan en el historial de simulación. El trabajador sólo lee de Meta y simula.
- Exportación PDF y Excel de los periodos sincronizados.
- Análisis opcional de IA con métricas agregadas de Meta. El servidor traduce la consulta a un tema reconocido. El proveedor recibe ese tema y las cifras agregadas. Se conserva el historial por perfil.
- Captura en el CRM de referencias de anuncios que llegan en el webhook de WhatsApp y visualización del primer anuncio registrado. La métrica comercial cuenta conversaciones con referencia recibida, según fecha de registro. La atribución de ventas requiere conciliación comercial.
- Asignación CRM desde **Equipo**. El administrador puede activar el reparto automático para chats nuevos. Administración y Auditoría conservan la asignación y reasignación manual. La migración mantiene el modo manual inicial.

## Instalación y configuración

El predespliegue habitual ejecuta `npm run db:apply-crm`, que también aplica `npm run db:apply-marketing`. Las migraciones son aditivas. La de referencias depende de las tablas base del CRM. El CRM y Marketing conservan sus propios contratos. Las credenciales de WhatsApp permanecen en su configuración actual.

| Variable | Uso |
|---|---|
| `MARKETING_META_BUSINESS_ID` | Portafolio de negocio propio de CONECTAMOS |
| `MARKETING_META_AD_ACCOUNT_ID` | Cuenta publicitaria propia con moneda COP |
| `MARKETING_META_GRAPH_API_VERSION` | Versión oficial de Graph habilitada en la aplicación |
| `MARKETING_META_ACCESS_TOKEN` | Token privado del usuario técnico autorizado para la lectura de campañas e Insights |
| `MARKETING_META_CAMPAIGN_ACCESS_TOKEN` | Token privado separado con `ads_management`, de un usuario técnico autorizado a administrar campañas únicamente en la cuenta publicitaria de CONECTAMOS |
| `MARKETING_META_VERIFIED_ACCOUNT_SCOPE` | Vinculación opcional y exclusiva del servidor: `BUSINESS_ID:AD_ACCOUNT_ID`, con ambos IDs numéricos exactos, sin prefijo `act_` |
| `MARKETING_META_PAGE_ID`, `MARKETING_META_INSTAGRAM_ID` | Identificadores opcionales de activos |
| `MARKETING_OPENAI_API_KEY` | Credencial de servidor opcional y propia para análisis agregados |
| `MARKETING_AI_MONTHLY_REQUEST_LIMIT` | Máximo mensual de consultas, 300 por defecto |
| `MARKETING_WORKER_SECRET` | Secreto de al menos 32 caracteres para el programador opcional |

La conexión requiere vincular previamente los activos correctos en Meta. El conector comprueba el ID del portafolio, el de la cuenta y la moneda antes de aceptar métricas. Las variables sensibles se guardan en el servicio de CONECTAMOS.

Para un usuario técnico limitado a `ads_read` y **Ver rendimiento**, Meta puede permitir consultar la cuenta e Insights y restringir los campos `business` u `owner`. Sólo después de verificar la identidad y propiedad de esa cuenta en el portafolio correcto de **Meta Business Suite**, un administrador puede registrar `MARKETING_META_VERIFIED_ACCOUNT_SCOPE=BUSINESS_ID:AD_ACCOUNT_ID` en el servidor de CONECTAMOS. Ese valor debe coincidir exactamente con los dos IDs configurados; vacío, incompleto o diferente invalida la conexión. No se obtiene de un formulario ni se envía al navegador.

Con esa vinculación comprobada, el conector omite únicamente solicitar `business{id}`. Sigue exigiendo que Meta devuelva los IDs exactos de la cuenta, COP y una zona horaria válida, y rechaza datos de otra cuenta o una propiedad contradictoria si Meta la devuelve. Sin la variable, se conserva la comprobación obligatoria de `business{id}`; ningún error de permisos activa esta alternativa automáticamente. Cambiar o retirar la vinculación durante una consulta invalida el resultado en curso. Los snapshots siguen separados por cuenta y portafolio. No se requieren permisos adicionales ni migración de base de datos para esta configuración.

Para habilitar el cambio manual de estado, asigna al usuario técnico el permiso específico para administrar campañas de la cuenta publicitaria de CONECTAMOS en Meta y guarda su token `ads_management` como `MARKETING_META_CAMPAIGN_ACCESS_TOKEN` en Railway. El conector verifica la cuenta con esa credencial, comprueba el estado y la vigencia en Meta, envía exclusivamente el campo `status` y verifica la respuesta con una consulta de lectura. Una reactivación conserva los presupuestos y la programación de Meta. Si la confirmación se retrasa, **Comprobar estado** consulta sin repetir el cambio.

Para sincronización periódica, configurar un servicio programado de Railway con `MARKETING_WORKER_SECRET` compartido y `npm run marketing:worker`. El intervalo propuesto es `0 */6 * * *` en UTC. Sin configuración de Meta, la ejecución informa que la cuenta está pendiente. El periodo móvil de 30 días y la ventana de simulación se sincronizan independientemente.

## Validación y pendientes

Ejecutar `npm run test:marketing` y `npm run test:crm`. La operación real de Meta requiere los activos, la aplicación y los permisos que corresponden. Los borradores y simulaciones quedan en CONECTAMOS. La creación remota de anuncios, la ejecución automática de pausas, Conversions API, ventas atribuidas, biblioteca de video y generación de creativos quedan para las fases posteriores.
