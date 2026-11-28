# Revisión técnica del CRM — CONECTAMOS

La revisión de ambas aplicaciones se realizó el 28 de noviembre de 2026 antes de implementar el CRM. Este documento recoge el alcance final: asignación exclusivamente manual y equipo seleccionado por el administrador. WhatsApp está operativo y la actualización de Equipo está publicada en `1175b0e4eb9faab2b9267e1d342b5eb477497f5c`, con despliegue `58b5a9af-9136-4b32-bc3c-c412af70d811` SUCCESS.

## Fuentes revisadas

- CONECTAMOS: checkout `conectamos`, arquitectura Next.js 16.2.3 / React 19.2.4 / Prisma 7.7 / PostgreSQL, autenticación, perfiles, sedes, navegación, integraciones, esquemas SQL, despliegue y pruebas.
- FINSERPAY: raíz del proyecto y su worktree `.worktrees/recaudo-por-corte-20261014`, que contiene la versión más completa de Atención. La raíz contiene una versión anterior, limitada a consulta Dapta; no es la fuente principal de esta adaptación.
- Archivos fuente principales: `lib/atencion-{core,http,storage,types,realtime}.ts`, `lib/atencion-meta*.ts`, `lib/atencion-audio.ts`, `scripts/setup-atencion.sql`, APIs de Atención y webhook WhatsApp, `app/dashboard/atencion/*`, documentación `ATENCION_*.md` y pruebas correspondientes.

FINSERPAY se consulta exclusivamente en lectura. No se trasladan registros, secretos, números, identificadores de cuenta, configuraciones ni conexiones de base de datos.

## Reutilización y adaptación

| Área | Funcionalidad existente | Decisión para CONECTAMOS |
| --- | --- | --- |
| Bandeja | Distribución WhatsApp Web, selección, chat, ficha, borradores y estados | Adaptar componentes compatibles y distribución a marca CONECTAMOS |
| Mensajería | Adaptador Meta: HMAC, límites, validación de archivos, ventana de respuesta, identidad de cuenta | Reutilizar código con variables exclusivas `CRM_WHATSAPP_*`; eliminar constantes empresariales |
| Persistencia | SQL transaccional, idempotencia, versiones, auditoría y outbox | Adaptar a tablas `Crm*` en PostgreSQL de CONECTAMOS |
| Tiempo real | PostgreSQL LISTEN/NOTIFY y SSE con revalidación y reconexión | Adaptar canal exclusivo CONECTAMOS y alcance por perfil |
| Usuarios y equipo | FINSERPAY asigna a analistas nominales | Asignar a `PerfilVendedor.id`, tipo VENDEDOR, activo, con sede vigente e incorporado al equipo CRM; reutilizar `CrmAdvisor.enabled` como pertenencia |
| Administración y auditoría | Supervisión y asignación manual | Administrador central y auditor consultan y asignan/reasignan; sólo administrador central agrega/retira integrantes y administra respuestas rápidas; el login base no eleva privilegios de un vendedor |
| Asignación | Flujo de supervisión y asignación manual | Nuevos chats pendientes hasta asignación manual; conservar responsable recurrente vigente incluso offline; sin incorporación ni asignación automática por presencia |
| Presencia | No hay la membresía ni presencia propia de CONECTAMOS | Heartbeat ligado a sesión real y disponibilidad informativa; no condiciona la asignación manual a integrantes activos |
| Gestión | Estado pendiente/abierto/cerrado, notas, tareas, etiquetas y respuestas rápidas | Adaptar gestión y añadir siete etapas comerciales y conversión por asesor |
| Finanzas FINSERPAY | Créditos, cobranza, cuotas, recibos, enrolamiento y bienvenida | Excluir dependencias ajenas; no cambiar finanzas ni registros comerciales existentes |
| Dapta | Integraciones específicas y consulta de historial | No reutilizar workspace ni líneas FINSERPAY; canal CRM directo independiente de Meta |

## Reglas de implementación

1. Autorización en página y en cada lectura/escritura backend, con revalidación transaccional. El asesor gestiona sólo sus asignaciones; administrador central y auditor supervisan todas y asignan manualmente. Sólo administrador central configura la pertenencia al equipo y las respuestas rápidas. Un perfil seleccionado tiene prioridad sobre el rol del login base.
2. Equipo muestra sólo integrantes incorporados mediante `CrmAdvisor.enabled`. El selector Agregar recibe candidatos VENDEDOR reales, activos, no incorporados y con sede vigente; no crea usuarios ni perfiles. Abrir el CRM, leer bandejas o anunciar presencia no incorpora automáticamente al asesor.
3. Nuevas conversaciones sin responsable permanecen pendientes. Sólo administrador central o auditor las asigna o reasigna a integrantes activos con sede vigente, aunque estén desconectados o no disponibles. La entrada de mensajes, incorporación al equipo y presencia no distribuyen pendientes. El recurrente conserva responsable válido; si fue retirado o dejó de ser válido, el nuevo ingreso queda pendiente.
4. Retirar un integrante devuelve sus chats abiertos/pendientes a `pending`, sin responsable, en la misma transacción. Se cancelan los intentos en cola cuyo POST no comenzó; envíos iniciados o inciertos permanecen para conciliación. Las conversaciones cerradas conservan responsable e historial y son de sólo consulta para el asesor retirado. No se eliminan usuarios, perfiles, mensajes ni autores históricos.
5. Conexión y disponibilidad informan sobre la sesión real, con vencimiento de presencia en 90 segundos. No cambian la pertenencia ni la asignación. Las métricas por asesor mantienen la cohorte de 30 días como información de atención y conversión, sin decidir el responsable de los chats.
6. Entrada y salida idempotentes. La firma usa la identidad autenticada y queda persistida. Un envío ambiguo no se repite automáticamente. Reasignar retira al anterior responsable el acceso al chat transferido y sus archivos; los permisos se comprueban nuevamente antes de enviar.
7. El esquema inicial aditivo ya se instaló en producción mediante predeploy explícito. La actualización manual reutiliza las tablas existentes y no requiere DDL nuevo. No ejecutar DDL en peticiones ni alterar tablas financieras.
8. Sin datos de demostración en la aplicación. Las pruebas aisladas usan fixtures identificados como QA y no se presentan como validación de integración real. Conexión Meta, número, WABA y secretos son propios, sin fallback a credenciales de otras integraciones.

## Estado de la evidencia

El código operativo de auditores, firmas y avisos aprobados corresponde a `bafa6bd94d293935d668550dd6e83743885ef0f4`, con informes posteriores en `c58e00466ea7e72fc884c56833b84b29352864a1`. El despliegue `55e0df63-a1fb-47cd-8e35-8f21d04b9644` terminó SUCCESS. Meta confirmó la publicación de la aplicación propia, los secretos están completos y se verificaron entrada real persistida, respuesta firmada enviada por el usuario desde una sesión administrativa y confirmación de lectura. Esta evidencia de texto se conserva; no acredita la nueva operación manual de Equipo ni adjuntos o plantillas reales.

Para la actualización manual/equipo pasaron 141 pruebas consolidadas CRM y 163 regresiones, además de TypeScript y ESLint sin advertencias, build local Webpack, build Linux Turbopack y PDF compilado de proveedores. Las 29 pruebas focales de interfaz y recuperación están incluidas en esa cobertura. Después del despliegue se verificaron la configuración activa y la conservación de los mensajes reales. Existen vistas HTML SSR para Equipo administrativo, auditor y confirmación de retiro; no se declara revisión visual administrativa de ese flujo ni cambios de personal reales como prueba. La matriz de archivos, pruebas, límites y pendientes está en [CRM_IMPLEMENTACION.md](CRM_IMPLEMENTACION.md); la evidencia operativa publicada se registra en [CRM_DESPLIEGUE_PRODUCCION.md](CRM_DESPLIEGUE_PRODUCCION.md).
