import type { LyricLine, WaveformChannels } from '../types'

const DB_NAME = 'shadow-lrc'
const DB_VERSION = 3
const LEGACY_STORE = 'recent-sessions'
const META_STORE = 'session-meta'
const RESOURCE_STORE = 'session-resources'
const SUMMARY_INDEX = 'summary'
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
  mediaBlob: Blob | null
  mediaPath?: string
  waveform: WaveformChannels | number[]
  spectrum?: number[][]
  waveformMode: 'mix' | 'voice'
  globalOffsetMs: number
  snapMs: number
  wordZoom?: number
  precisionMode?: 'line' | 'word'
  snapEnabled?: boolean
}

export type RecentSessionSummary = Pick<StoredSession, 'id' | 'updatedAt' | 'outputBaseName' | 'mediaName' | 'mediaKind'>
type Resources = Pick<StoredSession, 'mediaBlob' | 'waveform' | 'spectrum'>
type Metadata = Omit<StoredSession, keyof Resources> & { resourceKey: string }
const savedResources = new Map<string, Resources & { resourceKey: string }>()
let saveQueue: Promise<void> = Promise.resolve()

const openDatabase = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(DB_NAME, DB_VERSION)
  request.onerror = () => reject(request.error)
  request.onupgradeneeded = () => {
    const database = request.result
    for (const name of [LEGACY_STORE, META_STORE]) {
      const store = database.objectStoreNames.contains(name)
        ? request.transaction!.objectStore(name)
        : database.createObjectStore(name, { keyPath: 'id' })
      if (!store.indexNames.contains(SUMMARY_INDEX)) {
        store.createIndex(SUMMARY_INDEX, ['updatedAt', 'id', 'outputBaseName', 'mediaName', 'mediaKind'])
      }
    }
    if (!database.objectStoreNames.contains(RESOURCE_STORE)) database.createObjectStore(RESOURCE_STORE, { keyPath: 'id' })
  }
  request.onsuccess = () => resolve(request.result)
})

const completed = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => {
  transaction.oncomplete = () => resolve()
  transaction.onabort = () => reject(transaction.error ?? new Error('最近记录写入已中止'))
  transaction.onerror = () => reject(transaction.error ?? new Error('最近记录事务失败'))
})

// Read only index keys: listing recent projects must never deserialize media.
const readSummaries = (store: IDBObjectStore) => new Promise<RecentSessionSummary[]>((resolve, reject) => {
  const summaries: RecentSessionSummary[] = []
  const request = store.index(SUMMARY_INDEX).openKeyCursor(null, 'prev')
  request.onerror = () => reject(request.error)
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) { resolve(summaries); return }
    const [updatedAt, id, outputBaseName, mediaName, mediaKind] = cursor.key as [number, string, string, string, StoredSession['mediaKind']]
    summaries.push({ id, updatedAt, outputBaseName, mediaName, mediaKind })
    cursor.continue()
  }
})

const mergeSummaries = (modern: RecentSessionSummary[], legacy: RecentSessionSummary[]) =>
  [...new Map([...legacy, ...modern].map(item => [item.id, item])).values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)

export const listRecentSessions = async () => {
  const database = await openDatabase()
  try {
    const transaction = database.transaction([META_STORE, LEGACY_STORE], 'readonly')
    const [modern, legacy] = await Promise.all([
      readSummaries(transaction.objectStore(META_STORE)),
      readSummaries(transaction.objectStore(LEGACY_STORE)),
    ])
    return mergeSummaries(modern, legacy).slice(0, MAX_RECENT_SESSIONS)
  } finally { database.close() }
}

export const getRecentSession = async (id: string): Promise<StoredSession | undefined> => {
  const database = await openDatabase()
  try {
    const transaction = database.transaction([META_STORE, RESOURCE_STORE, LEGACY_STORE], 'readonly')
    const done = completed(transaction)
    let result: StoredSession | undefined
    const request = transaction.objectStore(META_STORE).get(id)
    request.onsuccess = () => {
      const meta = request.result as Metadata | undefined
      const resource = transaction.objectStore(meta ? RESOURCE_STORE : LEGACY_STORE).get(id)
      resource.onsuccess = () => {
        if (!meta) { result = resource.result; return }
        if (!resource.result) { transaction.abort(); return }
        const { resourceKey: _key, ...fields } = meta
        const { mediaBlob, waveform, spectrum } = resource.result as Resources
        result = { ...fields, mediaBlob, waveform, spectrum }
      }
    }
    await done
    return result
  } finally { database.close() }
}

const writeSession = async (session: StoredSession) => {
  const { mediaBlob, waveform, spectrum, ...fields } = session
  const previous = savedResources.get(session.id)
  const unchanged = previous?.mediaBlob === mediaBlob && previous.waveform === waveform && previous.spectrum === spectrum
  let resourceKey = unchanged ? previous.resourceKey : crypto.randomUUID()
  const database = await openDatabase()
  try {
    const transaction = database.transaction([META_STORE, RESOURCE_STORE, LEGACY_STORE], 'readwrite')
    const done = completed(transaction)
    const meta = transaction.objectStore(META_STORE)
    const old = meta.get(session.id)
    old.onsuccess = () => {
      try {
        // The persisted token also detects writes made by another app window.
        if (!unchanged || old.result?.resourceKey !== resourceKey) {
          resourceKey = crypto.randomUUID()
          transaction.objectStore(RESOURCE_STORE).put({ id: session.id, mediaBlob, waveform, spectrum })
        }
        meta.put({ ...fields, resourceKey })
        transaction.objectStore(LEGACY_STORE).delete(session.id)
        void Promise.all([readSummaries(meta), readSummaries(transaction.objectStore(LEGACY_STORE))]).then(([modern, legacy]) => {
          for (const item of mergeSummaries(modern, legacy).slice(MAX_RECENT_SESSIONS)) {
            for (const name of [META_STORE, RESOURCE_STORE, LEGACY_STORE]) transaction.objectStore(name).delete(item.id)
            savedResources.delete(item.id)
          }
        }).catch(() => { try { transaction.abort() } catch { /* Already aborted. */ } })
      } catch {
        // A synchronous clone/write failure must roll back the resource and metadata together.
        try { transaction.abort() } catch { /* The transaction was already aborted. */ }
      }
    }
    await done
    savedResources.set(session.id, { mediaBlob, waveform, spectrum, resourceKey })
    while (savedResources.size > MAX_RECENT_SESSIONS) savedResources.delete(savedResources.keys().next().value!)
  } finally { database.close() }
}

export const saveRecentSession = (session: StoredSession) => {
  const pending = saveQueue.then(() => writeSession(session))
  saveQueue = pending.catch(() => {})
  return pending
}
