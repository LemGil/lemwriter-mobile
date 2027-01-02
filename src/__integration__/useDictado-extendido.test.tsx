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
  const decodificar = vi.fn()
  const guardarSubido = vi.fn()
  const subidos: any[] = []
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
    subidos.length = 0
    decodificar.mockReset().mockResolvedValue(new Float32Array(16000))
    guardarSubido.mockReset().mockImplementation(async (g: any, archivo: any) => {
      subidos.push({ grabacion: g, nombre: archivo.name, bytes: archivo.size })
    })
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
  return { grabador, transcribir, decodificar, guardarSubido, subidos, toast, guardadas, reset }
})

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
}))

vi.mock('../lib/grabadorNativo', () => ({ GrabadorExtendido: mocks.grabador }))

vi.mock('../lib/tinyasrCliente', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/tinyasrCliente')>()
  return {
    ...original,
    decodificarAMono16k: mocks.decodificar,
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
    guardarAudioSubido: mocks.guardarSubido,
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

  const grabarYTranscribir = async (result: any) => {
    await act(async () => result.current.toggleExtendido())
    await waitFor(() => expect(result.current.extendidoEstado).toBe('grabando'))
    await act(async () => result.current.detenerExtendido())
    await waitFor(() => expect(result.current.extendidoEstado).toBe('inactivo'))
  }

  it('volver a transcribir guarda el texto nuevo sin insertarlo, y luego se inserta una sola vez', async () => {
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult))
    await grabarYTranscribir(result)
    expect(onResult).toHaveBeenCalledTimes(1)

    mocks.transcribir.mockResolvedValueOnce({
      texto: 'Texto nuevo de la re-transcripción.',
      palabras: 5,
      segundosProceso: 8,
      memoriaWasmMiB: 110,
    })
    await act(async () => result.current.volverATranscribirGrabacion(result.current.grabaciones[0].id))
    await waitFor(() => expect(result.current.extendidoEstado).toBe('inactivo'))
    // No se insertó automáticamente ni se duplicó.
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(result.current.grabaciones[0]).toMatchObject({
      estado: 'transcrita',
      texto: 'Texto nuevo de la re-transcripción.',
      insertada: false,
    })

    await act(async () => result.current.insertarTextoGrabacion(result.current.grabaciones[0].id))
    expect(onResult).toHaveBeenCalledTimes(2)
    expect(onResult).toHaveBeenLastCalledWith('Texto nuevo de la re-transcripción.')
    expect(result.current.grabaciones[0].insertada).toBe(true)
    await act(async () => result.current.insertarTextoGrabacion(result.current.grabaciones[0].id))
    expect(onResult).toHaveBeenCalledTimes(2)
  })

  it('si la re-transcripción falla o se cancela, conserva el texto anterior y el audio', async () => {
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult))
    await grabarYTranscribir(result)

    mocks.transcribir.mockRejectedValueOnce(new Error('fallo del motor'))
    await act(async () => result.current.volverATranscribirGrabacion(result.current.grabaciones[0].id))
    await waitFor(() => expect(result.current.extendidoEstado).toBe('error'))
    expect(result.current.grabaciones[0]).toMatchObject({
      estado: 'transcrita',
      texto: 'Texto del sermón transcrito.',
      insertada: true,
    })

    mocks.transcribir.mockImplementationOnce(
      (_pcm: any, opciones: any) =>
        new Promise((_resolver, rechazar) => {
          opciones.senal.addEventListener('abort', () => rechazar(new TranscripcionCancelada()))
        }),
    )
    let reP: Promise<void>
    act(() => {
      reP = result.current.volverATranscribirGrabacion(result.current.grabaciones[0].id)
    })
    await waitFor(() => expect(result.current.extendidoEstado).toBe('transcribiendo'))
    await act(async () => {
      result.current.cancelarTranscripcion()
      await reP!
    })
    await waitFor(() => expect(result.current.extendidoEstado).toBe('inactivo'))
    expect(result.current.grabaciones[0]).toMatchObject({
      estado: 'transcrita',
      texto: 'Texto del sermón transcrito.',
      insertada: true,
    })
    expect(onResult).toHaveBeenCalledTimes(1)
  })

  it('subir un audio previo lo copia archivado sin tocar el original y lo transcribe', async () => {
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult, undefined, 'Proyecto - Sección'))
    const archivo = new File([new Uint8Array([1, 2, 3, 4])], '2PED 1.3-4.mp3', { type: 'audio/mpeg' })
    await act(async () => result.current.subirAudioYTranscribir(archivo))
    await waitFor(() => expect(result.current.extendidoEstado).toBe('inactivo'))
    expect(mocks.subidos).toHaveLength(1)
    expect(mocks.subidos[0]).toMatchObject({ nombre: '2PED 1.3-4.mp3', bytes: 4 })
    expect(mocks.subidos[0].grabacion).toMatchObject({
      origen: 'subido',
      nombreOriginal: '2PED 1.3-4.mp3',
      estado: 'pendiente',
      contexto: 'Proyecto - Sección',
    })
    expect(archivo.size).toBe(4)
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(result.current.grabaciones[0]).toMatchObject({ estado: 'transcrita', insertada: true, origen: 'subido' })
  })

  it('rechaza un formato no válido sin copiar ni transcribir', async () => {
    const { result } = renderHook(() => useDictado(vi.fn()))
    const archivo = new File(['hola'], 'notas.txt', { type: 'text/plain' })
    await act(async () => result.current.subirAudioYTranscribir(archivo))
    expect(mocks.guardarSubido).not.toHaveBeenCalled()
    expect(mocks.transcribir).not.toHaveBeenCalled()
    expect(result.current.grabaciones).toHaveLength(0)
    expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('Formato no válido'))
  })

  it('si el audio subido no se puede decodificar, error claro y la copia queda archivada', async () => {
    mocks.decodificar.mockRejectedValueOnce(new Error('EncodingError'))
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult))
    const archivo = new File([new Uint8Array([9, 9, 9])], 'raro.ogg', { type: 'audio/ogg' })
    await act(async () => result.current.subirAudioYTranscribir(archivo))
    await waitFor(() => expect(result.current.extendidoEstado).toBe('error'))
    expect(onResult).not.toHaveBeenCalled()
    expect(result.current.grabaciones[0].estado).toBe('error')
    expect(result.current.grabaciones[0].error).toContain('No se pudo decodificar')
    expect(result.current.detalleExtendido).toContain('copia archivada se conserva')
  })
})
