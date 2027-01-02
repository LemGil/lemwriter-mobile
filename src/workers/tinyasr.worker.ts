// Worker de la prueba mínima de TinyASR (etapa 2, fase previa).
// Un solo hilo a propósito: no se asume crossOriginIsolated/SharedArrayBuffer
// en el WebView de Capacitor, así que solo se usa tinyasr.wasm /
// tinyasr-relaxed.wasm (nunca las variantes -mt). La API sigue el demo
// oficial web/ de dkaraush/tinyasr: env.now como único import, tinyasr_load,
// tinyasr_file_new/push/next/finish/position/lang/free.
// Protocolo: init -> modelo -> iniciar -> trozo* (con acuse) -> terminar.
// Cancelar lo hace la pantalla terminando el worker (las llamadas bloquean).

interface ExportacionesTinyAsr {
  memory: WebAssembly.Memory
  tinyasr_alloc(n: number): number
  tinyasr_dealloc(p: number, n: number): void
  tinyasr_load(modelo: number, nModelo: number, vad: number, nVad: number, err: number, nErr: number): number
  tinyasr_set_para(modelo: number, para: number, nPara: number, err: number, nErr: number): number
  tinyasr_file_new(modelo: number, lang: number, beam: number, err: number, nErr: number): number
  tinyasr_file_push(f: number, pcm: number, n: number): void
  tinyasr_file_next(f: number): number
  tinyasr_file_finish(f: number): void
  tinyasr_file_position(f: number): number
  tinyasr_file_lang(f: number): number
  tinyasr_file_free(f: number): void
  tinyasr_version?: () => number
}

let x: ExportacionesTinyAsr | null = null
let modelo = 0
let archivo = 0
let vad: Uint8Array | null = null
let para: Uint8Array | null = null
let totalSegundos = 0
let inicioProceso = 0

const BEAM = 1 // voraz, como el demo web (beam 4 es ~20% más lento en wasm)

function memoria(): Uint8Array {
  return new Uint8Array(x!.memory.buffer)
}

function leerCadena(p: number): string | null {
  if (!p) return null
  const m = memoria()
  let fin = p
  while (m[fin]) fin++
  return new TextDecoder().decode(m.slice(p, fin))
}

function poner(bytes: Uint8Array): [number, number] {
  const p = x!.tinyasr_alloc(bytes.length)
  memoria().set(bytes, p)
  return [p, bytes.length]
}

function conPcm(muestras: Float32Array, f: (p: number) => void): void {
  const p = x!.tinyasr_alloc(muestras.length * 4)
  new Float32Array(x!.memory.buffer, p, muestras.length).set(muestras)
  try {
    f(p)
  } finally {
    x!.tinyasr_dealloc(p, muestras.length * 4)
  }
}

function drenar(): void {
  for (let r = x!.tinyasr_file_next(archivo); r; r = x!.tinyasr_file_next(archivo)) {
    const palabras = JSON.parse(leerCadena(r) ?? '[]')
    postMessage({ tipo: 'palabras', palabras })
  }
  postMessage({
    tipo: 'progreso',
    posicionSegundos: x!.tinyasr_file_position(archivo),
    totalSegundos,
    memoriaWasmBytes: x!.memory.buffer.byteLength,
  })
}

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data
  try {
    if (m.tipo === 'init') {
      vad = new Uint8Array(m.vad)
      para = m.para ? new Uint8Array(m.para) : null
      const instancia = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), {
        env: { now: () => performance.now() / 1000 },
      })
      x = instancia.exports as unknown as ExportacionesTinyAsr
      postMessage({
        tipo: 'listo',
        hilos: 1,
        version: typeof x.tinyasr_version === 'function' ? x.tinyasr_version() : null,
        memoriaWasmBytes: x.memory.buffer.byteLength,
      })
    } else if (m.tipo === 'modelo') {
      const t = performance.now()
      const a = poner(new Uint8Array(m.buf))
      const v = poner(vad!)
      const err = x!.tinyasr_alloc(256)
      modelo = x!.tinyasr_load(a[0], a[1], v[0], v[1], err, 256)
      x!.tinyasr_dealloc(a[0], a[1])
      x!.tinyasr_dealloc(v[0], v[1])
      const mensaje = leerCadena(err)
      x!.tinyasr_dealloc(err, 256)
      if (!modelo) throw new Error(mensaje || 'No se pudo cargar el modelo')
      if (para) {
        const pb = poner(para)
        const pe = x!.tinyasr_alloc(256)
        x!.tinyasr_set_para(modelo, pb[0], pb[1], pe, 256)
        x!.tinyasr_dealloc(pb[0], pb[1])
        x!.tinyasr_dealloc(pe, 256)
      }
      postMessage({
        tipo: 'modelo-cargado',
        ms: performance.now() - t,
        memoriaWasmBytes: x!.memory.buffer.byteLength,
      })
    } else if (m.tipo === 'iniciar') {
      totalSegundos = m.totalSegundos
      inicioProceso = performance.now()
      const lang = poner(new TextEncoder().encode(`${m.lang ?? 'es'}\0`))
      const err = x!.tinyasr_alloc(512)
      memoria()[err] = 0
      archivo = x!.tinyasr_file_new(modelo, lang[0], BEAM, err, 512)
      const mensaje = leerCadena(err)
      x!.tinyasr_dealloc(lang[0], lang[1])
      x!.tinyasr_dealloc(err, 512)
      if (!archivo) throw new Error(mensaje || 'No se pudo iniciar el reconocimiento')
      postMessage({ tipo: 'iniciado' })
    } else if (m.tipo === 'trozo') {
      const muestras = new Float32Array(m.muestras)
      conPcm(muestras, (p) => x!.tinyasr_file_push(archivo, p, muestras.length))
      drenar()
      postMessage({ tipo: 'trozo-listo', indice: m.indice })
    } else if (m.tipo === 'terminar') {
      x!.tinyasr_file_finish(archivo)
      drenar()
      const lang = leerCadena(x!.tinyasr_file_lang(archivo))
      x!.tinyasr_file_free(archivo)
      archivo = 0
      postMessage({
        tipo: 'terminado',
        segundosProceso: (performance.now() - inicioProceso) / 1000,
        lang,
        memoriaWasmBytes: x!.memory.buffer.byteLength,
      })
    }
  } catch (err) {
    postMessage({ tipo: 'error', texto: String((err as Error)?.stack || err) })
  }
}
