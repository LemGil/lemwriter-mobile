# Etapa 2 — Revisión de licencias (antes de integrar TinyASR)

Fecha de verificación: 2027-01-01. Rama: `etapa-2-extendido`.
Esto **no es asesoría legal definitiva**: es el resumen de lo verificado en
las fuentes oficiales para que Lem decida con la información clara.

## Hallazgo principal: no es GPL, es Apache-2.0

Lem creía que TinyASR era GPL v3 o posterior. Verificado hoy en las dos
fuentes oficiales, **es Apache License 2.0**:

- GitHub `dkaraush/tinyasr` (commit `82df8aa`): el repositorio declara
  Apache-2.0 y el README dice, en su sección License, que tinyasr,
  **incluidos los archivos de modelo en `models/`**, está bajo Apache 2.0.
- Hugging Face `TelegramMessenger/TinyASR`: la tarjeta del modelo dice lo
  mismo para los modelos cuantizados y los checkpoints float32.

Consecuencia práctica: **no hay obligación de publicar el código fuente de
la app** ni de relicenciar LemWriter por usar TinyASR. Apache-2.0 permite
uso comercial, modificación y distribución, con estas condiciones:

1. Incluir una copia de la licencia Apache-2.0.
2. Conservar los avisos de copyright y atribución existentes.
3. Marcar los archivos que se modifiquen (si se modifica el código de
   TinyASR; si solo se usa tal cual, no aplica).
4. Incluir el contenido de un archivo `NOTICE` del proyecto original si lo
   hubiera (en el commit revisado no se vio un NOTICE propio de TinyASR;
   hay que re-verificarlo al fijar la versión que se integre).

Aviso de cautela: circulan resúmenes de terceros que todavía dicen
«GPL-3.0» (probablemente de una etapa anterior del proyecto o de una
lectura equivocada). Por eso la integración debe **fijar un commit concreto**
y guardar copia de la licencia de ese commit. Si el proyecto cambiara de
licencia en el futuro, la copia ya obtenida bajo Apache-2.0 conserva esos
términos para esa versión.

## Componentes y sus licencias

| Pieza | Licencia verificada | Qué exige |
|---|---|---|
| TinyASR (código Rust/C API y build WebAssembly `tinyasr.wasm`) | Apache-2.0 | Copia de la licencia + avisos |
| Modelo `en-es-it-pt.tzf.gz` (es/it/pt, versión 10) | Apache-2.0 | Copia de la licencia + avisos |
| Datos de entrenamiento: YODAS v3 (ESPnet) | CC BY 3.0 | Atribución (el README de TinyASR ya atribuye; conviene repetirla en NOTICE.md) |
| Silero VAD (`silero_vad.onnx`) | MIT | Aviso de copyright y licencia |
| tinypar (párrafos, opcional) | Parte de TinyASR, Apache-2.0 | Copia de la licencia + avisos |
| tinylid (detección de idioma; no se usará: el idioma será «es» fijo) | Parte de TinyASR, Apache-2.0 | Solo si algún día se usa |

## Compatibilidad con lo que ya trae LemWriter

Hay que separar **código** de **contenidos**, porque se licencian aparte:

- **Código propio (MIT, LemGil):** Apache-2.0 y MIT son compatibles. El
  código propio puede seguir MIT; la parte de TinyASR conserva Apache-2.0 y
  sus avisos. No hay que cambiar `LICENSE`.
- **Dependencias npm actuales** (Capacitor, React, Tiptap, etc., MIT/
  Apache-2.0/BSD en su mayoría según `NOTICE.md`): sin conflicto conocido
  con Apache-2.0. Si en la fase de grabación se añade un plugin nuevo
  (p. ej. de grabación de audio), hay que revisar su licencia antes de
  añadirlo; los candidatos vistos son de código abierto, pero no se ha
  verificado ninguno todavía porque aún no se eligió.
- **Contenidos bíblicos CC BY-SA** (VBL, BLT y Strong): ShareAlike obliga a
  licenciar igual las **obras derivadas de esos textos**. Usar TinyASR no
  convierte la app en obra derivada de la Biblia ni al revés: son piezas
  separadas que viajan en el mismo paquete. La obligación sigue siendo la
  de hoy: atribución y, si alguien redistribuye esos textos modificados,
  hacerlo bajo CC BY-SA.
- **RVG CC BY-NC-ND 4.0** (no comercial, sin obras derivadas): este sigue
  siendo **el riesgo principal, y no tiene que ver con TinyASR**. Si
  LemWriter se monetiza (venta, suscripción, publicidad, donaciones
  ligadas a la app…), incluir la RVG puede incumplir el «no comercial».
  Tampoco se puede modificar su texto (ND). TinyASR no agrava ni arregla
  esto; pero si la etapa 2 acerca la app a publicarse en tiendas, este
  punto hay que resolverlo antes: sustituir la RVG, pedir permiso escrito
  al titular (Dr. Humberto Gómez Caballero vía eBible.org) o mantener la
  app estrictamente no comercial.

## Qué hay que añadir a NOTICE.md al integrar (no antes)

Cuando Lem apruebe integrar el motor en Extendido, `NOTICE.md` debe ganar
una sección «Reconocimiento de voz (TinyASR)» con:

- TinyASR y modelo `en-es-it-pt`: Apache-2.0, con enlace al repositorio y
  al commit fijado, y copia de la licencia Apache-2.0 en el repo
  (p. ej. `docs/licencias/apache-2.0.txt`) o incluida en la app.
- Silero VAD: MIT, con su aviso.
- Atribución de datos: «Modelos entrenados principalmente con YODAS v3
  (ESPnet, CC BY 3.0)».
- Si el modelo se descarga bajo demanda en vez de ir en la APK, el aviso
  debe estar igualmente en la app (pantalla de créditos/licencias), porque
  la app es quien lo distribuye al teléfono.

En esta fase previa **no** se ha tocado `NOTICE.md`: la pantalla de prueba
descarga el WASM y el modelo desde la fuente oficial solo para medir, y
todavía no forma parte de Extendido.

## Decisiones que debe tomar Lem

1. ¿Apruebas integrar TinyASR bajo Apache-2.0 con los avisos anteriores?
2. ¿La app seguirá siendo no comercial, o se planea monetizar/publicar en
   tiendas? De eso depende qué hacer con la RVG (sustituir, pedir permiso
   o seguir como está).
3. ¿El modelo va dentro de la APK (+~32 MiB) o se descarga la primera vez
   que se use Extendido y queda en caché? (La prueba usa descarga con
   caché; ver `docs/etapa-2-diseno.md`.)
