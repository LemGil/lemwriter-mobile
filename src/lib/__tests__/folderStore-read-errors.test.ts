import { describe, expect, it } from 'vitest'
import { FolderStore } from '../folderStore'
import { MemoryFsAdapter } from '../fsAdapter'

class AdaptadorConFalloDeLectura extends MemoryFsAdapter {
  async readdir(path: string): Promise<string[]> {
    if (path.startsWith('LemWriter/')) {
      throw new Error('EACCES')
    }
    return super.readdir(path)
  }
}

class AdaptadorConFalloDeLecturaDeSecciones extends MemoryFsAdapter {
  rutaConError = ''

  async readdir(path: string): Promise<string[]> {
    if (path === this.rutaConError) {
      throw new Error('EACCES_SECCIONES')
    }
    return super.readdir(path)
  }
}

describe('lectura de proyectos locales', () => {
  it('devuelve una lista vacía cuando los directorios se leyeron correctamente y no tienen proyectos', async () => {
    const store = new FolderStore(new MemoryFsAdapter(), 'LemWriter')

    await expect(store.listarProyectos()).resolves.toEqual([])
  })

  it('propaga un error de lectura en vez de tratarlo como una carpeta vacía', async () => {
    const store = new FolderStore(new AdaptadorConFalloDeLectura(), 'LemWriter')

    await expect(store.listarProyectos()).rejects.toThrow('EACCES')
  })

  it('propaga un error al leer las secciones del proyecto', async () => {
    const fs = new AdaptadorConFalloDeLecturaDeSecciones()
    const store = new FolderStore(fs, 'LemWriter')
    const proyecto = await store.crearProyecto('sermon', 'Proyecto con error de lectura')
    fs.rutaConError = `LemWriter/${proyecto.carpeta}`

    await expect(store.listarSecciones(proyecto.id)).rejects.toThrow('EACCES_SECCIONES')
  })

  it('no oculta una carpeta de proyecto si no puede leer su archivo de metadatos', async () => {
    const fs = new MemoryFsAdapter()
    const store = new FolderStore(fs, 'LemWriter')
    const proyecto = await store.crearProyecto('sermon', 'Proyecto sin metadatos')
    await fs.removeFile(`LemWriter/${proyecto.carpeta}/proyecto.json`)

    await expect(store.listarProyectos()).rejects.toThrow('ENOENT')
  })
})
