import { describe, expect, it } from 'vitest'
import {
  cambiarEstado,
  crearGrabacion,
  esGrabacionValida,
  nuevoIdGrabacion,
  puedeTranscribir,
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
    expect(textoPendienteDeInsertar({ ...base, estado: 'pendiente', texto: 'x' })).toBeNull()
  })

  it('valida metadatos leídos de disco', () => {
    expect(esGrabacionValida(base)).toBe(true)
    expect(esGrabacionValida({ id: 'x' })).toBe(false)
    expect(esGrabacionValida(null)).toBe(false)
    expect(esGrabacionValida({ ...base, estado: 'inventado' })).toBe(false)
  })
})
