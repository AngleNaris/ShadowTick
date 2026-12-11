export interface DesktopAiLine {
  id: string
  text: string
  startMs?: number
  endMs?: number
  units?: Array<{ id: string; text: string }>
}

export interface DesktopAiAlignment {
  id: string
  startMs: number
  endMs: number
  confidence: number
}

export interface DesktopAiRequest {
  mode?: 'word'
  requestId: string
  mediaPath: string
  durationMs: number
  lines: DesktopAiLine[]
}

export interface DesktopAiResult {
  results?: Array<{ id: string; words: import('../types').LyricWord[] }>
  failures?: Array<{ id: string; error: string }>
  words?: import('../types').LyricWord[]
  aligned: DesktopAiAlignment[]
  backend: string
  language?: 'zh' | 'en' | 'ja' | 'ko' | 'auto'
  warnings?: string[]
}

export interface DesktopAiProgress {
  wordResult?: { id: string; words: import('../types').LyricWord[] }
  requestId: string
  progress: number
  message: string
}

export interface DesktopAppInfo {
  name: string
  version: string
}

export interface DesktopUpdateStatus {
  status: 'available' | 'up-to-date' | 'no-release'
  currentVersion: string
  latestVersion?: string
  releaseUrl: string
}

export interface DesktopModelPackage {
  id: 'separator' | 'whisper' | 'sofa' | 'sofa-en' | 'sofa-ja' | 'sofa-ko'
  name: string
  description: string
  size: number
  ready: boolean
  verified?: boolean
  corrupt?: boolean
  required: boolean
  languages?: ReadonlyArray<'zh' | 'en' | 'ja' | 'ko'>
}

export interface DesktopModelStatus {
  modelRoot: string
  downloading: boolean
  packages: DesktopModelPackage[]
}

export interface DesktopModelProgress {
  progress: number
  message: string
  packageId: string
}

interface ShadowtickDesktopBridge {
  onFlushRequest: (flush: () => Promise<boolean>) => () => void
  decodePreview: (id: string, path: string, seconds: number) => Promise<{ samples: Float32Array; sampleRate: number }>
  cancelPreview: (id: string) => Promise<void>
  cancelModelDownload: () => Promise<void>
  getPathForFile: (file: File) => string
  selectMediaFile: () => Promise<string>
  getAppInfo: () => Promise<DesktopAppInfo>
  checkForUpdates: () => Promise<DesktopUpdateStatus>
  openReleases: () => Promise<void>
  getModelStatus: () => Promise<DesktopModelStatus>
  downloadModels: (ids: string[]) => Promise<DesktopModelStatus>
  alignLyrics: (request: DesktopAiRequest) => Promise<DesktopAiResult>
  cancelAlignment: (requestId: string) => Promise<void>
  onModelProgress: (listener: (progress: DesktopModelProgress) => void) => () => void
  onAiProgress: (listener: (progress: DesktopAiProgress) => void) => () => void
}

declare global {
  interface Window {
    shadowtickDesktop?: ShadowtickDesktopBridge
  }
}

export const getDesktopMediaPath = (file: File) => {
  try {
    return window.shadowtickDesktop?.getPathForFile(file) ?? ''
  } catch {
    return ''
  }
}

export const hasDesktopAi = () =>
  typeof window.shadowtickDesktop?.alignLyrics === 'function'
