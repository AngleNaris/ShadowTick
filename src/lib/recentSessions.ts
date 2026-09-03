import type { LyricLine, WaveformChannels } from '../types'

const DB_NAME = 'shadow-lrc'
const DB_VERSION = 1
const STORE_NAME = 'recent-sessions'
const MAX_RECENT_SESSIONS = 5

export interface StoredSession {
  id: string
  updatedAt: number
  outputBaseName: string
  pasteText: string
  lines: LyricLine[]
  timedIds: string[]
  selectedId?: string
  currentTimeMs: number
  durationMs: number
  playbackRate: number
  mediaName: string
  mediaKind: 'audio' | 'video'
  mediaBlob: Blob
  mediaPath?: string
  waveform: WaveformChannels | number[]
  spectrum?: number[][]
  waveformMode: 'mix' | 'voice'
  globalOffsetMs: number
  snapMs: number
  snapEnabled?: boolean
}

export type RecentSessionSummary = Pick<
  StoredSession,
  'id' | 'updatedAt' | 'outputBaseName' | 'mediaName' | 'mediaKind'
>

const openDatabase = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onerror = () => reject(request.error)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
  })

const runTransaction = async <T>(
  mode: IDBTransactionMode,
  action: (
    store: IDBObjectStore,
    resolve: (value: T) => void,
    reject: (reason?: unknown) => void,
  ) => void,
) => {
  const database = await openDatabase()
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode)
    const store = transaction.objectStore(STORE_NAME)
    transaction.oncomplete = () => database.close()
    transaction.onerror = () => {
      database.close()
      reject(transaction.error)
    }
    action(store, resolve, reject)
  })
}

export const listRecentSessions = () =>
  runTransaction<RecentSessionSummary[]>('readonly', (store, resolve, reject) => {
    const request = store.getAll()
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      resolve(
        (request.result as StoredSession[])
          .sort((left, right) => right.updatedAt - left.updatedAt)
          .slice(0, MAX_RECENT_SESSIONS)
          .map(({ id, updatedAt, outputBaseName, mediaName, mediaKind }) => ({
            id,
            updatedAt,
            outputBaseName,
            mediaName,
            mediaKind,
          })),
      )
    }
  })

export const getRecentSession = (id: string) =>
  runTransaction<StoredSession | undefined>('readonly', (store, resolve, reject) => {
    const request = store.get(id)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result as StoredSession | undefined)
  })

export const saveRecentSession = async (session: StoredSession) => {
  await runTransaction<void>('readwrite', (store, resolve, reject) => {
    const request = store.put(session)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve()
  })

  const recent = await listRecentSessions()
  await runTransaction<void>('readwrite', (store, resolve, reject) => {
    const request = store.getAllKeys()
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const retained = new Set(recent.map((item) => item.id))
      ;(request.result as IDBValidKey[]).forEach((key) => {
        if (!retained.has(String(key))) store.delete(key)
      })
      resolve()
    }
  })
}
