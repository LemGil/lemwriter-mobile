import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TranscripcionCancelada, transcribirConTinyAsr } from '../tinyasrCliente'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
}))

class WorkerFalso {
  onmessage: ((ev: MessageEvent) => void) | null = null
  onerror: ((e: any) => void) | null = null
  terminado = false
  static responderTrozos = true

  postMessage(m: any) {
    const responder = (datos: any) => queueMicrotask(() => this.onmessage?.({ data: datos } as MessageEvent))
    if (m.tipo === 'init') responder({ tipo: 'listo', hilos: 1, version: 10, memoriaWasmBytes: 1024 })
    else if (m.tipo === 'modelo') responder({ tipo: 'modelo-cargado', ms: 5, memoriaWasmBytes: 2048 })
    else if (m.tipo === 'iniciar') responder({ tipo: 'iniciado' })
    else if (m.tipo === 'trozo') {
      if (!WorkerFalso.responderTrozos) return
      responder({ tipo: 'palabras', palabras: [{ text: 'Amén' }] })
      responder({ tipo: 'progreso', posicionSegundos: 5, totalSegundos: 10, memoriaWasmBytes: 4096 })
      responder({ tipo: 'trozo-listo', indice: m.indice })
    } else if (m.tipo === 'terminar') {
      responder({ tipo: 'terminado', segundosProceso: 1, lang: 'es', memoriaWasmBytes: 4096 })
    }
  }

  terminate() {
    this.terminado = true
  }
}

describe('cliente TinyASR de Extendido', () => {
  beforeEach(() => {
    WorkerFalso.responderTrozos = true
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => '4' },
      body: {
        getReader: () => {
          let leido = false
          return {
            read: async () => {
              if (leido) return { done: true, value: undefined }
              leido = true
              return { done: false, value: new Uint8Array([1, 2, 3, 4]) }
            },
          }
        },
      },
    })))
    // Sin Cache API en el entorno de pruebas: se descarga (simulado) cada vez.
    vi.stubGlobal('caches', undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('transcribe por trozos, reporta progreso y une las palabras', async () => {
    const progresos: (number | null)[] = []
    const pcm = new Float32Array(16000 * 10) // 10 s -> 2 trozos de 5 s
    const resultado = await transcribirConTinyAsr(pcm, {
      crearWorker: () => new WorkerFalso() as unknown as Worker,
      alProgreso: (p) => progresos.push(p.fraccion),
    })
    expect(resultado.texto).toBe('Amén Amén')
    expect(resultado.palabras).toBe(2)
    expect(progresos).toContain(0.5)
    expect(progresos[progresos.length - 1]).toBe(1)
  })

  it('cancelar aborta, termina el worker y rechaza como cancelada', async () => {
    WorkerFalso.responderTrozos = false
    const abort = new AbortController()
    const promesa = transcribirConTinyAsr(new Float32Array(16000 * 10), {
      crearWorker: () => new WorkerFalso() as unknown as Worker,
      senal: abort.signal,
    })
    // Esperar a que llegue al primer trozo y cancelar.
    await new Promise((r) => setTimeout(r, 50))
    abort.abort()
    await expect(promesa).rejects.toBeInstanceOf(TranscripcionCancelada)
  })
})
