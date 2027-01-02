import { describe, expect, it } from 'vitest'
import {
  ACTIVOS_PRUEBA,
  esGzip,
  factorTiempoReal,
  formatearDuracion,
  progresoDesdePosicion,
  rangosDeTrozos,
  reducirEstadoPrueba,
  resolverModelo,
  unirPalabras,
} from '../tinyasrPrueba'

describe('rangosDeTrozos', () => {
  it('divide 30 minutos en trozos de 5 s sin huecos', () => {
    const total = 30 * 60 * 16000
    const rangos = rangosDeTrozos(total)
    expect(rangos).toHaveLength(360)
    expect(rangos[0]).toEqual({ inicio: 0, fin: 80000, indice: 0, total: 360 })
    expect(rangos[359].fin).toBe(total)
    for (let i = 1; i < rangos.length; i++) expect(rangos[i].inicio).toBe(rangos[i - 1].fin)
  })

  it('el último trozo puede ser parcial y el vacío no produce trozos', () => {
    expect(rangosDeTrozos(10, 4).map((r) => [r.inicio, r.fin])).toEqual([[0, 4], [4, 8], [8, 10]])
    expect(rangosDeTrozos(0)).toEqual([])
    expect(rangosDeTrozos(-5)).toEqual([])
  })
})

describe('progreso y factor tiempo-real', () => {
  it('limita el progreso a 0..1', () => {
    expect(progresoDesdePosicion(0, 1800)).toBe(0)
    expect(progresoDesdePosicion(900, 1800)).toBe(0.5)
    expect(progresoDesdePosicion(9999, 1800)).toBe(1)
    expect(progresoDesdePosicion(10, 0)).toBe(1)
  })

  it('calcula el factor y rechaza duraciones inválidas', () => {
    expect(factorTiempoReal(90, 1800)).toBeCloseTo(0.05)
    expect(factorTiempoReal(90, 0)).toBeNull()
    expect(formatearDuracion(90)).toBe('1 min 30 s')
    expect(formatearDuracion(12.34)).toBe('12.3 s')
  })
})

describe('unirPalabras', () => {
  it('respeta join y los saltos de párrafo', () => {
    expect(unirPalabras([{ text: 'Gracia' }, { text: 'y' }, { text: 'paz' }])).toBe('Gracia y paz')
    expect(unirPalabras([{ text: 'Dios' }, { text: '.', join: true }])).toBe('Dios.')
    expect(unirPalabras([{ text: 'Amén' }, { text: '\n\n' }, { text: 'Aleluya' }])).toBe('Amén\n\nAleluya')
  })
})

describe('reducirEstadoPrueba', () => {
  it('sigue el camino feliz y permite cancelar solo en curso', () => {
    let e = reducirEstadoPrueba('inactiva', { tipo: 'descargar' })
    e = reducirEstadoPrueba(e, { tipo: 'cargar' })
    e = reducirEstadoPrueba(e, { tipo: 'lista' })
    e = reducirEstadoPrueba(e, { tipo: 'transcribir' })
    expect(e).toBe('transcribiendo')
    expect(reducirEstadoPrueba(e, { tipo: 'cancelar' })).toBe('cancelada')
    expect(reducirEstadoPrueba(e, { tipo: 'terminar' })).toBe('terminada')
    expect(reducirEstadoPrueba('lista', { tipo: 'cancelar' })).toBe('lista')
    expect(reducirEstadoPrueba('inactiva', { tipo: 'transcribir' })).toBe('inactiva')
  })
})

describe('resolverModelo (regla de versiones de INTEGRATION.md)', () => {
  const entradas = [
    { languages: ['es', 'it', 'pt'], model: 'en-es-it-pt.tzf.gz', version: 10 },
    { languages: ['es'], model: 'es-v11.tzf.gz', version: 11 },
    { languages: ['silero-vad'], model: 'silero_vad.onnx.gz', version: 10 },
  ]

  it('ignora entradas más nuevas que la librería', () => {
    expect(resolverModelo(entradas, 10, 'es')?.model).toBe('en-es-it-pt.tzf.gz')
    expect(resolverModelo(entradas, 11, 'es')?.model).toBe('es-v11.tzf.gz')
    expect(resolverModelo(entradas, 10, 'fr')).toBeNull()
  })
})

describe('activos de la prueba', () => {
  it('son de un solo hilo (sin variantes mt) y el modelo es el en-es-it-pt', () => {
    expect(ACTIVOS_PRUEBA.some((a) => a.clave.includes('-mt'))).toBe(false)
    expect(ACTIVOS_PRUEBA.map((a) => a.clave)).toContain('en-es-it-pt.tzf.gz')
    expect(esGzip(new Uint8Array([0x1f, 0x8b, 0]))).toBe(true)
    expect(esGzip(new Uint8Array([0, 1]))).toBe(false)
  })
})
