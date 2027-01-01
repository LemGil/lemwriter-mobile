import { describe, expect, it } from 'vitest'
import { flushLocalStore, getOfflineProjects, initLocalStore, saveOrUpdateOfflineProject } from '../localStore'
import { carpetaRaizGuardada, FolderStore } from '../folderStore'
import { MemoryFsAdapter } from '../fsAdapter'

class AdaptadorConFalloDeEscritura extends MemoryFsAdapter {
  fallar = true

  async writeFile(path: string, data: string): Promise<void> {
    if (this.fallar && path.endsWith('/proyecto.json')) {
      throw new Error('DISK_FULL')
    }
    await super.writeFile(path, data)
  }
}

describe('persistencia de LemWriter Local', () => {
  it('no confirma una escritura fallida y permite reintentarla', async () => {
    const fs = new AdaptadorConFalloDeEscritura()
    await initLocalStore(fs)

    const proyecto = {
      id: 'local_proj_persistence_test',
      title: 'Sermón de prueba',
      type: 'sermon',
      created_at: '2026-12-30T00:00:00.000Z',
      updated_at: '2026-12-30T00:00:00.000Z'
    }

    saveOrUpdateOfflineProject(proyecto)
    await expect(flushLocalStore()).rejects.toThrow('DISK_FULL')
    expect(getOfflineProjects()).toContainEqual(expect.objectContaining({ id: proyecto.id }))

    fs.fallar = false
    saveOrUpdateOfflineProject(proyecto)
    await expect(flushLocalStore()).resolves.toBeUndefined()

    const persistidos = await new FolderStore(fs, carpetaRaizGuardada()).listarProyectos()
    expect(persistidos).toContainEqual(expect.objectContaining({ id: proyecto.id }))
  })
})
