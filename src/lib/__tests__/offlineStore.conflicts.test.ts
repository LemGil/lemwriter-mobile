import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  getPendingConflicts,
  saveConflict,
  removeConflict,
  __resetOfflineStoreMemoryCachesForTests
} from '../offlineStore'
import { createConflict } from '../../../test/vitest.setup'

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

describe('offlineStore - Conflicts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    __resetOfflineStoreMemoryCachesForTests()
  })

  describe('getPendingConflicts', () => {
    it('returns empty array initially', () => {
      expect(getPendingConflicts()).toEqual([])
    })

    it('returns only pending conflicts', () => {
      saveConflict(createConflict({ id: 'c1', sectionId: 's1', status: 'pending' }))
      saveConflict(createConflict({ id: 'c2', sectionId: 's2', status: 'resolved' }))
      saveConflict(createConflict({ id: 'c3', sectionId: 's3', status: 'pending' }))

      const pending = getPendingConflicts()
      expect(pending.map((c) => c.id)).toEqual(['c1', 'c3'])
    })

    it('loads conflicts from localStorage', () => {
      const conflicts = [
        createConflict({ id: 'c1', status: 'pending' }),
        createConflict({ id: 'c2', status: 'pending' }),
      ]
      localStorage.setItem('lw_offline_conflicts', JSON.stringify(conflicts))

      expect(getPendingConflicts().length).toBe(2)
    })
  })

  describe('saveConflict', () => {
    it('adds a new conflict and persists it', () => {
      saveConflict(createConflict({ id: 'c1', status: 'pending' }))

      expect(getPendingConflicts().length).toBe(1)
      const stored = JSON.parse(localStorage.getItem('lw_offline_conflicts') || '[]')
      expect(stored.length).toBe(1)
      expect(stored[0].id).toBe('c1')
    })

    it('replaces a conflict with the same id instead of duplicating it', () => {
      saveConflict(createConflict({ id: 'c1', status: 'pending', localContent: '<p>old</p>' }))
      saveConflict(createConflict({ id: 'c1', status: 'pending', localContent: '<p>new</p>' }))

      const pending = getPendingConflicts()
      expect(pending.length).toBe(1)
      expect(pending[0].localContent).toBe('<p>new</p>')
    })
  })

  describe('removeConflict', () => {
    it('removes the conflict with the given id', () => {
      saveConflict(createConflict({ id: 'c1', sectionId: 's1', status: 'pending' }))
      saveConflict(createConflict({ id: 'c2', sectionId: 's2', status: 'pending' }))

      removeConflict('c1')

      expect(getPendingConflicts().map((c) => c.id)).toEqual(['c2'])
    })

    it('does nothing for an unknown id', () => {
      saveConflict(createConflict({ id: 'c1', status: 'pending' }))
      removeConflict('no-existe')
      expect(getPendingConflicts().length).toBe(1)
    })
  })
})
