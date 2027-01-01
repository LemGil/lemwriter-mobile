// Lógica pura de la prueba mínima de TinyASR (etapa 2, fase previa).
// No integra el motor en Extendido: solo prepara la medición en la APK.
// Sin binarios en el repo: el WASM y el modelo se descargan bajo demanda
// desde la fuente oficial y se cachean en el teléfono (ver docs/etapa-2-diseno.md).

/** Commit de dkaraush/tinyasr revisado el 2027-01-01 (API/modelo v10). */
export const TINYASR_COMMIT = '82df8aaa266baacd80f54f80459028dd24e55b31'
export const TINYASR_VERSION_ESPERADA = 10
export const MUESTRAS_POR_SEGUNDO = 16000
/** Trozo que se envía al worker: 5 s de audio. Permite progreso y cancelación entre trozos. */
export const MUESTRAS_POR_TROZO = MUESTRAS_POR_SEGUNDO * 5

const RAW = `https://raw.githubusercontent.com/dkaraush/tinyasr/${TINYASR_COMMIT}/web`
const HF = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models'

export interface ActivoTinyAsr {
  clave: string
  url: string
  /** true si el archivo viene en gzip y hay que descomprimirlo antes de cargarlo. */
  gzip: boolean
  /** Tamaño aproximado de la descarga, en MiB, para avisar antes de bajar. */
  mibAprox: number
  opcional?: boolean
}

export const ACTIVOS_PRUEBA: ActivoTinyAsr[] = [
  { clave: 'tinyasr-relaxed.wasm', url: `${RAW}/tinyasr-relaxed.wasm`, gzip: false, mibAprox: 0.9 },
  { clave: 'tinyasr.wasm', url: `${RAW}/tinyasr.wasm`, gzip: false, mibAprox: 0.9 },
  { clave: 'en-es-it-pt.tzf.gz', url: `${HF}/en-es-it-pt.tzf.gz`, gzip: true, mibAprox: 32.2 },
  { clave: 'silero_vad.onnx.gz', url: `${HF}/silero_vad.onnx.gz`, gzip: true, mibAprox: 2 },
  { clave: 'tinypar.tpar.gz', url: `${HF}/tinypar.tpar.gz`, gzip: true, mibAprox: 0.7, opcional: true },
]

export const NOMBRE_CACHE_PRUEBA = `tinyasr-prueba-${TINYASR_COMMIT.slice(0, 8)}`

export interface RangoTrozo {
  inicio: number
  fin: number
  indice: number
  total: number
}

/** Divide `totalMuestras` en trozos de como máximo `porTrozo`, sin huecos ni solapes. */
export function rangosDeTrozos(totalMuestras: number, porTrozo = MUESTRAS_POR_TROZO): RangoTrozo[] {
  if (!Number.isFinite(totalMuestras) || totalMuestras <= 0) return []
  const paso = Math.max(1, Math.floor(porTrozo))
  const total = Math.ceil(totalMuestras / paso)
  const rangos: RangoTrozo[] = []
  for (let indice = 0; indice < total; indice++) {
    const inicio = indice * paso
    rangos.push({ inicio, fin: Math.min(totalMuestras, inicio + paso), indice, total })
  }
  return rangos
}

/** Progreso 0..1 a partir de la posición que reporta tinyasr_file_position. */
export function progresoDesdePosicion(posicionSegundos: number, totalSegundos: number): number {
  if (!Number.isFinite(totalSegundos) || totalSegundos <= 0) return 1
  if (!Number.isFinite(posicionSegundos) || posicionSegundos <= 0) return 0
  return Math.min(1, posicionSegundos / totalSegundos)
}

/** Factor tiempo-real: segundos de proceso por segundo de audio (menor = más rápido). */
export function factorTiempoReal(segundosProceso: number, segundosAudio: number): number | null {
  if (!Number.isFinite(segundosProceso) || !Number.isFinite(segundosAudio) || segundosAudio <= 0) return null
  return segundosProceso / segundosAudio
}

export interface PalabraTinyAsr {
  text: string
  start?: number
  end?: number
  join?: boolean
}

/** Une palabras como indica INTEGRATION.md: espacio salvo que la palabra traiga join. */
export function unirPalabras(palabras: PalabraTinyAsr[]): string {
  return palabras
    .map((p, i) => {
      const anterior = palabras[i - 1]?.text
      const sinEspacio =
        i === 0 || p.join || p.text === '\n' || p.text === '\n\n' || anterior === '\n' || anterior === '\n\n'
      return (sinEspacio ? '' : ' ') + p.text
    })
    .join('')
    .trim()
}

export type EstadoPrueba =
  | 'inactiva'
  | 'descargando'
  | 'cargando'
  | 'lista'
  | 'transcribiendo'
  | 'cancelada'
  | 'terminada'
  | 'error'

export type AccionPrueba =
  | { tipo: 'descargar' }
  | { tipo: 'cargar' }
  | { tipo: 'lista' }
  | { tipo: 'transcribir' }
  | { tipo: 'cancelar' }
  | { tipo: 'terminar' }
  | { tipo: 'fallar' }
  | { tipo: 'reiniciar' }

/** Máquina de estados de la pantalla de prueba; cancelar solo vale transcribiendo/descargando. */
export function reducirEstadoPrueba(estado: EstadoPrueba, accion: AccionPrueba): EstadoPrueba {
  switch (accion.tipo) {
    case 'descargar':
      return estado === 'inactiva' || estado === 'error' || estado === 'cancelada' ? 'descargando' : estado
    case 'cargar':
      return estado === 'descargando' ? 'cargando' : estado
    case 'lista':
      return estado === 'cargando' || estado === 'terminada' || estado === 'cancelada' ? 'lista' : estado
    case 'transcribir':
      return estado === 'lista' || estado === 'terminada' ? 'transcribiendo' : estado
    case 'cancelar':
      return estado === 'transcribiendo' || estado === 'descargando' ? 'cancelada' : estado
    case 'terminar':
      return estado === 'transcribiendo' ? 'terminada' : estado
    case 'fallar':
      return 'error'
    case 'reiniciar':
      return 'inactiva'
  }
}

export interface EntradaModelo {
  languages: string[]
  model: string
  version: number
}

/**
 * Regla de INTEGRATION.md: para un código, la entrada con mayor version
 * que sea <= version de la librería; las más nuevas se ignoran por completo.
 */
export function resolverModelo(
  entradas: EntradaModelo[],
  versionLibreria: number,
  codigo: string,
): EntradaModelo | null {
  const buscado = codigo.toLowerCase().replace(/_/g, '-')
  let mejor: EntradaModelo | null = null
  for (const entrada of entradas) {
    if (entrada.version > versionLibreria) continue
    const coincide = entrada.languages.some((l) => l.toLowerCase().replace(/_/g, '-') === buscado)
    if (coincide && (!mejor || entrada.version > mejor.version)) mejor = entrada
  }
  return mejor
}

export function esGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
}

export function formatearDuracion(segundos: number): string {
  if (!Number.isFinite(segundos) || segundos < 0) return '—'
  if (segundos < 60) return `${segundos.toFixed(1)} s`
  const m = Math.floor(segundos / 60)
  const s = Math.round(segundos % 60)
  return `${m} min ${String(s).padStart(2, '0')} s`
}
