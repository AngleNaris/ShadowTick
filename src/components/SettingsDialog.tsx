import {
  Check,
  ChevronRight,
  CircleOff,
  Download,
  Info,
  MonitorCog,
  Palette,
  Settings,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type DesktopAppInfo,
  type DesktopModelProgress,
  type DesktopModelStatus,
} from '../lib/desktopAi'
import {
  DEFAULT_ACCENT,
  isHexColor,
  readAccentColor,
  readThemeMode,
  saveTheme,
  type ThemeMode,
} from '../lib/theme'
import { Button, IconButton } from './Ui'

type SettingsTab = 'models' | 'appearance' | 'about'

const ACCENT_PRESETS = [
  DEFAULT_ACCENT,
  '#ff5d73',
  '#3fd08f',
  '#f2c94c',
  '#b28cff',
  '#ff8a4c',
]
const SETTINGS_TABS = [
  ['models', MonitorCog, '模型'],
  ['appearance', Palette, '外观'],
  ['about', Info, '关于'],
] as const
const MODEL_PREVIEW = [
  { id: 'separator' as const, name: 'Kim Vocal 2', description: '人声分离', size: 66807219, ready: false, required: true },
  { id: 'whisper-zh' as const, name: 'Whisper 中文字符识别', description: '与其他语言共享多语种核心', size: 1621665983, ready: false, required: true, languages: ['zh'] as const },
  { id: 'whisper-en' as const, name: 'Whisper English 字符识别', description: '与其他语言共享多语种核心', size: 1621665983, ready: false, required: false, languages: ['en'] as const },
  { id: 'whisper-ja' as const, name: 'Whisper 日本語字符识别', description: '与其他语言共享多语种核心', size: 1621665983, ready: false, required: false, languages: ['ja'] as const },
  { id: 'whisper-ko' as const, name: 'Whisper 한국어字符识别', description: '与其他语言共享多语种核心', size: 1621665983, ready: false, required: false, languages: ['ko'] as const },
  { id: 'sofa' as const, name: 'SOFA Mandarin', description: '普通话歌声强制对齐（可选精修）', size: 376818394, ready: false, required: false, languages: ['zh'] as const },
]
const LANGUAGE_LABELS = {
  zh: '中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
} as const

const formatBytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : `${Math.round(bytes / 1024 ** 2)} MiB`

export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeTimerRef = useRef<number>()
  const [tab, setTab] = useState<SettingsTab>('models')
  const [closing, setClosing] = useState(false)
  const [appInfo, setAppInfo] = useState<DesktopAppInfo | null>(null)
  const [modelStatus, setModelStatus] = useState<DesktopModelStatus | null>(null)
  const [selectedModels, setSelectedModels] = useState<Set<string>>(new Set())
  const [modelProgress, setModelProgress] = useState<DesktopModelProgress | null>(null)
  const [modelError, setModelError] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [themeMode, setThemeModeState] = useState<ThemeMode>(readThemeMode)
  const [accent, setAccentState] = useState(readAccentColor)
  const [accentInput, setAccentInput] = useState(readAccentColor)
  const modelPackages = modelStatus?.packages ?? MODEL_PREVIEW
  const activeTabIndex = SETTINGS_TABS.findIndex(([id]) => id === tab)
  const paneClassName = (paneTab: SettingsTab) => {
    const paneIndex = SETTINGS_TABS.findIndex(([id]) => id === paneTab)
    const state = paneIndex < activeTabIndex
      ? 'is-before'
      : paneIndex > activeTabIndex
        ? 'is-after'
        : 'is-active'
    return `settings-pane ${state}`
  }

  const refreshDesktopState = useCallback(async () => {
    const bridge = window.shadowtickDesktop
    if (!bridge) return
    const [nextInfo, nextModels] = await Promise.all([
      bridge.getAppInfo(),
      bridge.getModelStatus(),
    ])
    setAppInfo(nextInfo)
    setModelStatus(nextModels)
    setSelectedModels(new Set(
      nextModels.packages
        .filter((item) => item.required && !item.ready)
        .map((item) => item.id),
    ))
    setDownloading(nextModels.downloading)
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      setClosing(false)
      dialog.showModal()
      void refreshDesktopState().catch((error) => setModelError(String(error)))
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open, refreshDesktopState])

  useEffect(() => {
    const bridge = window.shadowtickDesktop
    if (!bridge) return
    return bridge.onModelProgress((progress) => {
      setModelProgress(progress)
      setDownloading(progress.progress < 100)
    })
  }, [])

  useEffect(() => () => window.clearTimeout(closeTimerRef.current), [])

  const requestClose = () => {
    if (closing) return
    setClosing(true)
    closeTimerRef.current = window.setTimeout(() => {
      dialogRef.current?.close()
      setClosing(false)
      onOpenChange(false)
    }, 150)
  }

  const changeTab = (nextTab: SettingsTab) => {
    if (nextTab === tab) return
    setTab(nextTab)
  }

  const updateTheme = (mode: ThemeMode, nextAccent: string) => {
    setThemeModeState(mode)
    setAccentState(nextAccent)
    setAccentInput(nextAccent)
    saveTheme(mode, nextAccent)
  }

  const downloadSelected = async () => {
    if (!selectedModels.size || !window.shadowtickDesktop) return
    setDownloading(true)
    setModelError('')
    setModelProgress({ progress: 0, message: '正在准备下载', packageId: '' })
    try {
      const nextStatus = await window.shadowtickDesktop.downloadModels([...selectedModels])
      setModelStatus(nextStatus)
      setSelectedModels(new Set(
        nextStatus.packages
          .filter((item) => item.required && !item.ready)
          .map((item) => item.id),
      ))
    } catch (error) {
      setModelError(error instanceof Error ? error.message : String(error))
    } finally {
      setDownloading(false)
    }
  }

  return (
    <dialog
      id="app-settings-dialog"
      ref={dialogRef}
      className={`settings-dialog ${closing ? 'is-closing' : ''}`}
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault()
        requestClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <div className="settings-frame">
        <header className="settings-header">
          <div>
            <Settings size={18} />
            <h2 id="settings-title">设置</h2>
          </div>
          <IconButton label="关闭设置" onClick={requestClose}>
            <X size={17} />
          </IconButton>
        </header>

        <div className="settings-body">
          <nav className="settings-nav" aria-label="设置分类">
            {SETTINGS_TABS.map(([id, Icon, label]) => (
              <button
                key={id}
                className={tab === id ? 'is-active' : ''}
                aria-current={tab === id ? 'page' : undefined}
                onClick={() => changeTab(id)}
              >
                <Icon size={16} />
                <span>{label}</span>
                <ChevronRight size={14} />
              </button>
            ))}
          </nav>

          <section className="settings-content">
            <div
              className={paneClassName('models')}
              ref={(pane) => { if (pane) pane.inert = tab !== 'models' }}
              aria-hidden={tab !== 'models'}
            >
              <div className="settings-section-heading">
                <div>
                  <h3>本地模型</h3>
                  <p>模型下载到当前用户环境；四种语言共享一份 Whisper 核心。</p>
                </div>
                <span className="settings-count">
                  {modelPackages.filter((item) => item.ready).length} / {modelPackages.length}
                </span>
              </div>
              <div className="model-list">
                {modelPackages.map((modelPackage) => (
                  <label key={modelPackage.id} className="model-row">
                    <input
                      type="checkbox"
                      checked={modelPackage.ready || selectedModels.has(modelPackage.id)}
                      disabled={modelPackage.ready || downloading}
                      onChange={(event) => {
                        setSelectedModels((previous) => {
                          const next = new Set(previous)
                          if (event.target.checked) next.add(modelPackage.id)
                          else next.delete(modelPackage.id)
                          return next
                        })
                      }}
                    />
                    <span className="model-copy">
                      <strong>{modelPackage.name}</strong>
                      <small>{modelPackage.description} · {formatBytes(modelPackage.size)}</small>
                      {modelPackage.languages?.length ? (
                        <span className="model-languages" aria-label="支持语言">
                          {modelPackage.languages.map((language) => (
                            <span key={language}>{LANGUAGE_LABELS[language]}</span>
                          ))}
                        </span>
                      ) : null}
                    </span>
                    <span className={`model-state ${modelPackage.ready ? 'is-ready' : ''}`}>
                      {modelPackage.ready ? <Check size={14} /> : <CircleOff size={14} />}
                      {modelPackage.ready ? '已安装' : '未安装'}
                    </span>
                  </label>
                ))}
              </div>
              {modelProgress ? (
                <div className="model-progress" aria-live="polite">
                  <div>
                    <span>{modelProgress.message}</span>
                    <strong>{Math.round(modelProgress.progress)}%</strong>
                  </div>
                  <progress max="100" value={modelProgress.progress} />
                </div>
              ) : null}
              {modelError ? <p className="settings-error">{modelError}</p> : null}
              <div className="settings-actions">
                <span title={modelStatus?.modelRoot}>{modelStatus?.modelRoot ?? '仅桌面端可管理模型'}</span>
                <Button
                  variant="solid"
                  icon={<Download size={15} />}
                  disabled={!selectedModels.size || downloading || !window.shadowtickDesktop}
                  onClick={() => void downloadSelected()}
                >
                  {downloading ? '正在下载' : '下载所选模型'}
                </Button>
              </div>
            </div>

            <div
              className={paneClassName('appearance')}
              ref={(pane) => { if (pane) pane.inert = tab !== 'appearance' }}
              aria-hidden={tab !== 'appearance'}
            >
              <div className="settings-section-heading">
                <div>
                  <h3>主题</h3>
                  <p>界面颜色会立即应用并保存在本机。</p>
                </div>
              </div>
              <div className="setting-row">
                <div>
                  <strong>界面模式</strong>
                  <small>选择浅色或深色主题</small>
                </div>
                <div className="theme-mode" role="group" aria-label="界面模式">
                  {(['dark', 'light'] as const).map((mode) => (
                    <button
                      key={mode}
                      className={themeMode === mode ? 'is-active' : ''}
                      aria-pressed={themeMode === mode}
                      onClick={() => updateTheme(mode, accent)}
                    >
                      {mode === 'dark' ? '深色' : '浅色'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setting-row accent-setting">
                <div>
                  <strong>强调色</strong>
                  <small>用于选中、进度和主要操作</small>
                </div>
                <div className="accent-controls">
                  <div className="accent-swatches" aria-label="强调色预设">
                    {ACCENT_PRESETS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        className={accent === color ? 'is-active' : ''}
                        style={{ backgroundColor: color }}
                        aria-label={`强调色 ${color}`}
                        aria-pressed={accent === color}
                        onClick={() => updateTheme(themeMode, color)}
                      />
                    ))}
                  </div>
                  <label className="accent-custom">
                    <input
                      type="color"
                      value={accent}
                      aria-label="自定义强调色"
                      onChange={(event) => updateTheme(themeMode, event.target.value)}
                    />
                    <input
                      value={accentInput}
                      aria-label="强调色十六进制值"
                      maxLength={7}
                      onChange={(event) => setAccentInput(event.target.value)}
                      onBlur={() => {
                        if (isHexColor(accentInput)) updateTheme(themeMode, accentInput.toLowerCase())
                        else setAccentInput(accent)
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>

            <div
              className={paneClassName('about')}
              ref={(pane) => { if (pane) pane.inert = tab !== 'about' }}
              aria-hidden={tab !== 'about'}
            >
              <div className="settings-section-heading">
                <div>
                  <h3>关于 ShadowTick</h3>
                  <p>本地歌词打轴与歌声对齐工具。</p>
                </div>
              </div>
              <div className="about-list">
                <div className="setting-row">
                  <div><strong>应用版本</strong><small>当前安装版本</small></div>
                  <span>{appInfo ? `v${appInfo.version}` : '开发预览'}</span>
                </div>
                <div className="setting-row">
                  <div><strong>GitHub 更新</strong><small>更新检查尚未接入</small></div>
                  <Button variant="outline" disabled>暂不可用</Button>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </dialog>
  )
}
