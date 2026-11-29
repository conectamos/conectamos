# Audio individual del CRM

La grabación reutiliza `MediaRecorder`, `POST /api/crm/[id]/audio`, la conversión a OGG/Opus y el outbox firmado del CRM. El archivo convertido queda como borrador para escucharlo y enviarlo; preparar la grabación no envía un mensaje a WhatsApp.

La ruta comprueba permisos y ventana de respuesta antes y después de convertir. El envío conserva los bytes en la base de datos y exige que el mensaje auxiliar con el nombre autenticado esté confirmado antes de enviar el audio. Un resultado incierto bloquea el reenvío automático.

## Empaquetado en Railway

`railpack.json` extiende los paquetes del runtime con `ffmpeg` y conserva los comandos de instalación, build e inicio existentes. Incluye el verificador independiente en la imagen final. No requiere paquetes npm nuevos ni incluye credenciales.

Fuente: [instalación de paquetes en Railpack](https://railpack.com/guides/installing-packages).

## Verificar el runtime desplegado

El predeploy ejecuta el verificador con `--deploy`. Un fallo detiene el despliegue cuando `CRM_AUDIO_ENABLED=true`. El mismo chequeo se puede reproducir desde la raíz del contenedor:

```sh
node scripts/verify-crm-audio.mjs
```

La salida correcta tiene `available:true`, entradas `webm`, `ogg` y `mp4`, y salida `ogg/opus`, con código de proceso cero. La prueba genera un tono PCM de 0,2 segundos, crea los tres contenedores de grabación y verifica su conversión y decodificación mediante FFmpeg/libopus. No usa datos reales, base de datos, micrófono ni llamadas externas. Un fallo termina con código uno y un identificador acotado; no imprime grabaciones ni stderr del codec.

Si el contenedor se abre en otro directorio, ejecutar desde la raíz `/app`. Para diagnóstico adicional, `ffmpeg -version` confirma que el binario está en PATH; por sí solo no verifica libopus ni los demuxers.

## Activación y prueba autorizada

Después de comprobar la imagen final, activar `CRM_AUDIO_ENABLED=true` en el entorno de CONECTAMOS y desplegar. La API autenticada debe entregar `integration.canAudio=true` mientras el canal individual esté habilitado. El flag controla grabación/conversión; adjuntar un audio compatible ya utiliza el envío de adjuntos y no necesita FFmpeg.

Con un chat de prueba propio, asignado a un perfil vigente y dentro de la ventana de WhatsApp: grabar, escuchar, usar el audio y enviarlo. Comprobar nombre del asesor en el mensaje auxiliar, persistencia del audio y recepción/entrega en WhatsApp. Esta prueba requiere autorización de envío; el verificador nativo no la sustituye.

## Estado de validación de esta ampliación

En desarrollo, las pruebas de proceso y HTTP verifican los controles y errores mediante procesos inyectados. La comprobación de los codecs instalados se ejecuta en el contenedor de Railway.

## Grupos

Grupos usa transporte de subida independiente, persistencia privada de bytes, descarga autorizada y recuperación del intento. Las fotos llevan la firma en la descripción y los audios en un mensaje auxiliar previo. Esta operación queda pendiente de la habilitación de la cuenta oficial, el grupo real y su configuración propia de Meta.
