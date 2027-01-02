# NOTICE — Créditos y licencias de terceros

LemWriter Mobile incluye textos y datos de terceros. El código propio se
distribuye bajo la licencia indicada en `LICENSE`; los contenidos siguientes
conservan sus licencias originales.

## Textos bíblicos incluidos (`src/biblia/datos/`)

| Carpeta | Texto | Licencia | Atribución |
|---|---|---|---|
| `rv1909/` | Reina-Valera 1909 (eBible.org `spaRV1909`) | Dominio público | eBible.org |
| `vbl/` | Versión Biblia Libre (eBible.org `spavbl`) | CC BY-SA 4.0 | eBible.org / Free Bible Ministry |
| `rvg/` | Reina-Valera Gómez 2010 (eBible.org `sparvg`) | CC BY-NC-ND 4.0 — © 2004, 2010, 2023 Dr. Humberto Gómez Caballero; uso no comercial, sin modificar el texto | Dr. Humberto Gómez Caballero vía eBible.org |
| `blt/` | Biblia Latinoamericana Textual, «Palabra de Dios para ti» (eBible.org `spapddpt`) | CC BY-SA 4.0 — © 2020 Asociación Bíblica Latinoamericana | Asociación Bíblica Latinoamericana, redistribuido con atribución |

> Nota sobre la RVG: su licencia (CC BY-NC-ND) exige uso no comercial y no
> admite obras derivadas. Si LemWriter se monetiza o se modifica el texto,
> hay que sustituir esta versión o pedir permiso al titular.

## Concordancia Strong (`src/biblia/datos/strong/`)

- **Diccionario hebreo/griego en español** (`diccionario-es.json`):
  Sociedades Bíblicas Unidas, diccionarios de hebreo bíblico y griego del
  NT en español — **CC BY-SA 4.0**.
- **Transliteración y definición en inglés de respaldo**: Open Scriptures —
  **CC BY-SA**.
- **Alineación palabra → Strong** (`rvg-palabras.json`): generada del USFM
  de la RVG (eBible `sparvg`) con el script `construir-strong.py`.

## Reconocimiento de voz (TinyASR)

El modo Extendido transcribe en el propio teléfono con TinyASR. El motor
(WebAssembly) y el modelo se descargan bajo demanda la primera vez que se
usa y quedan guardados en el teléfono; no viajan dentro de la APK.

- **TinyASR** (código y build WebAssembly `tinyasr.wasm` /
  `tinyasr-relaxed.wasm`, fijado al commit
  `82df8aaa266baacd80f54f80459028dd24e55b31` de
  <https://github.com/dkaraush/tinyasr>) y **modelo `en-es-it-pt`**
  (español/italiano/portugués, versión 10, desde
  <https://huggingface.co/TelegramMessenger/TinyASR>): **Apache License
  2.0**. Copia completa de la licencia en `docs/licencias/apache-2.0.txt`.
- **tinypar** (división en párrafos, opcional): parte de TinyASR,
  **Apache License 2.0**.
- **Silero VAD** (`silero_vad.onnx`, detección de voz): **MIT**, © Silero
  Team. Se conserva su aviso de copyright y licencia.
- **Datos de entrenamiento:** los modelos de TinyASR se entrenaron
  principalmente con **YODAS v3** (ESPnet, **CC BY 3.0**), un corpus de
  audio de YouTube con licencias Creative Commons; atribución según la
  tarjeta del conjunto de datos.

## Dependencias de software

Las dependencias se listan en `package.json` y se instalan desde npm;
cada una conserva su propia licencia (MIT/Apache-2.0/BSD en su mayoría).
Para el detalle completo: `npm run` no incluido — consulta
<https://www.npmjs.com/package/<nombre>> por paquete o el campo `license`
de cada entrada en `package-lock.json`.
