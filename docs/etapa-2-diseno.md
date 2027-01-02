# Etapa 2 — Diseño de Extendido (grabación + TinyASR) y prueba mínima

Fecha: 2027-01-01. Rama: `etapa-2-extendido`. Fase previa: todavía **no**
se integra el motor en Extendido ni cambia el comportamiento de Dictado o
Extendido. Este documento deja el diseño listo para aprobar.

## Cómo funciona Extendido hoy

En `src/hooks/useDictado.ts`:

- **En la APK (Capacitor):** Extendido usa el plugin
  `@capacitor-community/speech-recognition` en sesiones que se reinician
  tras cada pausa y va insertando texto. **No graba ni guarda audio**: si
  el reconocimiento falla o se cierra la app, no queda nada que reintentar.
  No hay pausa: el botón inicia o detiene.
- **En web:** Extendido graba con `MediaRecorder` (`getUserMedia`), guarda
  los trozos **en memoria** (`audioChunksRef`) y al detener manda el audio
  en base64 a `/api/audio/transcribe` (Gemini). En la APK esa ruta no
  existe (sin servidor), por eso en el teléfono no se usa.
- Plugins instalados: `@capacitor/core`, `@capacitor/filesystem`,
  `@capacitor/share` y `@capacitor-community/speech-recognition`.
  `AndroidManifest.xml` ya declara `RECORD_AUDIO` e `INTERNET`; no hay
  servicio en primer plano ni permisos de notificación/wake lock.
  `MainActivity` es el `BridgeActivity` estándar, sin código propio.
- La app ya guarda datos en `Directory.Documents` (carpetas de LemWriter)
  con `@capacitor/filesystem`, que sobreviven a cierres y reinstalaciones
  encima.

## Qué pide la etapa 2

Grabar y **guardar el audio en el teléfono mientras graba**, con iniciar,
pausar y detener; transcribir al detener con TinyASR sin internet; si la
transcripción falla, conservar el audio y permitir reintentar; el audio
solo se borra si Lem lo decide; comprobar grabación con pantalla apagada.

## Opciones reales para grabar en Android con Capacitor

### A. MediaRecorder del WebView (`getUserMedia`)

- Ya hay código web que lo usa; `MediaRecorder.pause()/resume()` existen en
  la API web.
- Problemas: en el WebView de Capacitor el permiso de micrófono depende de
  que el puente conceda `getUserMedia` (no está probado en esta app: la ruta
  nativa nunca lo ejercita); al apagar la pantalla o pasar la app a segundo
  plano, Android puede suspender el WebView y cortar la grabación; los
  trozos viven en memoria JS hasta detener, así que un cierre pierde el
  audio si no se vuelcan a disco por trozos (posible, pero frágil).
- Veredicto: sirve como respaldo web, **no** como base de Extendido en la APK.

### B. Plugin nativo de grabación de la comunidad

Candidatos vistos (sin verificar a fondo ni su licencia todavía):
`@capgo/capacitor-audio-recorder` (v9 para Capacitor 9, pausa/reanuda,
formato AAC «a prueba de cierres» en ADTS) y
`@independo/capacitor-voice-recorder` (v9, pausa/reanuda, eventos de
interrupción). Ambos usan `MediaRecorder` de Android por debajo.

- Ventajas: menos código propio, archivo en disco desde el inicio.
- Riesgos: dependencia externa nueva (licencia, mantenimiento, compatibilidad
  con Capacitor 9.2 y compileSdk 37 hay que comprobarla compilando);
  **ninguno pone la app en modo seguro en segundo plano por sí solo**: la
  pantalla apagada sigue necesitando servicio en primer plano propio.
- Veredicto: viable, pero añade un tercero para algo que Android ya da.

### C. Código nativo propio (plugin Capacitor local en Java/Kotlin) — recomendada

Un plugin local pequeño dentro de `android/` con:

- `MediaRecorder` de Android (AAC en contenedor M4A, o ADTS `.aac` para que
  el archivo siga legible hasta el último frame si la app muere), con
  `pause()`/`resume()` (API 24+; minSdk del proyecto es 26).
- **Servicio en primer plano tipo `microphone`** con notificación visible
  («Grabando sermón — LemWriter Local», con acciones pausar/detener). Es la
  vía que Android exige para seguir capturando micrófono con la pantalla
  apagada o la app en segundo plano. Permisos a declarar:
  `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE` (Android 14+,
  targetSdk 37) y `POST_NOTIFICATIONS` (Android 13+, en tiempo de ejecución);
  `RECORD_AUDIO` ya está. El servicio se arranca con la app en primer plano
  (al pulsar grabar), como exige Android 12+.
- Wake lock parcial solo si las pruebas en el teléfono muestran cortes; no
  por defecto (batería).
- Sin dependencias nuevas: solo Android SDK. El coste es mantener ~300-500
  líneas nativas y probarlas en el teléfono de Lem.

### Dónde guardar el audio

- Carpeta propia dentro de `Directory.Documents` (p. ej.
  `LemWriter/Grabaciones/`), coherente con el resto de la app y visible
  para Lem. Sobrevive a cierres y a instalar encima; solo se borra cuando
  Lem lo decide desde la interfaz.
- Cada grabación: archivo de audio + un pequeño JSON de metadatos (fecha,
  duración, proyecto/sección destino, estado: grabando/pausada/pendiente de
  transcribir/transcrita/error, texto si ya se transcribió). Al abrir la
  app, las grabaciones «pendientes» se ofrecen para transcribir o borrar.
- Ojo: `Documents` es accesible por otras apps con permiso de archivos; es
  el mismo criterio que ya usa la app para los proyectos. Si Lem prefiere
  privacidad, la alternativa es el almacenamiento interno de la app
  (`Directory.Data`), invisible pero se pierde al desinstalar.

### Transcripción al detener (TinyASR)

- El audio grabado (AAC/M4A) se decodifica a mono 16 kHz float [-1,1] y se
  procesa con `tinyasr_file_*` en un Web Worker, por trozos, con progreso
  (`tinyasr_file_position`) y cancelación. Idioma fijo `es` (sin tinylid).
- Si falla o se cancela: el audio y su JSON quedan como «pendiente» y se
  puede reintentar; el texto solo se inserta cuando la transcripción
  termina bien.
- Modelo: descarga bajo demanda la primera vez (~32 MiB el modelo +
  ~2 MiB VAD + ~0,9 MiB WASM) y caché en el teléfono, en vez de engordar
  cada APK. La regla de versiones de `models.json` (ignorar entradas con
  `version` mayor que la de la librería) se aplica al resolver descargas.

## Prueba mínima incluida en esta fase

Pantalla **«Prueba TinyASR»** (botón en la cabecera de LemWriter Local o
`#prueba-tinyasr`), claramente marcada como prueba y sin tocar Extendido:

- Descarga con progreso y caché (Cache Storage) el WASM de **un solo hilo**
  (`tinyasr-relaxed.wasm` si el WebView lo valida; si no, `tinyasr.wasm`;
  nunca las variantes `-mt`, que exigen `crossOriginIsolated`/
  SharedArrayBuffer, no garantizados en Capacitor), el modelo
  `en-es-it-pt` y Silero VAD (tinypar opcional) desde la fuente oficial,
  con el WASM fijado al commit revisado `82df8aa`.
- Los carga en un **Web Worker**, acepta un archivo de audio, lo decodifica
  a mono 16 kHz, lo envía en trozos de 5 s con progreso y cancelación
  (terminar el worker), y reporta: tiempos de descarga y carga, duración
  del audio, tiempo de proceso, factor tiempo-real, memoria del WASM,
  versión reportada por la librería, nº de palabras y cualquier fallo.
- Lógica pura (trozos, progreso, factor, unión de palabras, estados,
  resolución de modelo por versión) en `src/lib/tinyasrPrueba.ts` con
  pruebas unitarias que no necesitan el modelo real.

### Cómo probarla en la APK (audio de 30 minutos)

1. Construir la APK desde la rama `etapa-2-extendido` con el workflow
   «Construir APK LemWriter Local» eligiendo esa rama, e instalarla encima.
2. Abrir **PRUEBA TINYASR**, pulsar «Preparar» con Wi-Fi (descarga ~35 MiB
   la primera vez) y esperar «Listo».
3. Elegir un audio de ~30 minutos (un sermón grabado) y transcribir.
   Anotar el informe: proceso, factor tiempo-real, memoria y fallos, y
   revisar el texto (pausas, nombres, referencias bíblicas).
4. Repetir una segunda vez sin red (modo avión) para confirmar que la
   caché basta y que no necesita internet.

### Qué falta para dar la prueba por buena

- Ejecutarla en el teléfono de Lem (aquí no hay Android SDK ni se ejecutó
  el WASM): tiempo real y memoria en su dispositivo, y si el WebView
  acepta el build relaxed-SIMD o cae al base.
- Confirmar que la caché sobrevive a cerrar la app (Cache Storage en el
  origen de Capacitor) o pasar el modelo a `Directory.Data` con Filesystem.
- Decidir con esos números si el WASM de un hilo basta o si merece la pena
  el trabajo extra de multihilo (COOP/COEP en Capacitor no es trivial) o
  incluso la librería nativa Rust vía JNI.

## Riesgos y bloqueos conocidos

- **Pantalla apagada:** sin servicio en primer plano tipo micrófono, lo
  esperable es que Android corte la grabación; hay que comprobarlo en el
  teléfono con la opción C. Algunos fabricantes matan servicios igualmente
  (ahorro de batería): puede hacer falta pedir exclusión de optimización de
  batería, decisión de Lem.
- **Memoria:** el modelo ocupa ~120 MiB de RAM según TinyASR; sumado al
  WebView y a decodificar 30 min de audio, hay que vigilar cierres por
  memoria en teléfonos modestos. La prueba lo mide (memoria WASM).
- **Decodificar AAC/M4A a PCM** en el WebView (`decodeAudioData`) de un
  audio largo carga todo en memoria; si da problemas, la alternativa es
  decodificar en nativo por trozos.
- **Licencia:** ver `docs/etapa-2-licencias.md` (Apache-2.0, no GPL; el
  riesgo real es la RVG si se monetiza).

## Actualización 2027-01-02: prueba superada e integración

Lem ejecutó la prueba en su teléfono (APK-50) con un audio de 47 min 29 s:
proceso 7 min 32 s (6,3× tiempo real, 1 hilo), memoria WASM 110 MiB,
6.157 palabras, sin fallos; descarga inicial 7 min 06 s y carga del modelo
0,5 s. Con ese resultado aprobó integrar TinyASR en Extendido.

Integración realizada en esta rama:

- Plugin nativo propio `GrabadorExtendido` (Java, sin dependencias nuevas):
  MediaRecorder ADTS AAC mono 44,1 kHz ~64 kbps, iniciar/pausar/reanudar/
  detener, servicio en primer plano tipo `microphone` con notificación y
  acciones pausar/reanudar/detener. ADTS se eligió frente a M4A porque cada
  frame es independiente: si la app muere grabando, el audio sigue legible
  hasta el último frame (un M4A sin índice moov quedaría ilegible).
- Audio + metadatos JSON en `Documents/LemWriter/Grabaciones/` con estados
  grabando/pausada/pendiente/transcribiendo/transcrita/error. El audio solo
  se borra con borrado manual confirmado; nunca tras transcribir.
- Al detener se transcribe con TinyASR (worker de un solo hilo, trozos de
  5 s, progreso y cancelación). Si falla o se cancela, el audio queda
  pendiente/error y se puede reintentar desde la lista de grabaciones.
  El texto se inserta una sola vez (marca `insertada` en los metadatos).
- Modelo: descarga bajo demanda y guardado persistente en `Directory.Data`
  (`LemWriter/TinyASR/`), migrando sin redescargar lo que la pantalla de
  prueba ya bajó a Cache Storage. Sin internet tras la descarga.
- El botón «PRUEBA TINYASR» se retiró de la cabecera; la pantalla sigue
  accesible por la ruta oculta `#prueba-tinyasr` para diagnóstico.
- En web, Extendido sigue como antes (MediaRecorder + servidor); la
  grabación guardada con pausa es de la app Android.
- NOTICE.md gana la sección TinyASR (Apache-2.0, YODAS CC BY 3.0, Silero
  MIT) y la copia de la licencia en `docs/licencias/apache-2.0.txt`.

Pendiente de verificar en el teléfono (no hay SDK Android en el entorno de
desarrollo; compila GitHub Actions): grabación con pantalla apagada en el
dispositivo de Lem, decodificación ADTS AAC de una grabación larga en el
WebView, y que la notificación/pausa desde fuera de la app se refleja en la
interfaz.

Detalles añadidos en la misma rama (2027-01-02, tras pasar Lem las pruebas
en el teléfono; el segundo era su etapa 3 y pidió hacerlo aquí):

- «Volver a transcribir» en grabaciones ya transcritas: progreso y
  cancelación; si falla o se cancela se conserva el texto anterior; el
  texto nuevo se guarda con `insertada=false` y solo entra al editor con
  «Insertar texto», sin duplicar automáticamente.
- «Subir audio y transcribir» (MP3/M4A/WAV/OGG): el archivo se copia por
  trozos a `Documents/LemWriter/Grabaciones/` sin modificar el original,
  con metadatos (nombre original, fecha, duración, origen «subido»,
  contexto) y el mismo flujo de transcripción, reintento, volver a
  transcribir, insertar y borrado manual confirmado. Si el WebView no
  decodifica el contenedor, error claro y la copia queda archivada.
  Funciona también en web (TinyASR local + almacén del navegador).
