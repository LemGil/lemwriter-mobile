import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDictado } from '../hooks/useDictado'
import { TranscripcionCancelada } from '../lib/tinyasrCliente'

const mocks = vi.hoisted(() => {
  const grabador = {
    solicitarPermisos: vi.fn(),
    iniciar: vi.fn(),
    pausar: vi.fn(),
    reanudar: vi.fn(),
    detener: vi.fn(),
    estado: vi.fn(),
    addListener: vi.fn(),
  }
  const transcribir = vi.fn()
  const toast = Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  })
  const guardadas: any[] = []
  const reset = () => {
    guardadas.length = 0
    grabador.solicitarPermisos.mockReset().mockResolvedValue({ microfono: 'granted', notificaciones: 'granted' })
    grabador.iniciar.mockReset().mockResolvedValue({ estado: 'grabando', duracionSeg: 0 })
    grabador.pausar.mockReset().mockResolvedValue({ estado: 'pausado', duracionSeg: 30 })
    grabador.reanudar.mockReset().mockResolvedValue({ estado: 'grabando', duracionSeg: 30 })
    grabador.detener.mockReset().mockResolvedValue({ estado: 'detenida', duracionSeg: 60, bytes: 480000 })
    grabador.estado.mockReset().mockResolvedValue({ estado: 'inactivo', duracionSeg: 0 })
    grabador.addListener.mockReset().mockResolvedValue({ remove: vi.fn(async () => {}) })
    transcribir.mockReset().mockResolvedValue({
      texto: 'Texto del sermón transcrito.',
      palabras: 4,
      segundosProceso: 10,
      memoriaWasmMiB: 110,
    })
    toast.mockClear()
    toast.error.mockClear()
    toast.success.mockClear()
  }
  return { grabador, transcribir, toast, guardadas, reset }
})

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
}))

vi.mock('../lib/grabadorNativo', () => ({ GrabadorExtendido: mocks.grabador }))

vi.mock('../lib/tinyasrCliente', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/tinyasrCliente')>()
  return {
    ...original,
    decodificarAMono16k: vi.fn(async () => new Float32Array(16000)),
    transcribirConTinyAsr: mocks.transcribir,
  }
})

vi.mock('../lib/grabaciones', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/grabaciones')>()
  return {
    ...original,
    asegurarCarpetaGrabaciones: vi.fn(async () => {}),
    uriAbsolutaGrabacion: vi.fn(async (archivo: string) => `file:///storage/emulated/0/Documents/LemWriter/Grabaciones/${archivo}`),
    guardarMetadatos: vi.fn(async (g: any) => {
      const i = mocks.guardadas.findIndex((x) => x.id === g.id)
      if (i >= 0) mocks.guardadas[i] = g
      else mocks.guardadas.push(g)
    }),
    listarGrabaciones: vi.fn(async () => []),
    leerAudioGrabacion: vi.fn(async () => new ArrayBuffer(8)),
    borrarGrabacion: vi.fn(async () => {}),
  }
})

vi.mock('react-hot-toast', () => ({ default: mocks.toast }))

describe('useDictado: Extendido nativo con TinyASR (etapa 2)', () => {
  beforeEach(() => mocks.reset())
  afterEach(async () => {
    cleanup()
    await Promise.resolve()
  })

  it('graba guardando, pausa sin fingir grabación, reanuda y al detener transcribe e inserta una sola vez', async () => {
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult, undefined, 'Proyecto - Sección'))

    await act(async () => result.current.toggleExtendido())
    await waitFor(() => expect(result.current.extendidoEstado).toBe('grabando'))
    expect(result.current.dictando).toBe(true)
    expect(mocks.grabador.iniciar).toHaveBeenCalledWith({
      ruta: expect.stringMatching(/Documents\/LemWriter\/Grabaciones\/grabacion-.*\.aac$/),
    })
    expect(mocks.guardadas[0]).toMatchObject({ estado: 'grabando', contexto: 'Proyecto - Sección' })

    await act(async () => result.current.pausarExtendido())
    expect(result.current.extendidoEstado).toBe('pausado')
    expect(result.current.dictando).toBe(false)

    await act(async () => result.current.reanudarExtendido())
    expect(result.current.extendidoEstado).toBe('grabando')
    expect(result.current.dictando).toBe(true)

    await act(async () => result.current.detenerExtendido())
    await waitFor(() => expect(result.current.extendidoEstado).toBe('inactivo'))
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult).toHaveBeenCalledWith('Texto del sermón transcrito.')
    expect(result.current.grabaciones[0]).toMatchObject({
      estado: 'transcrita',
      insertada: true,
      duracionSeg: 60,
    })
    // El audio no se borra tras transcribir.
    expect(result.current.grabaciones).toHaveLength(1)
  })

  it('si la transcripción falla conserva el audio y permite reintentar', async () => {
    mocks.transcribir
      .mockRejectedValueOnce(new Error('modelo no disponible'))
      .mockResolvedValueOnce({ texto: 'Al reintentar sí.', palabras: 3, segundosProceso: 5, memoriaWasmMiB: 110 })
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult))

    await act(async () => result.current.toggleExtendido())
    await waitFor(() => expect(result.current.extendidoEstado).toBe('grabando'))
    await act(async () => result.current.detenerExtendido())
    await waitFor(() => expect(result.current.extendidoEstado).toBe('error'))
    expect(onResult).not.toHaveBeenCalled()
    expect(result.current.grabaciones[0]).toMatchObject({ estado: 'error', error: 'modelo no disponible' })

    await act(async () => result.current.reintentarGrabacion(result.current.grabaciones[0].id))
    await waitFor(() => expect(result.current.extendidoEstado).toBe('inactivo'))
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult).toHaveBeenCalledWith('Al reintentar sí.')
    expect(result.current.grabaciones[0].estado).toBe('transcrita')
  })

  it('cancelar la transcripción deja la grabación pendiente, sin insertar texto', async () => {
    mocks.transcribir.mockImplementation(
      (_pcm: any, opciones: any) =>
        new Promise((_resolver, rechazar) => {
          opciones.senal.addEventListener('abort', () => rechazar(new TranscripcionCancelada()))
        }),
    )
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult))

    await act(async () => result.current.toggleExtendido())
    await waitFor(() => expect(result.current.extendidoEstado).toBe('grabando'))
    let detenerP: Promise<void>
    act(() => {
      detenerP = result.current.detenerExtendido()
    })
    await waitFor(() => expect(result.current.extendidoEstado).toBe('transcribiendo'))
    await act(async () => {
      result.current.cancelarTranscripcion()
      await detenerP!
    })
    await waitFor(() => expect(result.current.extendidoEstado).toBe('inactivo'))
    expect(onResult).not.toHaveBeenCalled()
    expect(result.current.grabaciones[0].estado).toBe('pendiente')
  })
})
