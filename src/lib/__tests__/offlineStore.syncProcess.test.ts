import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  processOfflineSyncQueue,
  getPendingSyncQueue,
  addPendingSyncAction,
  getPendingConflicts,
  __resetOfflineStoreMemoryCachesForTests
} from '../offlineStore'
import * as supabaseModule from '../supabase'
import { triggerOnline, triggerOffline } from '../../../test/vitest.setup'

vi.mock('../indexedDbStore', () => ({
  idbGetAllProjects: vi.fn().mockResolvedValue([]),
  idbSaveProject: vi.fn().mockResolvedValue(undefined),
  idbSaveAllProjects: vi.fn().mockResolvedValue(undefined),
  idbDeleteProject: vi.fn().mockResolvedValue(undefined),
  idbGetSections: vi.fn().mockResolvedValue([]),
  idbSaveSections: vi.fn().mockResolvedValue(undefined),
  idbDeleteSection: vi.fn().mockResolvedValue(undefined),
  idbGetSyncQueue: vi.fn().mockResolvedValue([]),
  idbSaveSyncQueue: vi.fn().mockResolvedValue(undefined),
  idbGetConflicts: vi.fn().mockResolvedValue([]),
  idbSaveConflict: vi.fn().mockResolvedValue(undefined),
  idbDeleteConflict: vi.fn().mockResolvedValue(undefined),
  idbClearConflicts: vi.fn().mockResolvedValue(undefined),
  idbGetMeta: vi.fn().mockResolvedValue(null),
  idbSetMeta: vi.fn().mockResolvedValue(undefined),
  migrateFromLocalStorageToIndexedDB: vi.fn().mockResolvedValue({ migrated: false, projectsCount: 0, sectionsCount: 0 }),
  getStorageQuotaInfo: vi.fn().mockResolvedValue({ estimated: 0, usage: 0, quota: 0 }),
  requestPersistentStorage: vi.fn().mockResolvedValue(true),
}))

// Cadena de Supabase configurable por test: cada llamada a from() devuelve
// un builder cuyos métodos registran la llamada y resuelven según lo
// configurado con configurarSupabase().
type Respuesta = { data?: unknown; error?: unknown }
let respuestaSingle: Respuesta = { data: null, error: null }
let respuestaUpdate: Respuesta = { error: null }

const llamadas: Array<{ tabla: string; op: string; args: unknown[] }> = []

function configurarSupabase(opts: { single?: Respuesta; update?: Respuesta } = {}) {
  respuestaSingle = opts.single ?? { data: null, error: null }
  respuestaUpdate = opts.update ?? { error: null }
  llamadas.length = 0
}

vi.mock('../supabase', () => ({
  supabase: {
    from: vi.fn((tabla: string) => {
      const builder: any = {
        select: vi.fn((...a: unknown[]) => { llamadas.push({ tabla, op: 'select', args: a }); return builder }),
        insert: vi.fn((...a: unknown[]) => { llamadas.push({ tabla, op: 'insert', args: a }); return builder }),
        update: vi.fn((...a: unknown[]) => { llamadas.push({ tabla, op: 'update', args: a }); return builder }),
        delete: vi.fn((...a: unknown[]) => { llamadas.push({ tabla, op: 'delete', args: a }); return builder }),
        eq: vi.fn((...a: unknown[]) => { llamadas.push({ tabla, op: 'eq', args: a }); return builder }),
        order: vi.fn((...a: unknown[]) => builder),
        single: vi.fn(async () => respuestaSingle),
        then: vi.fn((cb: (v: Respuesta) => void) => cb(respuestaUpdate)),
      }
      return builder
    }),
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null })
    }
  }
}))

const mockSupabase = supabaseModule.supabase as any

describe('offlineStore - Sync Process', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    __resetOfflineStoreMemoryCachesForTests()
    configurarSupabase()
    triggerOnline()
  })

  describe('processOfflineSyncQueue', () => {
    it('returns early if offline', async () => {
      addPendingSyncAction('CREATE_PROJECT', { id: 'local_proj_1', title: 'T', type: 'sermon' })
      triggerOffline()
      const result = await processOfflineSyncQueue()
      expect(result.syncedCount).toBe(0)
      expect(mockSupabase.from).not.toHaveBeenCalled()
    })

    it('returns early if queue empty', async () => {
      const result = await processOfflineSyncQueue()
      expect(result).toEqual({ syncedCount: 0, errors: 0 })
    })

    it('processes CREATE_PROJECT action', async () => {
      const newProject = { id: 'server-proj-1', title: 'New Project', type: 'sermon', user_id: 'user-123' }
      configurarSupabase({ single: { data: newProject, error: null } })
      addPendingSyncAction('CREATE_PROJECT', newProject)

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      expect(result.errors).toBe(0)
      expect(llamadas.some((l) => l.tabla === 'lw_proyectos' && l.op === 'insert')).toBe(true)
      expect(getPendingSyncQueue().length).toBe(0)
    })

    it('processes UPDATE_PROJECT action', async () => {
      configurarSupabase({ update: { error: null } })
      addPendingSyncAction('UPDATE_PROJECT', { id: 'server-proj-1', title: 'Updated Title', type: 'estudio' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      expect(result.errors).toBe(0)
      const upd = llamadas.find((l) => l.op === 'update')
      expect(upd?.args[0]).toEqual(expect.objectContaining({ title: 'Updated Title', type: 'estudio' }))
    })

    it('skips remote UPDATE_PROJECT for local_ IDs but removes it from queue', async () => {
      addPendingSyncAction('UPDATE_PROJECT', { id: 'local_proj_123', title: 'Updated Title' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(0)
      expect(mockSupabase.from).not.toHaveBeenCalled()
      expect(getPendingSyncQueue().length).toBe(0)
    })

    it('processes DELETE_PROJECT action', async () => {
      addPendingSyncAction('DELETE_PROJECT', { id: 'server-proj-1' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      expect(llamadas.some((l) => l.tabla === 'lw_secciones' && l.op === 'delete')).toBe(true)
      expect(llamadas.some((l) => l.tabla === 'lw_proyectos' && l.op === 'delete')).toBe(true)
    })

    it('processes CREATE_SECTION action', async () => {
      configurarSupabase({ single: { data: { id: 'server-sec-1' }, error: null } })
      addPendingSyncAction('CREATE_SECTION', {
        id: 'server-sec-1', project_id: 'server-proj-1', title: 'Sección', content: '<p>x</p>', order_index: 0
      })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      expect(result.errors).toBe(0)
      expect(llamadas.some((l) => l.tabla === 'lw_secciones' && l.op === 'insert')).toBe(true)
    })

    it('counts errors and keeps the action in queue when insert fails', async () => {
      configurarSupabase({ single: { data: null, error: { message: 'boom' } } })
      addPendingSyncAction('CREATE_PROJECT', { id: 'server-proj-1', title: 'T', type: 'sermon' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(0)
      expect(result.errors).toBe(1)
      expect(getPendingSyncQueue().length).toBe(1)
    })

    it('dispatches lw:sync-status events and updates last sync timestamp', async () => {
      configurarSupabase({ update: { error: null } })
      addPendingSyncAction('UPDATE_PROJECT', { id: 'server-proj-1', title: 'T', type: 'sermon' })
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent')

      await processOfflineSyncQueue()

      const tipos = dispatchSpy.mock.calls.map((c) => (c[0] as CustomEvent).type)
      expect(tipos).toContain('lw:sync-status')
      expect(localStorage.getItem('lw_offline_last_sync_time')).not.toBeNull()
    })

    it('processes DELETE_SECTION action', async () => {
      addPendingSyncAction('DELETE_SECTION', { id: 'server-sec-1' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      expect(llamadas.some((l) => l.tabla === 'lw_secciones' && l.op === 'delete')).toBe(true)
    })

    it('processes REORDER_SECTIONS action', async () => {
      addPendingSyncAction('REORDER_SECTIONS', {
        sections: [
          { id: 'server-sec-1', order_index: 1 },
          { id: 'local_sec_1', order_index: 0 },
        ]
      })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      const updates = llamadas.filter((l) => l.op === 'update')
      expect(updates.length).toBe(1)
      expect(updates[0].args[0]).toEqual({ order_index: 1 })
    })
  })

  describe('UPDATE_SECTION conflict re-check', () => {
    const base = '2026-01-01T10:00:00.000Z'
    const payloadBase = {
      id: 'server-sec-1',
      projectId: 'server-proj-1',
      projectTitle: 'Proyecto',
      title: 'Sección',
      base_updated_at: base,
      client_updated_at: base,
    }

    it('detects conflict when remote newer than base and content differs', async () => {
      configurarSupabase({
        single: { data: { id: 'server-sec-1', project_id: 'server-proj-1', title: 'Sección', content: '<p>remoto</p>', updated_at: '2026-01-01T11:00:00.000Z' }, error: null },
        update: { error: null },
      })
      addPendingSyncAction('UPDATE_SECTION', { ...payloadBase, content: '<p>local</p>' })

      const result = await processOfflineSyncQueue()

      expect(getPendingConflicts().length).toBe(1)
      expect(getPendingConflicts()[0].sectionId).toBe('server-sec-1')
      expect(result.syncedCount).toBe(0)
      expect(getPendingSyncQueue().length).toBe(0)
    })

    it('proceeds with update if remote not newer than base', async () => {
      configurarSupabase({
        single: { data: { id: 'server-sec-1', project_id: 'server-proj-1', title: 'Sección', content: '<p>remoto</p>', updated_at: '2026-01-01T09:00:00.000Z' }, error: null },
        update: { error: null },
      })
      addPendingSyncAction('UPDATE_SECTION', { ...payloadBase, content: '<p>local</p>' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      expect(getPendingConflicts().length).toBe(0)
    })

    it('proceeds with update if content identical despite remote newer', async () => {
      configurarSupabase({
        single: { data: { id: 'server-sec-1', project_id: 'server-proj-1', title: 'Sección', content: '<p>igual</p>', updated_at: '2026-01-01T11:00:00.000Z' }, error: null },
        update: { error: null },
      })
      addPendingSyncAction('UPDATE_SECTION', { ...payloadBase, content: '<p>igual</p>' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(1)
      expect(getPendingConflicts().length).toBe(0)
    })

    it('handles local_ IDs by skipping conflict check and remote update', async () => {
      addPendingSyncAction('UPDATE_SECTION', { ...payloadBase, id: 'local_sec_1', content: '<p>local</p>' })

      const result = await processOfflineSyncQueue()

      expect(result.syncedCount).toBe(0)
      expect(mockSupabase.from).not.toHaveBeenCalled()
      expect(getPendingConflicts().length).toBe(0)
      expect(getPendingSyncQueue().length).toBe(0)
    })
  })
})
