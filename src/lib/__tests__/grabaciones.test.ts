import { describe, expect, it } from 'vitest'
import {
  cambiarEstado,
  crearGrabacion,
  crearGrabacionSubida,
  esGrabacionValida,
  extensionAudioSubido,
  nuevoIdGrabacion,
  puedeTranscribir,
  puedeVolverATranscribir,
  reconciliarAlAbrir,
  rutaAudio,
  textoPendienteDeInsertar,
} from '../grabaciones'

const base = crearGrabacion('grabacion-20270102-021800', new Date('2027-01-02T02:18:00'))

describe('grabaciones de Extendido', () => {
  it('crea metadatos en estado grabando con audio .aac en la carpeta de grabaciones', () => {
    expect(base.estado).toBe('grabando')
    expect(base.archivo).toBe('grabacion-20270102-021800.aac')
    expect(rutaAudio(base)).toBe('LemWriter/Grabaciones/grabacion-20270102-021800.aac')
    expect(nuevoIdGrabacion(new Date(2027, 0, 2, 2, 18, 5))).toBe('grabacion-20270102-021805')
  })

  it('solo permite transiciones válidas de estado', () => {
    const pausada = cambiarEstado(base, 'pausada')
    expect(pausada.estado).toBe('pausada')
    const pendiente = cambiarEstado(pausada, 'pendiente', { duracionSeg: 60 })
    expect(pendiente).toMatchObject({ estado: 'pendiente', duracionSeg: 60 })
    // De pendiente no se salta a transcrita sin pasar por transcribiendo.
    expect(cambiarEstado(pendiente, 'transcrita').estado).toBe('pendiente')
    const transcribiendo = cambiarEstado(pendiente, 'transcribiendo')
    expect(cambiarEstado(transcribiendo, 'transcrita', { texto: 'Amén' }).texto).toBe('Amén')
    // Cancelar vuelve a pendiente; fallar va a error y se puede reintentar.
    expect(cambiarEstado(transcribiendo, 'pendiente').estado).toBe('pendiente')
    const error = cambiarEstado(transcribiendo, 'error', { error: 'fallo' })
    expect(puedeTranscribir(error)).toBe(true)
    expect(cambiarEstado(error, 'transcribiendo').estado).toBe('transcribiendo')
  })

  it('al abrir, lo que quedó a medias pasa a pendiente salvo si sigue grabando', () => {
    expect(reconciliarAlAbrir(base, false).estado).toBe('pendiente')
    expect(reconciliarAlAbrir({ ...base, estado: 'transcribiendo' }, false).estado).toBe('pendiente')
    expect(reconciliarAlAbrir(base, true).estado).toBe('grabando')
    const transcrita = { ...base, estado: 'transcrita' as const, texto: 'Texto' }
    expect(reconciliarAlAbrir(transcrita, false).estado).toBe('transcrita')
  })

  it('el texto solo se ofrece para insertar una vez', () => {
    const transcrita = { ...base, estado: 'transcrita' as const, texto: '  Sermón  ' }
    expect(textoPendienteDeInsertar(transcrita)).toBe('Sermón')
    expect(textoPendienteDeInsertar({ ...transcrita, insertada: true })).toBeNull()
    expect(puedeTranscribir(transcrita)).toBe(false)
    expect(puedeVolverATranscribir(transcrita)).toBe(true)
    // Volver a transcribir: transcrita -> transcribiendo -> transcrita.
    const reTranscribiendo = cambiarEstado(transcrita, 'transcribiendo')
    expect(reTranscribiendo.estado).toBe('transcribiendo')
    expect(reTranscribiendo.texto).toBe('  Sermón  ')
    // Si la app se cierra re-transcribiendo, el texto anterior sigue válido.
    expect(reconciliarAlAbrir(reTranscribiendo, false)).toMatchObject({ estado: 'transcrita', texto: '  Sermón  ' })
    expect(textoPendienteDeInsertar({ ...base, estado: 'pendiente', texto: 'x' })).toBeNull()
  })

  it('valida el formato de un audio subido y crea sus metadatos sin tocar el original', () => {
    expect(extensionAudioSubido('sermon.mp3')).toBe('mp3')
    expect(extensionAudioSubido('SERMON.M4A')).toBe('m4a')
    expect(extensionAudioSubido('sermon.wav')).toBe('wav')
    expect(extensionAudioSubido('sermon.ogg')).toBe('ogg')
    expect(extensionAudioSubido('sermon.txt')).toBeNull()
    expect(extensionAudioSubido('sermon')).toBeNull()
    expect(extensionAudioSubido('sermon', 'audio/mpeg')).toBe('mp3')
    const subida = crearGrabacionSubida('audio-20270102-030500', new Date('2027-01-02T03:05:00'), '2PED 1.3-4.mp3', 'mp3', 12345, 'Proyecto - Sección')
    expect(subida).toMatchObject({
      archivo: 'audio-20270102-030500.mp3',
      estado: 'pendiente',
      origen: 'subido',
      nombreOriginal: '2PED 1.3-4.mp3',
      bytes: 12345,
      contexto: 'Proyecto - Sección',
    })
    expect(rutaAudio(subida)).toBe('LemWriter/Grabaciones/audio-20270102-030500.mp3')
    expect(puedeTranscribir(subida)).toBe(true)
  })

  it('valida metadatos leídos de disco', () => {
    expect(esGrabacionValida(base)).toBe(true)
    expect(esGrabacionValida({ id: 'x' })).toBe(false)
    expect(esGrabacionValida(null)).toBe(false)
    expect(esGrabacionValida({ ...base, estado: 'inventado' })).toBe(false)
  })
})
