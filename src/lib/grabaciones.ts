// Grabaciones de Extendido (etapa 2): audio + metadatos en el teléfono.
// El audio vive en Documents/LemWriter/Grabaciones/ y SOLO se borra cuando
// Lem lo pide desde la interfaz; nunca automáticamente tras transcribir.
// ADTS AAC (.aac): cada frame es independiente, así que si la app muere
// grabando, el archivo sigue legible hasta el último frame (un M4A sin su
// índice moov quedaría ilegible).

export const CARPETA_GRABACIONES = 'LemWriter/Grabaciones'

export type EstadoGrabacion =
  | 'grabando'
  | 'pausada'
  | 'pendiente'
  | 'transcribiendo'
  | 'transcrita'
  | 'error'

export interface Grabacion {
  id: string
  /** Nombre del archivo de audio dentro de CARPETA_GRABACIONES. */
  archivo: string
  creadaEn: string // ISO
  duracionSeg: number
  estado: EstadoGrabacion
  /** Proyecto/sección destino al grabar (contexto del editor). */
  contexto?: string
  texto?: string
  /** true cuando el texto ya se insertó en el editor (evita duplicar). */
  insertada?: boolean
  error?: string
  bytes?: number
  /** 'grabado' con Extendido o 'subido' desde un archivo previo. */
  origen?: 'grabado' | 'subido'
  /** Nombre del archivo original cuando origen es 'subido'. */
  nombreOriginal?: string
}

export function nombreArchivoGrabacion(id: string): string {
  return `${id}.aac`
}

export function nombreMetadatos(id: string): string {
  return `${id}.json`
}

export function rutaAudio(g: Pick<Grabacion, 'archivo'>): string {
  return `${CARPETA_GRABACIONES}/${g.archivo}`
}

export function rutaMetadatos(id: string): string {
  return `${CARPETA_GRABACIONES}/${nombreMetadatos(id)}`
}

export function crearGrabacion(id: string, ahora: Date, contexto?: string): Grabacion {
  return {
    id,
    archivo: nombreArchivoGrabacion(id),
    creadaEn: ahora.toISOString(),
    duracionSeg: 0,
    estado: 'grabando',
    contexto,
    origen: 'grabado',
  }
}

// ── Audio subido (archivo grabado previamente) ──────────────────────────────

export const EXTENSIONES_AUDIO_SUBIDO = ['mp3', 'm4a', 'wav', 'ogg'] as const
export type ExtensionAudioSubido = (typeof EXTENSIONES_AUDIO_SUBIDO)[number]

const MIME_A_EXTENSION: Record<string, ExtensionAudioSubido> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
}

/**
 * Extensión válida de un audio subido, o null si no es MP3/M4A/WAV/OGG.
 * Manda la extensión del nombre; el MIME solo ayuda si el nombre no la trae
 * (algunos selectores de Android entregan nombres sin extensión útil).
 */
export function extensionAudioSubido(nombre: string, tipoMime = ''): ExtensionAudioSubido | null {
  const ext = nombre.trim().toLowerCase().split('.').pop() ?? ''
  if ((EXTENSIONES_AUDIO_SUBIDO as readonly string[]).includes(ext)) return ext as ExtensionAudioSubido
  if (ext === 'oga') return 'ogg'
  return MIME_A_EXTENSION[tipoMime.trim().toLowerCase()] ?? null
}

export function crearGrabacionSubida(
  id: string,
  ahora: Date,
  nombreOriginal: string,
  extension: ExtensionAudioSubido,
  bytes: number,
  contexto?: string,
): Grabacion {
  return {
    id,
    archivo: `${id}.${extension}`,
    creadaEn: ahora.toISOString(),
    duracionSeg: 0,
    estado: 'pendiente',
    contexto,
    bytes,
    origen: 'subido',
    nombreOriginal,
  }
}

export function nuevoIdGrabacion(ahora: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const fecha = `${ahora.getFullYear()}${p(ahora.getMonth() + 1)}${p(ahora.getDate())}-${p(ahora.getHours())}${p(ahora.getMinutes())}${p(ahora.getSeconds())}`
  return `grabacion-${fecha}`
}

const TRANSICIONES: Record<EstadoGrabacion, EstadoGrabacion[]> = {
  grabando: ['pausada', 'pendiente', 'error'],
  pausada: ['grabando', 'pendiente', 'error'],
  pendiente: ['transcribiendo', 'error'],
  transcribiendo: ['transcrita', 'pendiente', 'error'],
  transcrita: ['transcribiendo'],
  error: ['transcribiendo', 'pendiente'],
}

/** Aplica una transición de estado si es válida; si no, devuelve la grabación intacta. */
export function cambiarEstado(g: Grabacion, estado: EstadoGrabacion, extra: Partial<Grabacion> = {}): Grabacion {
  if (g.estado === estado) return { ...g, ...extra, estado }
  if (!TRANSICIONES[g.estado].includes(estado)) return g
  return { ...g, ...extra, estado }
}

/**
 * Al abrir la app: una grabación que quedó en grabando/pausada/transcribiendo
 * sin proceso vivo pasa a pendiente (el audio se conserva y se puede
 * transcribir). Las transcritas y las de error quedan como están.
 */
export function reconciliarAlAbrir(g: Grabacion, grabandoAhora: boolean): Grabacion {
  if (grabandoAhora) return g
  if (g.estado === 'transcribiendo' && g.texto?.trim()) {
    // Se cerró durante una re-transcripción: el texto anterior sigue válido.
    return { ...g, estado: 'transcrita', error: undefined }
  }
  if (g.estado === 'grabando' || g.estado === 'pausada' || g.estado === 'transcribiendo') {
    return { ...g, estado: 'pendiente', error: undefined }
  }
  return g
}

/** ¿Se puede transcribir por primera vez o reintentar tras un fallo? */
export function puedeTranscribir(g: Grabacion): boolean {
  return g.estado === 'pendiente' || g.estado === 'error'
}

/** ¿Se puede volver a transcribir una grabación ya transcrita? */
export function puedeVolverATranscribir(g: Grabacion): boolean {
  return g.estado === 'transcrita'
}

/** Texto listo para insertar sin duplicar: transcrita y aún no insertada. */
export function textoPendienteDeInsertar(g: Grabacion): string | null {
  if (g.estado === 'transcrita' && !g.insertada && g.texto?.trim()) return g.texto.trim()
  return null
}

export function esGrabacionValida(datos: unknown): datos is Grabacion {
  if (!datos || typeof datos !== 'object') return false
  const g = datos as Record<string, unknown>
  return (
    typeof g.id === 'string' &&
    typeof g.archivo === 'string' &&
    typeof g.creadaEn === 'string' &&
    typeof g.duracionSeg === 'number' &&
    typeof g.estado === 'string' &&
    g.estado in TRANSICIONES
  )
}

// ── Persistencia (Filesystem, Directory.Documents) ──────────────────────────
// Import dinámico: en web este módulo no debe cargar el plugin nativo.

async function fs() {
  const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
  return { Filesystem, Directory, Encoding }
}

export async function asegurarCarpetaGrabaciones(): Promise<void> {
  const { Filesystem, Directory } = await fs()
  try {
    await Filesystem.mkdir({ path: CARPETA_GRABACIONES, directory: Directory.Documents, recursive: true })
  } catch {
    // Ya existe: mkdir rechaza en ese caso; no es un error.
  }
}

/** Ruta absoluta (file://…) de un archivo de grabación, para el plugin nativo. */
export async function uriAbsolutaGrabacion(archivo: string): Promise<string> {
  const { Filesystem, Directory } = await fs()
  const { uri } = await Filesystem.getUri({ path: `${CARPETA_GRABACIONES}/${archivo}`, directory: Directory.Documents })
  return uri
}

export async function guardarMetadatos(g: Grabacion): Promise<void> {
  const { Filesystem, Directory, Encoding } = await fs()
  await asegurarCarpetaGrabaciones()
  await Filesystem.writeFile({
    path: rutaMetadatos(g.id),
    data: JSON.stringify(g, null, 2),
    directory: Directory.Documents,
    encoding: Encoding.UTF8,
    recursive: true,
  })
}

export async function listarGrabaciones(): Promise<Grabacion[]> {
  const { Filesystem, Directory, Encoding } = await fs()
  let nombres: string[] = []
  try {
    const { files } = await Filesystem.readdir({ path: CARPETA_GRABACIONES, directory: Directory.Documents })
    nombres = files.map((f) => (typeof f === 'string' ? f : f.name))
  } catch {
    return []
  }
  const grabaciones: Grabacion[] = []
  for (const nombre of nombres.filter((n) => n.endsWith('.json'))) {
    try {
      const { data } = await Filesystem.readFile({
        path: `${CARPETA_GRABACIONES}/${nombre}`,
        directory: Directory.Documents,
        encoding: Encoding.UTF8,
      })
      const datos = JSON.parse(typeof data === 'string' ? data : await (data as Blob).text())
      if (esGrabacionValida(datos)) grabaciones.push(datos)
    } catch {
      // Metadatos ilegibles: se ignora esa entrada, el audio no se toca.
    }
  }
  return grabaciones.sort((a, b) => b.creadaEn.localeCompare(a.creadaEn))
}

/** Lee el audio como ArrayBuffer para decodificarlo a PCM 16 kHz. */
export async function leerAudioGrabacion(g: Grabacion): Promise<ArrayBuffer> {
  const { Filesystem, Directory } = await fs()
  const { data } = await Filesystem.readFile({ path: rutaAudio(g), directory: Directory.Documents })
  if (typeof data !== 'string') return (data as Blob).arrayBuffer()
  return base64ABuffer(data)
}

/**
 * Copia un audio subido a la carpeta de grabaciones por trozos, sin tocar
 * el archivo original y sin cargar archivos grandes enteros en memoria.
 * El trozo es múltiplo de 3 para que el base64 de cada trozo sea exacto.
 */
export async function guardarAudioSubido(
  g: Grabacion,
  archivo: Blob,
  alProgreso?: (fraccion: number) => void,
): Promise<void> {
  const { Filesystem, Directory } = await fs()
  await asegurarCarpetaGrabaciones()
  const TROZO = 3 * 1024 * 1024
  let escrito = 0
  let primero = true
  while (escrito < archivo.size || primero) {
    const trozo = archivo.slice(escrito, Math.min(archivo.size, escrito + TROZO))
    const datos = bufferABase64(await trozo.arrayBuffer())
    if (primero) {
      await Filesystem.writeFile({ path: rutaAudio(g), data: datos, directory: Directory.Documents, recursive: true })
      primero = false
    } else {
      await Filesystem.appendFile({ path: rutaAudio(g), data: datos, directory: Directory.Documents })
    }
    escrito += trozo.size
    alProgreso?.(archivo.size ? escrito / archivo.size : 1)
    if (archivo.size === 0) break
  }
}

/** Borrado manual explícito (solo lo llama la interfaz tras confirmar). */
export async function borrarGrabacion(g: Grabacion): Promise<void> {
  const { Filesystem, Directory } = await fs()
  for (const path of [rutaAudio(g), rutaMetadatos(g.id)]) {
    try {
      await Filesystem.deleteFile({ path, directory: Directory.Documents })
    } catch {
      // Si ya no existe, el borrado igualmente se da por hecho.
    }
  }
}

export function base64ABuffer(base64: string): ArrayBuffer {
  const binario = atob(base64)
  const bytes = new Uint8Array(binario.length)
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i)
  return bytes.buffer
}

export function bufferABase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let binario = ''
  const TROZO = 0x8000
  for (let i = 0; i < bytes.length; i += TROZO) {
    binario += String.fromCharCode(...bytes.subarray(i, i + TROZO))
  }
  return btoa(binario)
}
