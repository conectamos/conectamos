# Revisión previa del CRM — CONECTAMOS

Revisión realizada el 28 de noviembre de 2026, antes de modificar la aplicación.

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
| Usuarios | FINSERPAY asigna a analistas nominales | CONECTAMOS asigna a `PerfilVendedor.id`, tipo `VENDEDOR`, activo y con sede vigente |
| Administración | Supervisión y asignación manual | Conservar, aplicando `esAdministradorCentral`; el rol heredado del login de sede no autoriza al vendedor como administrador |
| Distribución | No hay Round Robin ni presencia de asesores en fuente | Añadir cursor persistente, bloqueo transaccional, heartbeat y disponibilidad |
| Gestión | Estado pendiente/abierto/cerrado, notas, tareas, etiquetas y respuestas rápidas | Adaptar gestión y añadir siete etapas comerciales y conversión por asesor |
| Finanzas FINSERPAY | Créditos, cobranza, cuotas, recibos, enrolamiento y bienvenida | Excluir dependencias ajenas; no cambiar finanzas ni registros comerciales existentes |
| Dapta | Integraciones específicas y consulta de historial | No reutilizar workspace ni líneas FINSERPAY; canal CRM directo independiente de Meta |

## Reglas de implementación

1. Autorización tanto en página como en cada lectura/escritura backend. Asesores ven únicamente asignaciones propias; administración central supervisa todo.
2. Presencia ligada a sesión real, usuario, perfil y sede, con vencimiento corto. Desconexión, sesión reemplazada, cuenta/sede/perfil inactivos o indisponibilidad impiden nuevas asignaciones.
3. Round Robin serializado y persistente. Un contacto recurrente conserva su responsable, incluso si está temporalmente desconectado. Sin candidatos permanece sin asignación y se procesa al volver a haber disponibilidad.
4. Entrada y salida idempotentes. Un envío ambiguo conserva su estado y no se repite automáticamente. La reasignación revoca acceso a mensajes y archivos.
5. Esquema SQL aditivo y paso de instalación explícito. No ejecutar migraciones sobre bases externas durante el desarrollo ni DDL en peticiones.
6. Sin datos de demostración en la aplicación. Las pruebas aisladas pueden usar datos sintéticos identificados como pruebas.
7. Conexión Meta, número y WABA propios; ningún fallback a credenciales de otras integraciones. La conexión no se considera verificada por la mera presencia de variables.

La matriz final de funciones, pruebas, archivos y pendientes se documenta en `CRM_IMPLEMENTACION.md` al terminar la validación.
