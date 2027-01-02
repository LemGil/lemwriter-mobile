// Cliente TinyASR para Extendido (etapa 2): descarga bajo demanda con
// caché persistente, carga en Web Worker (un solo hilo) y transcripción
// por trozos con progreso y cancelación. Sin internet tras la descarga.
// En la APK los activos se guardan en Directory.Data (almacenamiento
// interno persistente, sobrevive a cerrar la app); si la pantalla de
// prueba ya los bajó a Cache Storage, se migran sin volver a descargar.
import { Capacitor } from '@capacitor/core'
import {
  ACTIVOS_PRUEBA,
  MUESTRAS_POR_SEGUNDO,
  NOMBRE_CACHE_PRUEBA,
  esGzip,
  progresoDesdePosicion,
  rangosDeTrozos,
  unirPalabras,
  type ActivoTinyAsr,
  type PalabraTinyAsr,
} from './tinyasrPrueba'
import { base64ABuffer, bufferABase64 } from './grabaciones'

const CARPETA_MODELO = 'LemWriter/TinyASR'

export interface ProgresoTinyAsr {
  fase: 'descargando' | 'cargando' | 'decodificando' | 'transcribiendo'
  detalle: string
  /** 0..1 cuando se conoce; null si es indeterminado. */
  fraccion: number | null
}

export class TranscripcionCancelada extends Error {
  constructor() {
    super('Transcripción cancelada')
    this.name = 'TranscripcionCancelada'
  }
}

async function descomprimir(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (!esGzip(new Uint8Array(buf, 0, Math.min(2, buf.byteLength)))) return buf
  const flujo = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(flujo).arrayBuffer()
}

// ── Almacén persistente de activos ──────────────────────────────────────────

async function leerDeData(clave: string): Promise<ArrayBuffer | null> {
  try {
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    const { data } = await Filesystem.readFile({ path: `${CARPETA_MODELO}/${clave}`, directory: Directory.Data })
    return typeof data === 'string' ? base64ABuffer(data) : (data as Blob).arrayBuffer()
  } catch {
    return null
  }
}

async function guardarEnData(clave: string, buf: ArrayBuffer): Promise<void> {
  const { Filesystem, Directory } = await import('@capacitor/filesystem')
  try {
    await Filesystem.mkdir({ path: CARPETA_MODELO, directory: Directory.Data, recursive: true })
  } catch {
    // Ya existe.
  }
  await Filesystem.writeFile({
    path: `${CARPETA_MODELO}/${clave}`,
    data: bufferABase64(buf),
    directory: Directory.Data,
    recursive: true,
  })
}

async function leerDeCacheWeb(url: string): Promise<ArrayBuffer | null> {
  try {
    const cache = await caches.open(NOMBRE_CACHE_PRUEBA)
    const guardado = await cache.match(url)
    return guardado ? guardado.arrayBuffer() : null
  } catch {
    return null
  }
}

async function guardarEnCacheWeb(url: string, buf: ArrayBuffer): Promise<void> {
  try {
    const cache = await caches.open(NOMBRE_CACHE_PRUEBA)
    await cache.put(url, new Response(buf.slice(0)))
  } catch {
    // Sin caché web se descargará de nuevo la próxima vez.
  }
}

async function descargar(
  activo: ActivoTinyAsr,
  alProgreso: (p: ProgresoTinyAsr) => void,
  senal?: AbortSignal,
): Promise<ArrayBuffer> {
  const respuesta = await fetch(activo.url, { signal: senal })
  if (!respuesta.ok || !respuesta.body) throw new Error(`Descarga de ${activo.clave}: HTTP ${respuesta.status}`)
  const total = Number(respuesta.headers.get('content-length')) || 0
  const lector = respuesta.body.getReader()
  const partes: Uint8Array[] = []
  let recibido = 0
  for (;;) {
    if (senal?.aborted) throw new TranscripcionCancelada()
    const { done, value } = await lector.read()
    if (done) break
    partes.push(value)
    recibido += value.length
    alProgreso({
      fase: 'descargando',
      detalle: `Descargando ${activo.clave}: ${(recibido / 1048576).toFixed(1)}${total ? ` / ${(total / 1048576).toFixed(1)}` : ''} MiB`,
      fraccion: total ? recibido / total : null,
    })
  }
  return new Blob(partes as BlobPart[]).arrayBuffer()
}

/**
 * Obtiene un activo: primero del almacén persistente, luego de la caché de
 * la prueba (migrándolo), y solo si no está, descargándolo.
 */
async function obtenerActivo(
  activo: ActivoTinyAsr,
  alProgreso: (p: ProgresoTinyAsr) => void,
  senal?: AbortSignal,
): Promise<ArrayBuffer> {
  const nativo = Capacitor.isNativePlatform()
  if (nativo) {
    const deData = await leerDeData(activo.clave)
    if (deData) return deData
  }
  const deCache = await leerDeCacheWeb(activo.url)
  if (deCache) {
    if (nativo) {
      alProgreso({ fase: 'descargando', detalle: `Guardando ${activo.clave} en el teléfono…`, fraccion: null })
      await guardarEnData(activo.clave, deCache)
    }
    return deCache
  }
  alProgreso({
    fase: 'descargando',
    detalle: `Descargando ${activo.clave} (~${activo.mibAprox} MiB, solo la primera vez)…`,
    fraccion: 0,
  })
  const buf = await descargar(activo, alProgreso, senal)
  if (nativo) await guardarEnData(activo.clave, buf)
  else await guardarEnCacheWeb(activo.url, buf)
  return buf
}

// ── Decodificación a mono 16 kHz ────────────────────────────────────────────

export async function decodificarAMono16k(audio: ArrayBuffer): Promise<Float32Array> {
  const ctx = new AudioContext()
  let decodificado: AudioBuffer
  try {
    decodificado = await ctx.decodeAudioData(audio)
  } finally {
    await ctx.close().catch(() => {})
  }
  const fuera = new OfflineAudioContext(
    1,
    Math.max(1, Math.ceil(decodificado.duration * MUESTRAS_POR_SEGUNDO)),
    MUESTRAS_POR_SEGUNDO,
  )
  const fuente = fuera.createBufferSource()
  fuente.buffer = decodificado
  fuente.connect(fuera.destination)
  fuente.start()
  return (await fuera.startRendering()).getChannelData(0).slice()
}

// ── Worker ──────────────────────────────────────────────────────────────────

interface Espera {
  resolver: (m: any) => void
  rechazar: (e: Error) => void
}

export interface ResultadoTranscripcion {
  texto: string
  palabras: number
  segundosProceso: number
  memoriaWasmMiB: number
}

/**
 * Transcribe PCM mono 16 kHz con TinyASR en un worker nuevo.
 * Cancelar = abortar la señal: se termina el worker (las llamadas WASM
 * bloquean) y se rechaza con TranscripcionCancelada. El audio guardado
 * no se toca aquí; quien llama decide conservarlo para reintentar.
 */
export async function transcribirConTinyAsr(
  pcm: Float32Array,
  opciones: {
    alProgreso?: (p: ProgresoTinyAsr) => void
    senal?: AbortSignal
    /** Factoría del worker, inyectable para pruebas. */
    crearWorker?: () => Worker
  } = {},
): Promise<ResultadoTranscripcion> {
  const alProgreso = opciones.alProgreso ?? (() => {})
  const senal = opciones.senal
  const lanzarSiCancelado = () => {
    if (senal?.aborted) throw new TranscripcionCancelada()
  }

  const porClave = new Map<string, ArrayBuffer>()
  for (const activo of ACTIVOS_PRUEBA) {
    lanzarSiCancelado()
    try {
      porClave.set(activo.clave, await obtenerActivo(activo, alProgreso, senal))
    } catch (err) {
      if (err instanceof TranscripcionCancelada || !activo.opcional) throw err
      // tinypar es opcional: sin él no hay párrafos automáticos.
    }
  }
  lanzarSiCancelado()

  let wasm = porClave.get('tinyasr-relaxed.wasm')!
  if (!WebAssembly.validate(wasm)) wasm = porClave.get('tinyasr.wasm')!
  const vad = await descomprimir(porClave.get('silero_vad.onnx.gz')!)
  const paraCrudo = porClave.get('tinypar.tpar.gz')
  const para = paraCrudo ? await descomprimir(paraCrudo) : null
  const modelo = await descomprimir(porClave.get('en-es-it-pt.tzf.gz')!)
  lanzarSiCancelado()

  alProgreso({ fase: 'cargando', detalle: 'Cargando el modelo de reconocimiento…', fraccion: null })

  const worker =
    opciones.crearWorker?.() ??
    new Worker(new URL('../workers/tinyasr.worker.ts', import.meta.url), { type: 'module' })
  const palabras: PalabraTinyAsr[] = []
  const esperas = new Map<string, Espera>()
  let memoriaWasmMiB = 0

  const esperar = (tipo: string) =>
    new Promise<any>((resolver, rechazar) => esperas.set(tipo, { resolver, rechazar }))

  worker.onmessage = (ev: MessageEvent) => {
    const m = ev.data
    if (m.tipo === 'palabras') {
      palabras.push(...(m.palabras as PalabraTinyAsr[]))
    } else if (m.tipo === 'progreso') {
      memoriaWasmMiB = m.memoriaWasmBytes / 1048576
      alProgreso({
        fase: 'transcribiendo',
        detalle: 'Transcribiendo en el teléfono…',
        fraccion: progresoDesdePosicion(m.posicionSegundos, m.totalSegundos),
      })
    } else if (m.tipo === 'error') {
      esperas.forEach(({ rechazar }) => rechazar(new Error(m.texto)))
      esperas.clear()
    } else {
      const espera = esperas.get(m.tipo)
      if (espera) {
        esperas.delete(m.tipo)
        espera.resolver(m)
      }
    }
  }
  worker.onerror = (e) => {
    esperas.forEach(({ rechazar }) => rechazar(new Error(e.message || 'Error del worker de TinyASR')))
    esperas.clear()
  }

  const alAbortar = () => {
    worker.terminate()
    esperas.forEach(({ rechazar }) => rechazar(new TranscripcionCancelada()))
    esperas.clear()
  }
  senal?.addEventListener('abort', alAbortar, { once: true })

  try {
    const listoP = esperar('listo')
    worker.postMessage({ tipo: 'init', wasm, vad, para }, [wasm, vad, ...(para ? [para] : [])])
    await listoP
    lanzarSiCancelado()
    const cargadoP = esperar('modelo-cargado')
    worker.postMessage({ tipo: 'modelo', buf: modelo }, [modelo])
    await cargadoP
    lanzarSiCancelado()

    const duracionSeg = pcm.length / MUESTRAS_POR_SEGUNDO
    const iniciadoP = esperar('iniciado')
    worker.postMessage({ tipo: 'iniciar', lang: 'es', totalSegundos: duracionSeg })
    await iniciadoP

    const t0 = performance.now()
    for (const rango of rangosDeTrozos(pcm.length)) {
      lanzarSiCancelado()
      const trozo = pcm.slice(rango.inicio, rango.fin)
      const listoTrozoP = esperar('trozo-listo')
      worker.postMessage({ tipo: 'trozo', indice: rango.indice, muestras: trozo.buffer }, [trozo.buffer])
      await listoTrozoP
    }
    const terminadoP = esperar('terminado')
    worker.postMessage({ tipo: 'terminar' })
    const terminado = await terminadoP
    memoriaWasmMiB = terminado.memoriaWasmBytes / 1048576
    alProgreso({ fase: 'transcribiendo', detalle: 'Transcripción terminada.', fraccion: 1 })
    return {
      texto: unirPalabras(palabras),
      palabras: palabras.length,
      segundosProceso: (performance.now() - t0) / 1000,
      memoriaWasmMiB,
    }
  } finally {
    senal?.removeEventListener('abort', alAbortar)
    worker.terminate()
  }
}
