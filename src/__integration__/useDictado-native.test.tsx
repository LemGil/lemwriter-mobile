import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDictado } from '../hooks/useDictado'

const nativeMocks = vi.hoisted(() => {
  let listening = false
  const listeners = new Map<string, (data: any) => any>()
  const speechRecognition = {
    available: vi.fn(),
    requestPermissions: vi.fn(),
    start: vi.fn(),
    isListening: vi.fn(),
    stop: vi.fn(),
    removeAllListeners: vi.fn(),
    addListener: vi.fn()
  }
  const toast = Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn()
  })

  const reset = () => {
    listening = false
    listeners.clear()
    speechRecognition.available.mockReset().mockResolvedValue({ available: true })
    speechRecognition.requestPermissions.mockReset().mockResolvedValue({ speechRecognition: 'granted' })
    speechRecognition.start.mockReset().mockImplementation(async () => {
      listening = true
    })
    speechRecognition.isListening.mockReset().mockImplementation(async () => ({ listening }))
    speechRecognition.stop.mockReset().mockImplementation(async () => {
      listening = false
    })
    speechRecognition.removeAllListeners.mockReset().mockImplementation(async () => {
      listeners.clear()
    })
    speechRecognition.addListener.mockReset().mockImplementation(async (eventName: string, listener: (data: any) => any) => {
      listeners.set(eventName, listener)
      return { remove: vi.fn() }
    })
    toast.mockClear()
    toast.error.mockClear()
    toast.success.mockClear()
    toast.loading.mockClear()
    toast.dismiss.mockClear()
  }

  return {
    speechRecognition,
    toast,
    reset,
    setListening: (value: boolean) => { listening = value },
    emit: (eventName: string, data: any) => listeners.get(eventName)?.(data)
  }
})

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => 'android'
  }
}))

vi.mock('@capacitor-community/speech-recognition', () => ({
  SpeechRecognition: nativeMocks.speechRecognition
}))

vi.mock('react-hot-toast', () => ({ default: nativeMocks.toast }))

describe('useDictado: dictado nativo Android', () => {
  beforeEach(() => nativeMocks.reset())

  afterEach(async () => {
    cleanup()
    await Promise.resolve()
  })

  it('reinicia el reconocimiento tras una pausa y no muestra escucha durante el reinicio', async () => {
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult))

    await act(async () => {
      result.current.toggleDictado()
    })
    await waitFor(() => expect(result.current.dictando).toBe(true))
    expect(result.current.audioLevel).toBe(0)
    await act(async () => {
      nativeMocks.emit('partialResults', { matches: ['Palabra inmediata'] })
    })
    expect(onResult).toHaveBeenCalledWith('Palabra inmediata')

    await act(async () => {
      nativeMocks.setListening(false)
      await nativeMocks.emit('listeningState', { status: 'stopped' })
    })
    expect(result.current.dictando).toBe(false)
    expect(result.current.reintentando).toBe(true)

    await waitFor(() => expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(2), { timeout: 2000 })
    await waitFor(() => expect(result.current.dictando).toBe(true))
    expect(result.current.reintentando).toBe(false)
  })

  it('permite detener durante el reintento y cancela la reconexión pendiente', async () => {
    const { result } = renderHook(() => useDictado(vi.fn()))

    await act(async () => {
      result.current.toggleDictado()
    })
    await waitFor(() => expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(1))

    await act(async () => {
      nativeMocks.setListening(false)
      await nativeMocks.emit('listeningState', { status: 'stopped' })
    })
    expect(result.current.dictando).toBe(false)
    expect(result.current.reintentando).toBe(true)

    await act(async () => {
      result.current.toggleDictado()
    })
    await waitFor(() => expect(nativeMocks.speechRecognition.stop).toHaveBeenCalled())
    expect(result.current.reintentando).toBe(false)
    expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(1)
  })

  it('detiene el dictado y muestra un error tras tres reinicios fallidos consecutivos', async () => {
    const { result } = renderHook(() => useDictado(vi.fn()))

    await act(async () => {
      result.current.toggleDictado()
    })
    await waitFor(() => expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(1))

    nativeMocks.speechRecognition.start.mockRejectedValue(new Error('recognition service failure'))
    await act(async () => {
      nativeMocks.setListening(false)
      await nativeMocks.emit('listeningState', { status: 'stopped' })
    })

    await waitFor(() => expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(4), { timeout: 3000 })
    await waitFor(() => expect(nativeMocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('3 reinicios fallidos')))
    expect(result.current.dictando).toBe(false)
    expect(result.current.reintentando).toBe(false)
    await waitFor(() => expect(nativeMocks.speechRecognition.stop).toHaveBeenCalled())
  })

  it('distingue un servicio no disponible de un permiso de micrófono denegado', async () => {
    const { result, rerender } = renderHook(() => useDictado(vi.fn()))

    nativeMocks.speechRecognition.available.mockResolvedValue({ available: false })
    await act(async () => {
      result.current.toggleDictado()
    })
    await waitFor(() => expect(nativeMocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('servicio de reconocimiento de voz no está disponible')))
    expect(nativeMocks.speechRecognition.requestPermissions).not.toHaveBeenCalled()

    nativeMocks.reset()
    rerender()
    nativeMocks.speechRecognition.requestPermissions.mockResolvedValue({ speechRecognition: 'denied' })
    await act(async () => {
      result.current.toggleDictado()
    })
    await waitFor(() => expect(nativeMocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('Permiso de micrófono denegado')))
    expect(nativeMocks.speechRecognition.start).not.toHaveBeenCalled()
  })

  it('conserva el reinicio del reconocimiento en modo Extendido', async () => {
    const { result } = renderHook(() => useDictado(vi.fn()))

    await act(async () => {
      result.current.toggleExtendido()
    })
    await waitFor(() => expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(1))
    expect(result.current.modoExtendido).toBe(true)

    await act(async () => {
      nativeMocks.setListening(false)
      await nativeMocks.emit('listeningState', { status: 'stopped' })
    })
    await waitFor(() => expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(2), { timeout: 2000 })
  })

  it('se detiene si cada sesión muere tras resolver start (plugin real)', async () => {
    nativeMocks.speechRecognition.start.mockImplementation(async () => {
      nativeMocks.setListening(true)
      setTimeout(() => nativeMocks.setListening(false), 20)
    })
    const { result } = renderHook(() => useDictado(vi.fn()))
    await act(async () => { result.current.toggleDictado() })
    await waitFor(() => expect(nativeMocks.toast.error).toHaveBeenCalled(), { timeout: 4000 })
    expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(4)
    expect(result.current.dictando).toBe(false)
    expect(result.current.reintentando).toBe(false)
  })

  it.each(['toggleDictado', 'toggleExtendido'] as const)('no duplica el resultado final tras stopped (%s)', async (accion) => {
    const onResult = vi.fn()
    const { result } = renderHook(() => useDictado(onResult))
    await act(async () => { result.current[accion]() })
    await waitFor(() => expect(nativeMocks.speechRecognition.start).toHaveBeenCalledTimes(1))
    await act(async () => {
      nativeMocks.emit('partialResults', { matches: ['gracia y paz'] })
      nativeMocks.setListening(false)
      nativeMocks.emit('listeningState', { status: 'stopped' })
      nativeMocks.emit('partialResults', { matches: ['gracia y paz'] })
    })
    expect(onResult).toHaveBeenCalledTimes(1)
  })
})
