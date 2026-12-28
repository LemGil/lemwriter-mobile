import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  getPendingSyncQueue,
  addPendingSyncAction,
  removePendingSyncAction,
  clearPendingSyncQueue,
  __resetOfflineStoreMemoryCachesForTests
} from '../offlineStore'
import * as idb from '../indexedDbStore'
import { resetAllMocks } from '../../../test/vitest.setup'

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

describe('offlineStore - Sync Queue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    __resetOfflineStoreMemoryCachesForTests()
  })

  const createAction = (overrides: any = {}) => ({
    id: `sync_${Date.now()}_${Math.random().toString(36).substr(2, 8)}`,
    type: 'UPDATE_SECTION' as const,
    payload: { id: 'section-1', content: '<p>Test</p>' },
    timestamp: Date.now(),
    ...overrides
  })

  describe('getPendingSyncQueue', () => {
    it('returns empty array initially', () => {
      const queue = getPendingSyncQueue()
      expect(queue).toEqual([])
    })

    it('loads from localStorage preserving stored order', () => {
      const action1 = createAction({ id: 'a1', timestamp: 1000 })
      const action2 = createAction({ id: 'a2', timestamp: 2000 })
      const action3 = createAction({ id: 'a3', timestamp: 1500 })
      
      localStorage.setItem('lw_offline_pending_sync_queue', JSON.stringify([action1, action2, action3]))
      
      const queue = getPendingSyncQueue()
      expect(queue.length).toBe(3)
      // La cola se procesa en orden de inserción; getPendingSyncQueue no reordena.
      expect(queue.map((a) => a.id)).toEqual(['a1', 'a2', 'a3'])
    })

    it('caches in memory', () => {
      const action = createAction()
      localStorage.setItem('lw_offline_pending_sync_queue', JSON.stringify([action]))
      
      const q1 = getPendingSyncQueue()
      const q2 = getPendingSyncQueue()
      expect(q1).toBe(q2)
    })
  })

  describe('addPendingSyncAction', () => {
    it('adds action to queue and persists', () => {
      const action = { type: 'CREATE_PROJECT' as const, payload: { title: 'New Project' } }
      addPendingSyncAction(action.type, action.payload)
      
      const queue = getPendingSyncQueue()
      expect(queue.length).toBe(1)
      expect(queue[0].type).toBe('CREATE_PROJECT')
      expect(queue[0].payload).toEqual(action.payload)
      expect(idb.idbSaveSyncQueue).toHaveBeenCalled()
    })

    it('dispatches lw:pending-sync-change event', () => {
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent')
      addPendingSyncAction('UPDATE_SECTION', { id: 's1' })
      
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'lw:pending-sync-change' })
      )
    })

    describe('UPDATE_SECTION deduplication', () => {
      it('replaces existing UPDATE_SECTION for same section id', () => {
        // Add first update
        addPendingSyncAction('UPDATE_SECTION', { id: 'section-1', content: '<p>First</p>' })
        expect(getPendingSyncQueue().length).toBe(1)
        
        // Add second update for same section
        addPendingSyncAction('UPDATE_SECTION', { id: 'section-1', content: '<p>Second</p>' })
        
        const queue = getPendingSyncQueue()
        expect(queue.length).toBe(1) // Not 2!
        expect(queue[0].payload.content).toBe('<p>Second</p>') // Latest wins
      })

      it('does not deduplicate different section ids', () => {
        addPendingSyncAction('UPDATE_SECTION', { id: 'section-1', content: '<p>1</p>' })
        addPendingSyncAction('UPDATE_SECTION', { id: 'section-2', content: '<p>2</p>' })
        
        expect(getPendingSyncQueue().length).toBe(2)
      })

      it('does not deduplicate non-UPDATE_SECTION actions', () => {
        addPendingSyncAction('UPDATE_SECTION', { id: 'section-1', content: '<p>1</p>' })
        addPendingSyncAction('CREATE_SECTION', { id: 'section-1', title: 'New' })
        
        expect(getPendingSyncQueue().length).toBe(2)
      })

      it('preserves timestamp of latest action', () => {
        vi.useFakeTimers()
        addPendingSyncAction('UPDATE_SECTION', { id: 'section-1', content: '<p>First</p>' })
        const firstTimestamp = getPendingSyncQueue()[0].timestamp
        
        // Wait a bit to ensure different timestamp
        vi.advanceTimersByTime(10)
        
        addPendingSyncAction('UPDATE_SECTION', { id: 'section-1', content: '<p>Second</p>' })
        const secondTimestamp = getPendingSyncQueue()[0].timestamp
        
        expect(secondTimestamp).toBeGreaterThanOrEqual(firstTimestamp)
        vi.useRealTimers()
      })
    })
  })

  describe('removePendingSyncAction', () => {
    it('removes specific action by id', () => {
      const action1 = createAction({ id: 'remove-me' })
      const action2 = createAction({ id: 'keep-me' })
      localStorage.setItem('lw_offline_pending_sync_queue', JSON.stringify([action1, action2]))
      
      removePendingSyncAction('remove-me')
      
      const queue = getPendingSyncQueue()
      expect(queue.length).toBe(1)
      expect(queue[0].id).toBe('keep-me')
    })

    it('dispatches lw:pending-sync-change event', () => {
      const action = createAction({ id: 'to-remove' })
      localStorage.setItem('lw_offline_pending_sync_queue', JSON.stringify([action]))
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent')
      
      removePendingSyncAction('to-remove')
      
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'lw:pending-sync-change' })
      )
    })
  })

  describe('clearPendingSyncQueue', () => {
    it('empties queue and clears localStorage', () => {
      localStorage.setItem('lw_offline_pending_sync_queue', JSON.stringify([createAction(), createAction()]))
      
      clearPendingSyncQueue()
      
      expect(getPendingSyncQueue()).toEqual([])
      expect(localStorage.getItem('lw_offline_pending_sync_queue')).toBeNull()
      expect(idb.idbSaveSyncQueue).toHaveBeenCalledWith([])
    })

    it('dispatches lw:pending-sync-change event', () => {
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent')
      clearPendingSyncQueue()
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'lw:pending-sync-change' })
      )
    })
  })
})