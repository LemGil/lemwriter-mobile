import { useRef, useState } from 'react'
import {
  ACTIVOS_PRUEBA,
  MUESTRAS_POR_SEGUNDO,
  NOMBRE_CACHE_PRUEBA,
  esGzip,
  factorTiempoReal,
  formatearDuracion,
  progresoDesdePosicion,
  rangosDeTrozos,
  reducirEstadoPrueba,
  unirPalabras,
  type EstadoPrueba,
  type PalabraTinyAsr,
} from '../lib/tinyasrPrueba'

// Pantalla de PRUEBA de la etapa 2: mide TinyASR (WASM, un solo hilo) dentro
// de la APK con un audio largo (meta: 30 min) antes de integrarlo en
// Extendido. No cambia Dictado ni Extendido. El WASM y el modelo se
// descargan bajo demanda (~35 MiB en total) y quedan en caché del teléfono;
// nada de eso va dentro del repo ni de la APK.

interface Informe {
  archivo?: string
  duracionAudioSeg?: number
  descargaSeg?: number
  cargaModeloSeg?: number
  procesoSeg?: number
  factor?: number | null
  memoriaWasmMiB?: number
  version?: number | null
  hilos?: number
  palabras?: number
  error?: string
}

async function descomprimir(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (!esGzip(new Uint8Array(buf, 0, Math.min(2, buf.byteLength)))) return buf
  const flujo = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(flujo).arrayBuffer()
}

async function descargarConCache(
  clave: string,
  url: string,
  alProgreso: (texto: string) => void,
): Promise<ArrayBuffer> {
  let cache: Cache | null = null
  try {
    cache = await caches.open(NOMBRE_CACHE_PRUEBA)
    const guardado = await cache.match(url)
    if (guardado) {
      alProgreso(`${clave}: desde caché`)
      return guardado.arrayBuffer()
    }
  } catch {
    cache = null // sin Cache API se descarga cada vez; la prueba sigue valiendo
  }
  const respuesta = await fetch(url)
  if (!respuesta.ok || !respuesta.body) throw new Error(`${clave}: HTTP ${respuesta.status}`)
  const total = Number(respuesta.headers.get('content-length')) || 0
  const lector = respuesta.body.getReader()
  const partes: Uint8Array[] = []
  let recibido = 0
  for (;;) {
    const { done, value } = await lector.read()
    if (done) break
    partes.push(value)
    recibido += value.length
    alProgreso(
      `${clave}: ${(recibido / 1048576).toFixed(1)}${total ? ` / ${(total / 1048576).toFixed(1)}` : ''} MiB`,
    )
  }
  const buf = await new Blob(partes as BlobPart[]).arrayBuffer()
  if (cache) {
    try {
      await cache.put(url, new Response(buf.slice(0)))
    } catch {
      // caché llena o no disponible: no bloquea la prueba
    }
  }
  return buf
}

export default function PruebaTinyAsr({ alSalir }: { alSalir: () => void }) {
  const [estado, setEstado] = useState<EstadoPrueba>('inactiva')
  const [detalle, setDetalle] = useState('Sin preparar. La primera vez descarga ~35 MiB (WASM + modelo es/it/pt + VAD).')
  const [progreso, setProgreso] = useState(0)
  const [texto, setTexto] = useState('')
  const [informe, setInforme] = useState<Informe>({})
  const workerRef = useRef<Worker | null>(null)
  const palabrasRef = useRef<PalabraTinyAsr[]>([])
  const esperaRef = useRef(new Map<string, { resolver: (m: any) => void; rechazar: (e: Error) => void }>())

  const despachar = (accion: Parameters<typeof reducirEstadoPrueba>[1]) =>
    setEstado((e) => reducirEstadoPrueba(e, accion))

  const esperar = (tipo: string) =>
    new Promise<any>((resolver, rechazar) => esperaRef.current.set(tipo, { resolver, rechazar }))

  const crearWorker = () => {
    const worker = new Worker(new URL('../workers/tinyasrPrueba.worker.ts', import.meta.url), {
      type: 'module',
    })
    worker.onmessage = (ev: MessageEvent) => {
      const m = ev.data
      if (m.tipo === 'palabras') {
        palabrasRef.current.push(...(m.palabras as PalabraTinyAsr[]))
        setTexto(unirPalabras(palabrasRef.current))
      } else if (m.tipo === 'progreso') {
        setProgreso(progresoDesdePosicion(m.posicionSegundos, m.totalSegundos))
        setInforme((i) => ({ ...i, memoriaWasmMiB: m.memoriaWasmBytes / 1048576 }))
      } else if (m.tipo === 'error') {
        esperaRef.current.forEach(({ rechazar }) => rechazar(new Error(m.texto)))
        esperaRef.current.clear()
        setInforme((i) => ({ ...i, error: m.texto }))
        despachar({ tipo: 'fallar' })
        setDetalle(`Error: ${m.texto}`)
      } else {
        const espera = esperaRef.current.get(m.tipo)
        if (espera) {
          esperaRef.current.delete(m.tipo)
          espera.resolver(m)
        }
      }
    }
    worker.onerror = (e) => {
      setInforme((i) => ({ ...i, error: e.message }))
      despachar({ tipo: 'fallar' })
      setDetalle(`Error del worker: ${e.message}`)
    }
    workerRef.current = worker
    return worker
  }

  const preparar = async () => {
    try {
      despachar({ tipo: 'descargar' })
      setInforme({})
      const t0 = performance.now()
      const porClave = new Map<string, ArrayBuffer>()
      for (const activo of ACTIVOS_PRUEBA) {
        try {
          porClave.set(activo.clave, await descargarConCache(activo.clave, activo.url, setDetalle))
        } catch (err) {
          if (!activo.opcional) throw err
          setDetalle(`${activo.clave} no disponible (opcional), sigo sin párrafos automáticos`)
        }
      }
      // WASM de un solo hilo: relaxed-SIMD si el WebView lo valida, si no el base.
      let wasm = porClave.get('tinyasr-relaxed.wasm')!
      if (!WebAssembly.validate(wasm)) wasm = porClave.get('tinyasr.wasm')!
      const vad = await descomprimir(porClave.get('silero_vad.onnx.gz')!)
      const paraCrudo = porClave.get('tinypar.tpar.gz')
      const para = paraCrudo ? await descomprimir(paraCrudo) : null
      const modelo = await descomprimir(porClave.get('en-es-it-pt.tzf.gz')!)
      const descargaSeg = (performance.now() - t0) / 1000

      despachar({ tipo: 'cargar' })
      setDetalle('Cargando el modelo en el worker…')
      const worker = crearWorker()
      const listoP = esperar('listo')
      worker.postMessage({ tipo: 'init', wasm, vad, para }, [wasm, vad, ...(para ? [para] : [])])
      const listo = await listoP
      const cargadoP = esperar('modelo-cargado')
      worker.postMessage({ tipo: 'modelo', buf: modelo }, [modelo])
      const cargado = await cargadoP
      setInforme({
        descargaSeg,
        cargaModeloSeg: cargado.ms / 1000,
        version: listo.version,
        hilos: listo.hilos,
        memoriaWasmMiB: cargado.memoriaWasmBytes / 1048576,
      })
      despachar({ tipo: 'lista' })
      setDetalle('Listo. Elige un audio (ideal: 30 minutos de sermón) y pulsa transcribir.')
    } catch (err) {
      setInforme((i) => ({ ...i, error: String(err) }))
      despachar({ tipo: 'fallar' })
      setDetalle(`Error preparando la prueba: ${String(err)}`)
    }
  }

  const transcribir = async (archivo: File) => {
    const worker = workerRef.current
    if (!worker) return
    try {
      despachar({ tipo: 'transcribir' })
      setProgreso(0)
      setTexto('')
      palabrasRef.current = []
      setDetalle(`Decodificando ${archivo.name} a mono 16 kHz…`)
      const ctx = new AudioContext()
      const decodificado = await ctx.decodeAudioData(await archivo.arrayBuffer())
      await ctx.close()
      const fuera = new OfflineAudioContext(1, Math.ceil(decodificado.duration * MUESTRAS_POR_SEGUNDO), MUESTRAS_POR_SEGUNDO)
      const fuente = fuera.createBufferSource()
      fuente.buffer = decodificado
      fuente.connect(fuera.destination)
      fuente.start()
      const pcm = (await fuera.startRendering()).getChannelData(0).slice()
      const duracionAudioSeg = pcm.length / MUESTRAS_POR_SEGUNDO
      setInforme((i) => ({ ...i, archivo: archivo.name, duracionAudioSeg, error: undefined }))

      const iniciadoP = esperar('iniciado')
      worker.postMessage({ tipo: 'iniciar', lang: 'es', totalSegundos: duracionAudioSeg })
      await iniciadoP
      const t0 = performance.now()
      for (const rango of rangosDeTrozos(pcm.length)) {
        const trozo = pcm.slice(rango.inicio, rango.fin)
        const listoP = esperar('trozo-listo')
        worker.postMessage({ tipo: 'trozo', indice: rango.indice, muestras: trozo.buffer }, [trozo.buffer])
        await listoP
        setDetalle(`Transcribiendo… trozo ${rango.indice + 1}/${rango.total}`)
      }
      const terminadoP = esperar('terminado')
      worker.postMessage({ tipo: 'terminar' })
      const terminado = await terminadoP
      const procesoSeg = (performance.now() - t0) / 1000
      setProgreso(1)
      setInforme((i) => ({
        ...i,
        procesoSeg,
        factor: factorTiempoReal(procesoSeg, duracionAudioSeg),
        memoriaWasmMiB: terminado.memoriaWasmBytes / 1048576,
        palabras: palabrasRef.current.length,
      }))
      despachar({ tipo: 'terminar' })
      setDetalle('Transcripción de prueba terminada.')
    } catch (err) {
      if (estado !== 'cancelada') {
        setInforme((i) => ({ ...i, error: String(err) }))
        despachar({ tipo: 'fallar' })
        setDetalle(`Error transcribiendo: ${String(err)}`)
      }
    }
  }

  const cancelar = () => {
    // Las llamadas del WASM bloquean: terminar el worker es la cancelación fiable.
    workerRef.current?.terminate()
    workerRef.current = null
    esperaRef.current.clear()
    despachar({ tipo: 'cancelar' })
    setDetalle('Cancelado. El worker se cerró; pulsa «Preparar» para volver a cargar el modelo.')
  }

  const ocupado = estado === 'descargando' || estado === 'cargando' || estado === 'transcribiendo'

  return (
    <div style={{ minHeight: '100dvh', background: '#10242F', color: '#E8EEF1', padding: '18px', fontFamily: 'Inter, sans-serif' }}>
      <button onClick={alSalir} style={{ background: 'none', border: '1px solid #C9A24A', color: '#DFBE72', borderRadius: 8, padding: '6px 12px', cursor: 'pointer' }}>
        ← Volver
      </button>
      <h1 style={{ fontFamily: "'Cinzel', serif", color: '#C9A24A', fontSize: 20 }}>Prueba TinyASR (etapa 2)</h1>
      <p style={{ color: '#B9C6CC', fontSize: 14, lineHeight: 1.5 }}>
        Pantalla de prueba, no es Extendido todavía. Mide el motor en este teléfono con un audio largo
        (meta: 30 minutos): tiempo total, factor tiempo-real, memoria del WASM y fallos. Todo corre en
        el teléfono, en un solo hilo; el audio no sale del dispositivo. La primera vez descarga el
        modelo (~35 MiB) y queda en caché.
      </p>
      <p aria-live="polite" style={{ fontSize: 14 }}>{detalle}</p>
      {estado === 'transcribiendo' && (
        <progress value={progreso} max={1} style={{ width: '100%' }} aria-label="Progreso de transcripción" />
      )}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '14px 0' }}>
        <button onClick={preparar} disabled={ocupado} style={{ padding: '10px 16px', borderRadius: 8, border: '1px solid #C9A24A', background: '#1E3D4F', color: '#DFBE72', cursor: 'pointer' }}>
          Preparar (descargar y cargar modelo)
        </button>
        <label style={{ padding: '10px 16px', borderRadius: 8, border: '1px solid #C9A24A', background: '#1E3D4F', color: '#DFBE72', cursor: estado === 'lista' || estado === 'terminada' ? 'pointer' : 'not-allowed', opacity: estado === 'lista' || estado === 'terminada' ? 1 : 0.5 }}>
          Elegir audio y transcribir
          <input
            type="file"
            accept="audio/*"
            hidden
            disabled={!(estado === 'lista' || estado === 'terminada')}
            onChange={(e) => e.target.files?.[0] && transcribir(e.target.files[0])}
          />
        </label>
        {ocupado && (
          <button onClick={cancelar} style={{ padding: '10px 16px', borderRadius: 8, border: '1px solid #FF8588', background: '#3A1E24', color: '#FFB3B5', cursor: 'pointer' }}>
            Cancelar
          </button>
        )}
      </div>
      <section aria-label="Informe de la prueba" style={{ background: '#173646', borderRadius: 10, padding: 14, fontSize: 14, lineHeight: 1.7 }}>
        <strong>Informe</strong>
        <div>Estado: {estado}</div>
        {informe.version !== undefined && <div>Versión TinyASR: {informe.version ?? 'no reportada'} · hilos: {informe.hilos}</div>}
        {informe.descargaSeg !== undefined && <div>Descarga + descompresión: {formatearDuracion(informe.descargaSeg)}</div>}
        {informe.cargaModeloSeg !== undefined && <div>Carga del modelo: {formatearDuracion(informe.cargaModeloSeg)}</div>}
        {informe.archivo && <div>Audio: {informe.archivo} · {formatearDuracion(informe.duracionAudioSeg ?? 0)}</div>}
        {informe.procesoSeg !== undefined && (
          <div>
            Proceso: {formatearDuracion(informe.procesoSeg)}
            {informe.factor ? ` · ${(1 / informe.factor).toFixed(1)}× tiempo real (factor ${informe.factor.toFixed(3)})` : ''}
          </div>
        )}
        {informe.memoriaWasmMiB !== undefined && <div>Memoria WASM: {informe.memoriaWasmMiB.toFixed(0)} MiB</div>}
        {informe.palabras !== undefined && <div>Palabras: {informe.palabras}</div>}
        {informe.error && <div style={{ color: '#FFB3B5' }}>Fallo: {informe.error}</div>}
      </section>
      {texto && (
        <section aria-label="Texto transcrito" style={{ marginTop: 14, background: '#0C1C26', borderRadius: 10, padding: 14, whiteSpace: 'pre-wrap', fontSize: 15, lineHeight: 1.6 }}>
          {texto}
        </section>
      )}
    </div>
  )
}
