export interface DesktopAiLine {
  id: string
  text: string
}

export interface DesktopAiAlignment {
  id: string
  startMs: number
  endMs: number
  confidence: number
}

export interface DesktopAiRequest {
  requestId: string
  mediaPath: string
  durationMs: number
  lines: DesktopAiLine[]
}

export interface DesktopAiResult {
  aligned: DesktopAiAlignment[]
  backend: string
  language?: 'zh' | 'en' | 'ja' | 'ko' | 'auto'
  warnings?: string[]
}

export interface DesktopAiProgress {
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
  required: boolean
  languages?: Array<'zh' | 'en' | 'ja' | 'ko'>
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
  getPathForFile: (file: File) => string
  selectMediaFile: () => Promise<string>
  getAppInfo: () => Promise<DesktopAppInfo>
  checkForUpdates: () => Promise<DesktopUpdateStatus>
  openReleases: () => Promise<void>
  getModelStatus: () => Promise<DesktopModelStatus>
  downloadModels: (ids: string[]) => Promise<DesktopModelStatus>
  alignLyrics: (request: DesktopAiRequest) => Promise<DesktopAiResult>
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
