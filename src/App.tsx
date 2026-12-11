import { analysisNeedsStreaming, checkedLines, createSaveQueue, exportIssue, isWorkspaceKeyTarget } from './lib/projectState'
import { KaraokePreview } from './components/KaraokePreview'
import { playbackLineAt } from './lib/playbackClock'
import {
  Activity,
  ArrowRight,
  AudioLines,
  Check,
  ChevronDown,
  ClipboardPaste,
  Download,
  FileAudio,
  FileDown,
  FileText,
  FolderOpen,
  History,
  Pause,
  Play,
  Redo2,
  Save,
  Settings as SettingsIcon,
  SkipBack,
  SkipForward,
  Sparkles,
  Undo2,
  Video,
  WandSparkles,
  Waves,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  memo,
  useMemo,
  useRef,
  useState,
    type ChangeEvent,
    type HTMLAttributes,
    type DragEvent as ReactDragEvent,
    type KeyboardEvent as ReactKeyboardEvent,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { trackPointerDrag } from './lib/pointerDrag'
import { duplicateLyricLine, moveLyricLine } from './lib/lyricRows'
import { AiActionButton, Button, IconButton, ModePanel, SegmentedControl, TimelineSnapToggle, TimelineRangeNavigator, LyricProgressHeading } from './components/Ui'
import { PrecisionWorkspace } from './components/Ui'
import { WordTimingEditor } from './components/WordTimingEditor'
import { beginMediaScrub } from './lib/mediaScrub'
import { normalizeLineWords, reconcileWords, wordTimingStatus } from './lib/wordTiming'
import { SettingsDialog } from './components/SettingsDialog'
import { buildAss, buildLrc, buildSrt, downloadText, validateLines } from './lib/exporters'
import {
  detectLyricsTextFormat,
  parseImportedFile,
  parseLyricsText,
  restoreLrcTiming,
} from './lib/parsers'
import {
  getRecentSession,
  listRecentSessions,
  saveRecentSession,
  type RecentSessionSummary, type StoredSession,
} from './lib/recentSessions'
import {
  getDesktopMediaPath,
  hasDesktopAi,
  type DesktopAiProgress,
} from './lib/desktopAi'
import {
  clamp,
  findTimingConflictIds,
  formatClock,
  formatShortTime,
  isValidTimingRange,
  retainValidTimedIds,
  roundTo,
  magneticSnap,
  timelineWheelDelta,
} from './lib/time'
import type {
  LyricLine,
  LyricWord,
  RecognitionState,
  WaveformChannels,
  WaveformPeak,
} from './types'

const DEFAULT_DURATION_MS = 180_000
const MIN_LINE_DURATION_MS = 120
const DEFAULT_INSERT_DURATION_MS = 5_000
const INITIAL_LINES: LyricLine[] = []
const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5] as const
const MIN_TIMELINE_RANGE = 1 / 32

const clearTimingForIds = (
  lines: readonly LyricLine[],
  ids: ReadonlySet<string>,
) =>
  lines.map((line) =>
    ids.has(line.id)
      ? {
          ...line,
          startMs: 0,
          endMs: MIN_LINE_DURATION_MS,
          source: 'manual' as const,
          confidence: undefined,
        }
      : line,
  )

type WorkStep = 1 | 2 | 3 | 4
type MediaKind = 'audio' | 'video'
type LyricContextMenuState = {
  lineId: string
  x: number
  y: number
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => {
    finished: Promise<void>
  }
}

interface TemporaryWorkState {
  version: 1
  savedAt: string
  outputBaseName: string
  pasteText: string
  lines: LyricLine[]
  timedIds: string[]
  selectedId?: string
  currentTimeMs: number
  durationMs: number
  playbackRate: number
  mediaName: string
  mediaKind: MediaKind
  waveform: WaveformChannels | number[]
  spectrum?: number[][]
  waveformMode: 'mix' | 'voice'
  globalOffsetMs: number
  snapMs: number
  snapEnabled?: boolean
  wordZoom?: number
  precisionMode?: 'line' | 'word'
}

interface TimelineClipboardItem {
  id: string
  offsetMs: number
  durationMs: number
}

interface TimelineMarquee {
  left: number
  top: number
  width: number
  height: number
}

interface EditSnapshot {
  lines: LyricLine[]
  timedIds: string[]
  rejectedOverlapIds: string[]
}

const createEditSnapshot = (
  lines: LyricLine[],
  timedIds: Set<string>,
  rejectedOverlapIds: Set<string>,
): EditSnapshot => ({
  lines: structuredClone(lines),
  timedIds: [...timedIds].sort(),
  rejectedOverlapIds: [...rejectedOverlapIds].sort(),
})

const editSnapshotKey = (snapshot: EditSnapshot) => JSON.stringify(snapshot)

const normalizeStoredWaveform = (value: unknown): WaveformChannels => {
  if (!Array.isArray(value) || !value.length) return []
  if (typeof value[0] === 'number') {
    return [
      (value as number[]).map((sample): WaveformPeak => {
        const amplitude = clamp(Math.abs(Number(sample) || 0), 0, 1)
        return [-amplitude, amplitude]
      }),
    ]
  }
  return (value as unknown[])
    .filter(Array.isArray)
    .map((channel) =>
      (channel as unknown[])
        .filter(
          (peak): peak is [number, number] =>
            Array.isArray(peak) &&
            peak.length >= 2 &&
            Number.isFinite(peak[0]) &&
            Number.isFinite(peak[1]),
        )
        .map(
          ([minimum, maximum]): WaveformPeak => [
            clamp(minimum, -1, 1),
            clamp(maximum, -1, 1),
          ],
        ),
    )
    .filter((channel) => channel.length)
}

const readDuration = (file: Blob, signal: AbortSignal) => new Promise<number>((resolve, reject) => {
  const probe = document.createElement('audio')
  const url = URL.createObjectURL(file)
  const done = (duration = 0) => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    probe.onloadedmetadata = probe.onerror = null
    probe.removeAttribute('src')
    probe.load()
    URL.revokeObjectURL(url)
    if (signal.aborted) reject(signal.reason)
    else resolve(duration)
  }
  const abort = () => done()
  const timer = setTimeout(abort, 15000)
  signal.addEventListener('abort', abort, { once: true })
  probe.preload = 'metadata'
  probe.onloadedmetadata = () => done(probe.duration)
  probe.onerror = abort
  probe.src = url
})

let decodeQueue = Promise.resolve()
async function decodeSmallFile(file: Blob, signal: AbortSignal) {
  const previous = decodeQueue
  let finish!: () => void
  decodeQueue = new Promise(resolve => { finish = resolve })
  await previous
  try {
    signal.throwIfAborted()
    const bytes = await file.arrayBuffer()
    signal.throwIfAborted()
    const context = new AudioContext({ sampleRate: 32000 })
    try {
      const buffer = await context.decodeAudioData(bytes)
      signal.throwIfAborted()
      if (buffer.duration > 610) throw new Error('媒体时长超出预期')
      const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) },
        (_, index) => new Float32Array(buffer.getChannelData(index)))
      return { channels, sampleRate: buffer.sampleRate }
    } finally { await context.close() }
  } finally { finish() }
}

async function decodeMedia(file: Blob, path: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const seconds = await readDuration(file, signal)
  signal.throwIfAborted()
  if (!analysisNeedsStreaming(file.size, seconds)) return decodeSmallFile(file, signal)
  const bridge = window.shadowtickDesktop
  if (!path || !bridge?.decodePreview) throw new Error('大文件请在桌面端重新关联媒体后分析')
  const id = crypto.randomUUID()
  const cancel = () => { void bridge.cancelPreview(id).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const { samples, sampleRate } = await bridge.decodePreview(id, path, seconds)
    signal.throwIfAborted()
    return { channels: [samples], sampleRate }
  } finally { signal.removeEventListener('abort', cancel) }
}

const extractMediaAnalysis = async (
  file: Blob,
  path: string,
  signal: AbortSignal,
  waveformBins = 32_768,
  spectrumColumns = 6_144,
  spectrumBands = 112,
) => {
  const { channels, sampleRate } = await decodeMedia(file, path, signal)
  signal.throwIfAborted()
  const worker = new Worker(
    new URL('./media-analysis.worker.ts', import.meta.url),
    { type: 'module' },
  )
  return new Promise<{ waveform: WaveformChannels; spectrum: number[][] }>(
    (resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener('abort', handleAbort)
        worker.terminate()
      }
      const handleAbort = () => {
        cleanup()
        reject(new DOMException('波形分析已取消', 'AbortError'))
      }
      worker.onmessage = (
        event: MessageEvent<
          | {
              type: 'result'
              analysis: { waveform: WaveformChannels; spectrum: number[][] }
            }
          | { type: 'error'; message: string }
        >,
      ) => {
        cleanup()
        if (event.data.type === 'result') resolve(event.data.analysis)
        else reject(new Error(event.data.message))
      }
      worker.onerror = (event) => {
        cleanup()
        reject(new Error(event.message || '波形分析 Worker 失败'))
      }
      signal?.addEventListener('abort', handleAbort, { once: true })
      worker.postMessage(
        {
          channels,
          sampleRate,
          waveformBins,
          spectrumColumns,
          spectrumBands,
        },
        channels.map((channel) => channel.buffer),
      )
    },
  )
}

const chooseTimeStep = (durationMs: number, width: number) => {
  const targetMs = (durationMs * 92) / Math.max(1, width)
  const steps = [
    10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 15_000,
    30_000, 60_000, 120_000,
  ]
  return steps.find((step) => step >= targetMs) ?? 300_000
}

const getAiProgressLabel = (message: string, progress: number) => {
  if (message.includes('下载')) return '下载模型'
  if (message.includes('校验') || message.includes('检查')) return '校验模型'
  if (message.includes('分离')) return '分离人声'
  if (message.includes('识别') || message.includes('Whisper')) return '识别歌声'
  if (message.includes('锚点')) return '筛选锚点'
  if (message.includes('强制对齐') || message.includes('SOFA')) return '对齐歌词'
  if (message.includes('整理') || progress >= 95) return '整理草稿'
  return progress < 5 ? '初始化' : 'AI 对齐'
}

const drawTimeGrid = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  visibleStartMs: number,
  visibleDurationMs: number,
  majorColor: string,
  minorColor: string,
) => {
  const majorStep = chooseTimeStep(visibleDurationMs, width)
  const minorStep = majorStep / 5
  const firstMinor = Math.ceil(visibleStartMs / minorStep) * minorStep
  context.save()
  for (
    let time = firstMinor;
    time <= visibleStartMs + visibleDurationMs;
    time += minorStep
  ) {
    const x = ((time - visibleStartMs) / visibleDurationMs) * width
    const major = Math.abs(time / majorStep - Math.round(time / majorStep)) < 0.001
    context.fillStyle = major ? majorColor : minorColor
    context.fillRect(Math.round(x), 0, 1, height)
  }
  context.restore()
}

const readCanvasTheme = (canvas: HTMLCanvasElement) => {
  const styles = getComputedStyle(canvas)
  const read = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback
  return {
    background: read('--analysis-bg', '#0c0c0c'),
    accent: read('--accent-muted', '#7bdff2'),
    gridMajor: read('--analysis-grid-major', 'rgba(255, 255, 255, 0.13)'),
    gridMinor: read('--analysis-grid-minor', 'rgba(255, 255, 255, 0.045)'),
    guide: read('--analysis-guide', 'rgba(255, 255, 255, 0.16)'),
    label: read('--analysis-label', 'rgba(255, 255, 255, 0.72)'),
  }
}

const setGlobalDragCursor = (
  cursor: 'grabbing' | 'ew-resize' | 'col-resize' | null,
) => {
  if (cursor) {
    document.documentElement.dataset.dragCursor = cursor
  } else {
    delete document.documentElement.dataset.dragCursor
  }
}

function WaveformCanvas({
  channels,
  visibleStartMs,
  visibleDurationMs,
}: {
  channels: WaveformChannels
  visibleStartMs: number
  visibleDurationMs: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const draw = () => {
      const width = Math.max(1, Math.floor(canvas.clientWidth))
      const height = Math.max(1, Math.floor(canvas.clientHeight))
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      const context = canvas.getContext('2d')
      if (!context) return
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)
      const theme = readCanvasTheme(canvas)
      context.fillStyle = theme.background
      context.fillRect(0, 0, width, height)
      drawTimeGrid(
        context,
        width,
        height,
        visibleStartMs,
        visibleDurationMs,
        theme.gridMajor,
        theme.gridMinor,
      )
      const sourceChannels = channels.length ? channels : [[]]
      const peakCount = Math.max(0, ...sourceChannels.map((channel) => channel.length))
      const mixedChannel = sourceChannels.length === 1
        ? sourceChannels[0]
        : Array.from({ length: peakCount }, (_, index): WaveformPeak => {
            let minimum = 1
            let maximum = -1
            sourceChannels.forEach((channel) => {
              const peak = channel[index]
              if (!peak) return
              minimum = Math.min(minimum, peak[0])
              maximum = Math.max(maximum, peak[1])
            })
            return maximum >= minimum ? [minimum, maximum] : [0, 0]
          })
      const renderedChannels = [mixedChannel]
      const laneHeight = height / renderedChannels.length
      renderedChannels.forEach((values, channelIndex) => {
        const center = channelIndex * laneHeight + laneHeight / 2
        const amplitudeScale = laneHeight * 0.46
        context.strokeStyle = theme.guide
        context.beginPath()
        context.moveTo(0, Math.round(center) + 0.5)
        context.lineTo(width, Math.round(center) + 0.5)
        context.stroke()
        context.fillStyle = theme.accent
        context.globalAlpha = 0.88
        for (let x = 0; x < width; x += 1) {
          const start = Math.floor((x / width) * values.length)
          const end = Math.max(
            start + 1,
            Math.ceil(((x + 1) / width) * values.length),
          )
          let minimum = 1
          let maximum = -1
          for (let index = start; index < end; index += 1) {
            const peak = values[index]
            if (!peak) continue
            minimum = Math.min(minimum, peak[0])
            maximum = Math.max(maximum, peak[1])
          }
          if (maximum < minimum) continue
          const top = center - maximum * amplitudeScale
          const bottom = center - minimum * amplitudeScale
          context.fillRect(x, top, 1, Math.max(1, bottom - top))
        }
        context.globalAlpha = 1
      })
    }
    draw()
    const observer = new ResizeObserver(draw)
    const themeObserver = new MutationObserver(draw)
    observer.observe(canvas)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style'],
    })
    return () => {
      observer.disconnect()
      themeObserver.disconnect()
    }
  }, [channels, visibleDurationMs, visibleStartMs])

  return <canvas ref={canvasRef} className="analysis-canvas" aria-label="媒体能量波形" />
}

const SPECTRUM_COLOR_STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 4, 7, 12],
  [0.18, 12, 25, 48],
  [0.36, 54, 20, 83],
  [0.54, 150, 25, 67],
  [0.7, 229, 69, 42],
  [0.84, 250, 171, 48],
  [1, 255, 247, 218],
]

const spectrumColor = (intensity: number): [number, number, number] => {
  const value = clamp(intensity, 0, 1)
  const upperIndex = Math.max(
    1,
    SPECTRUM_COLOR_STOPS.findIndex(([position]) => position >= value),
  )
  const lower = SPECTRUM_COLOR_STOPS[upperIndex - 1]
  const upper = SPECTRUM_COLOR_STOPS[upperIndex] ?? SPECTRUM_COLOR_STOPS[SPECTRUM_COLOR_STOPS.length - 1]
  const ratio = (value - lower[0]) / Math.max(0.0001, upper[0] - lower[0])
  return [
    Math.round(lower[1] + (upper[1] - lower[1]) * ratio),
    Math.round(lower[2] + (upper[2] - lower[2]) * ratio),
    Math.round(lower[3] + (upper[3] - lower[3]) * ratio),
  ]
}

const SPECTRUM_RGBA = Array.from({ length: 256 }, (_, index) => {
  const intensity = index / 255
  const [red, green, blue] = spectrumColor(intensity)
  return [red, green, blue, Math.round(Math.pow(intensity, 0.62) * 255)] as const
})

const attenuateNonVocalSpectrum = (columns: number[][]) => {
  if (!columns.length) return columns
  const bandCount = Math.max(1, columns[0]?.length ?? 1)
  const minFrequency = 35
  const maxFrequency = 20_000
  const bandFrequency = (bandIndex: number) =>
    minFrequency *
    Math.pow(maxFrequency / minFrequency, (bandIndex + 0.5) / bandCount)
  const vocalWeight = (frequency: number) => {
    if (frequency < 70 || frequency > 9_000) return 0.04
    if (frequency < 140) return 0.16 + ((frequency - 70) / 70) * 0.84
    if (frequency <= 4_500) return 1
    return 0.12 + ((9_000 - frequency) / 4_500) * 0.88
  }
  const bandWeights = Array.from({ length: bandCount }, (_, bandIndex) =>
    vocalWeight(bandFrequency(bandIndex)),
  )
  const voiceScores = columns.map((column) => {
    let weightedEnergy = 0
    let weightTotal = 0
    column.forEach((value, bandIndex) => {
      const weight = bandWeights[bandIndex] ?? 0
      weightedEnergy += Math.pow(Math.max(0, value - 0.22), 2) * weight
      weightTotal += weight
    })
    return Math.sqrt(weightedEnergy / Math.max(0.001, weightTotal))
  })
  const sortedScores = [...voiceScores].sort((left, right) => left - right)
  const percentile = (ratio: number) =>
    sortedScores[
      Math.min(
        sortedScores.length - 1,
        Math.floor((sortedScores.length - 1) * ratio),
      )
    ] ?? 0
  const quietLevel = percentile(0.32)
  const activeLevel = Math.max(quietLevel + 0.045, percentile(0.82))
  return columns.map((column, columnIndex) => {
    let nearbyScore = 0
    for (
      let cursor = Math.max(0, columnIndex - 2);
      cursor <= Math.min(voiceScores.length - 1, columnIndex + 2);
      cursor += 1
    ) {
      nearbyScore = Math.max(nearbyScore, voiceScores[cursor])
    }
    const voiceGate = clamp(
      (nearbyScore - quietLevel) / Math.max(0.001, activeLevel - quietLevel),
      0,
      1,
    )
    const timeGain = 0.1 + Math.pow(voiceGate, 0.72) * 0.9
    return column.map((value, bandIndex) =>
      clamp(value * (bandWeights[bandIndex] ?? 0) * timeGain, 0, 1),
    )
  })
}

function SpectrumCanvas({
  columns,
  viewStartRatio,
  viewEndRatio,
  visibleStartMs,
  visibleDurationMs,
}: {
  columns: number[][]
  viewStartRatio: number
  viewEndRatio: number
  visibleStartMs: number
  visibleDurationMs: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bitmapRef = useRef<{
    columns: number[][]
    height: number
    canvas: HTMLCanvasElement
  } | null>(null)

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const width = Math.max(1, Math.floor(canvas.clientWidth))
    const height = Math.max(1, Math.floor(canvas.clientHeight))
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const backingWidth = Math.floor(width * dpr)
    const backingHeight = Math.floor(height * dpr)
    if (canvas.width !== backingWidth) canvas.width = backingWidth
    if (canvas.height !== backingHeight) canvas.height = backingHeight
    const context = canvas.getContext('2d')
    if (!context) return
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    const theme = readCanvasTheme(canvas)
    context.fillStyle = theme.background
    context.fillRect(0, 0, width, height)
    if (!columns.length) return

    let bitmap = bitmapRef.current
    if (!bitmap || bitmap.columns !== columns || bitmap.height !== height) {
      const bitmapCanvas = document.createElement('canvas')
      bitmapCanvas.width = Math.max(1, columns.length)
      bitmapCanvas.height = height
      const bitmapContext = bitmapCanvas.getContext('2d')
      if (!bitmapContext) return
      const bandCount = Math.max(1, columns[0]?.length ?? 1)
      const image = bitmapContext.createImageData(bitmapCanvas.width, height)
      for (let x = 0; x < bitmapCanvas.width; x += 1) {
        const column = columns[x] ?? []
        for (let y = 0; y < height; y += 1) {
          const bandPosition =
            ((height - 1 - y) / Math.max(1, height - 1)) * (bandCount - 1)
          const lowBand = Math.floor(bandPosition)
          const highBand = Math.min(bandCount - 1, lowBand + 1)
          const bandMix = bandPosition - lowBand
          const intensity = Math.pow(
            clamp(
              (column[lowBand] ?? 0) * (1 - bandMix) +
                (column[highBand] ?? 0) * bandMix,
              0,
              1,
            ),
            0.82,
          )
          const [red, green, blue, alpha] =
            SPECTRUM_RGBA[Math.min(255, Math.round(intensity * 255))]
          const offset = (y * bitmapCanvas.width + x) * 4
          image.data[offset] = red
          image.data[offset + 1] = green
          image.data[offset + 2] = blue
          image.data[offset + 3] = alpha
        }
      }
      bitmapContext.putImageData(image, 0, 0)
      bitmap = { columns, height, canvas: bitmapCanvas }
      bitmapRef.current = bitmap
    }

    const sourceStart = clamp(viewStartRatio, 0, 1) * bitmap.canvas.width
    const sourceEnd = clamp(viewEndRatio, viewStartRatio, 1) * bitmap.canvas.width
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(
      bitmap.canvas,
      sourceStart,
      0,
      Math.max(1, sourceEnd - sourceStart),
      height,
      0,
      0,
      width,
      height,
    )
    drawTimeGrid(
      context,
      width,
      height,
      visibleStartMs,
      visibleDurationMs,
      theme.gridMajor,
      theme.gridMinor,
    )
    const minFrequency = 35
    const maxFrequency = 20_000
    context.font = '10px "Segoe UI", sans-serif'
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    ;[60, 250, 1_000, 4_000, 12_000].forEach((frequency) => {
      const ratio =
        Math.log(frequency / minFrequency) /
        Math.log(maxFrequency / minFrequency)
      const y = height - ratio * height
      context.fillStyle = theme.guide
      context.fillRect(0, Math.round(y), width, 1)
      context.fillStyle = theme.label
      context.fillText(
        frequency >= 1_000 ? `${frequency / 1_000}k` : `${frequency}`,
        width - 6,
        clamp(y, 8, height - 8),
      )
    })
  }, [columns, viewEndRatio, viewStartRatio, visibleDurationMs, visibleStartMs])

  const drawRef = useRef(draw)
  drawRef.current = draw

  useEffect(() => {
    draw()
  }, [draw])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new ResizeObserver(() => drawRef.current())
    const themeObserver = new MutationObserver(() => drawRef.current())
    observer.observe(canvas)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style'],
    })
    return () => {
      observer.disconnect()
      themeObserver.disconnect()
    }
  }, [])

  return <canvas ref={canvasRef} className="analysis-canvas" aria-label="55 Hz 到 12 kHz 频谱图" />
}

const makeId = () =>
  `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

const isTextEditingTarget = (target: EventTarget | null) => {
  const element = target as HTMLElement | null
  if (!element) return false
  if (element.isContentEditable || element.tagName === 'TEXTAREA') return true
  if (element instanceof HTMLInputElement) {
    return (
      !element.readOnly &&
      ['text', 'search', 'url', 'email', 'password', 'number'].includes(element.type)
    )
  }
  return element.getAttribute('role') === 'textbox'
}

const fillTimedLineGapsForLrc = (lines: LyricLine[], timedIds: Set<string>) => {
  const timedIndexes = lines
    .map((line, index) => (timedIds.has(line.id) ? index : -1))
    .filter((index) => index >= 0)
  const nextStartByIndex = new Map<number, number>()
  timedIndexes.forEach((lineIndex, timedIndex) => {
    const nextLineIndex = timedIndexes[timedIndex + 1]
    if (nextLineIndex !== undefined) nextStartByIndex.set(lineIndex, lines[nextLineIndex].startMs)
  })
  return lines.map((line, index) => {
    const nextStart = nextStartByIndex.get(index)
    return nextStart === undefined ? line : { ...line, endMs: nextStart }
  })
}

const deriveQuickTimingEnds = (
  lines: LyricLine[],
  timedIds: Set<string>,
  rejectedIds: Set<string>,
  durationMs: number,
) => {
  const validTimedIndexes = lines
    .map((line, index) =>
      timedIds.has(line.id) && !rejectedIds.has(line.id) ? index : -1,
    )
    .filter((index) => index >= 0)
  const nextStartByIndex = new Map<number, number>()

  validTimedIndexes.forEach((lineIndex, timedIndex) => {
    const nextLineIndex = validTimedIndexes[timedIndex + 1]
    if (nextLineIndex !== undefined) {
      nextStartByIndex.set(lineIndex, lines[nextLineIndex].startMs)
    }
  })

  return lines.map((line, index) => {
    if (!timedIds.has(line.id) || rejectedIds.has(line.id)) return line
    const nextStart = nextStartByIndex.get(index)
    const fallbackEnd = Math.max(
      line.startMs + MIN_LINE_DURATION_MS,
      durationMs > line.startMs ? durationMs : line.startMs + 2600,
    )
    return {
      ...line,
      endMs:
        nextStart !== undefined && nextStart > line.startMs
          ? nextStart
          : fallbackEnd,
    }
  })
}

function LyricRow({
  line,
  index,
  focused,
  active,
  timed,
  conflict,
  editing,
  onSelect,
  onChange,
  onBeginEdit,
  onFinishEdit,
  dragProps,
  onContextMenu,
}: {
  line: LyricLine
  index: number
  focused: boolean
  active: boolean
  timed: boolean
  conflict: boolean
  editing: boolean
  onSelect: () => void
  onChange: (patch: Partial<LyricLine>) => void
  onBeginEdit: () => void
  onFinishEdit: () => void
  dragProps: HTMLAttributes<HTMLDivElement>
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [editing])

  return (
    <div
      {...dragProps}
      data-line-id={line.id}
      className={`lyric-row ${focused ? 'is-focused' : ''} ${active ? 'is-active' : ''} ${timed ? 'is-timed' : 'is-draggable'} ${conflict ? 'has-conflict' : ''} ${editing ? 'is-editing' : ''}`}
      onClick={onSelect}
      onDoubleClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onBeginEdit()
      }}
      onContextMenu={onContextMenu}
      draggable={!editing}
      role="row"
      tabIndex={0}
      onKeyDown={(event) => {
        dragProps.onKeyDown?.(event)
        if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          onSelect()
        }
      }}
    >
      <div className="row-leading">
        <span className="row-index">{String(index + 1).padStart(2, '0')}</span>
      </div>
      <div className={`row-copy ${editing ? 'is-editing' : ''}`}>
        <input
          ref={inputRef}
          className="lyric-text"
          value={line.text}
          readOnly={!editing}
          tabIndex={editing ? 0 : -1}
          onChange={(event) => onChange({ text: event.target.value, source: 'manual' })}
          onClick={(event) => event.stopPropagation()}
          onBlur={onFinishEdit}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Enter' || event.key === 'Escape') {
              event.preventDefault()
              onFinishEdit()
            }
          }}
          aria-label={`第 ${index + 1} 行歌词`}
        />
      </div>
    </div>
  )
}

const MemoLyricRowContent = memo(LyricRow)

function MemoLyricRow(props: Parameters<typeof LyricRow>[0]) {
  const latest = useRef(props)
  latest.current = props
  // Keep event handlers fresh without repainting unchanged row content on clock ticks.
  const handlers = useMemo(() => ({
    onSelect: () => latest.current.onSelect(),
    onChange: (patch: Partial<LyricLine>) => latest.current.onChange(patch),
    onBeginEdit: () => latest.current.onBeginEdit(),
    onFinishEdit: () => latest.current.onFinishEdit(),
    onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => latest.current.onContextMenu(event),
    dragProps: {
      title: props.dragProps.title,
      onDragStart: (event: ReactDragEvent<HTMLDivElement>) => latest.current.dragProps.onDragStart?.(event),
      onDragOver: (event: ReactDragEvent<HTMLDivElement>) => latest.current.dragProps.onDragOver?.(event),
      onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => latest.current.dragProps.onDragLeave?.(event),
      onDragEnd: (event: ReactDragEvent<HTMLDivElement>) => latest.current.dragProps.onDragEnd?.(event),
      onDrop: (event: ReactDragEvent<HTMLDivElement>) => latest.current.dragProps.onDrop?.(event),
      onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => latest.current.dragProps.onKeyDown?.(event),
    },
  }), [props.dragProps.title])
  return <MemoLyricRowContent {...props} {...handlers} />
}

// Preserve draft state while the hidden word editor sits out line playback ticks.
const PlaybackWordEditor = memo(WordTimingEditor, (a, b) =>
  !a.active && !b.active && a.playing && b.playing &&
  a.lines === b.lines && a.timedIds === b.timedIds && a.selectedId === b.selectedId &&
  a.mediaKey === b.mediaKey && a.mediaPath === b.mediaPath,
)

function App() {
  const [currentStep, setCurrentStep] = useState<WorkStep>(1)
  const [wordBusy, setWordBusy] = useState(false)
  const [wordZoom, setWordZoom] = useState(1)
  const [precisionMode, setPrecisionMode] = useState<'line' | 'word'>('line')
  const [outputBaseName, setOutputBaseName] = useState('shadow-lrc')
  const [lines, setLines] = useState<LyricLine[]>(INITIAL_LINES)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [timedIds, setTimedIds] = useState<Set<string>>(new Set())
  const [timelineSelectedIds, setTimelineSelectedIds] = useState<Set<string>>(new Set())
  const [timelineMarquee, setTimelineMarquee] = useState<TimelineMarquee | null>(null)
  const [rejectedOverlapIds, setRejectedOverlapIds] = useState<Set<string>>(new Set())
  const [focusedLineId, setFocusedLineId] = useState<string | null>(null)
  const [currentTimeMs, setCurrentTimeMs] = useState(0)
  const [playbackLineId, setPlaybackLineId] = useState<string | undefined>()
  const [durationMs, setDurationMs] = useState(DEFAULT_DURATION_MS)
  const [confirmedDuration, setConfirmedDuration] = useState<number>()
  const [problem, setProblem] = useState('')
  const switchToken = useRef(0)
  const [stoppingRecognition, setStoppingRecognition] = useState(false)
  const draftSource = useRef<string | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isScrubbing, setIsScrubbing] = useState(false)
  const [playbackRate, setPlaybackRate] = useState(1)
  const [mediaName, setMediaName] = useState('')
  const [mediaUrl, setMediaUrl] = useState('')
  const [mediaKind, setMediaKind] = useState<MediaKind>('audio')
  const [mediaBlob, setMediaBlob] = useState<Blob | null>(null)
  const [mediaPath, setMediaPath] = useState('')
  const [waveform, setWaveform] = useState<WaveformChannels>([])
  const [spectrum, setSpectrum] = useState<number[][]>([])
  const [waveformStatus, setWaveformStatus] = useState<'idle' | 'running' | 'ready' | 'error'>('idle')
  const [waveformMode, setWaveformMode] = useState<'mix' | 'voice'>('mix')
  const [viewStartRatio, setViewStartRatio] = useState(0)
  const [viewEndRatio, setViewEndRatio] = useState(1)
  const [precisionSplit, setPrecisionSplit] = useState(62)
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [editingLineId, setEditingLineId] = useState<string | null>(null)
  const [lyricContextMenu, setLyricContextMenu] =
    useState<LyricContextMenuState | null>(null)
  const [globalOffsetMs, setGlobalOffsetMs] = useState(0)
  const [snapMs, setSnapMs] = useState(10)
  const [pasteText, setPasteText] = useState('')
  const [recentSessions, setRecentSessions] = useState<RecentSessionSummary[]>([])
  const [recentOpen, setRecentOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notice, setNotice] = useState('就绪 · 可用空格播放，回车写入入点')
  const [recognition, setRecognition] = useState<RecognitionState>({
    status: 'idle',
    progress: 0,
    message: 'AI 识别会先生成草稿，不会覆盖手动时间。',
    draft: [],
    alignedIds: [],
  })
  const [historyAvailability, setHistoryAvailability] = useState({
    undo: 0,
    redo: 0,
  })

  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const mediaInputRef = useRef<HTMLInputElement>(null)
  const lyricInputRef = useRef<HTMLInputElement>(null)
  const workStateInputRef = useRef<HTMLInputElement>(null)
  const lyricLineNumbersRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)
  const cancelTimelineDragRef = useRef<(() => void) | null>(null)
  const analysisSurfaceRef = useRef<HTMLDivElement>(null)
  const lyricContextMenuRef = useRef<HTMLDivElement>(null)
  const rowDropMarkerRef = useRef<HTMLElement | null>(null)
  const lastLyricContextMenuRef = useRef<LyricContextMenuState | null>(null)
  const recentAreaRef = useRef<HTMLDivElement>(null)
  const timingLyricsRef = useRef<HTMLDivElement>(null)
  const precisionLyricsRef = useRef<HTMLDivElement>(null)
  const exportLyricsRef = useRef<HTMLDivElement>(null)
  const timingRowRefs = useRef(new Map<string, HTMLElement>())
  const wizardMainRef = useRef<HTMLElement | null>(null)
  const objectUrlRef = useRef('')
  const recentSessionIdRef = useRef<string>(crypto.randomUUID())
  const scrubWasPlayingRef = useRef(false)
  const playbackPositionRef = useRef(0)
  const playbackLineIdRef = useRef<string | undefined>()
  const playbackStateSyncRef = useRef(0)
  const transportProgressRef = useRef<HTMLSpanElement>(null)
  const transportHeadRef = useRef<HTMLSpanElement>(null)
  const transportClockRef = useRef<HTMLElement | null>(null)
  const analysisPlayheadRef = useRef<HTMLDivElement>(null)
  const timelineClipboardRef = useRef<TimelineClipboardItem[]>([])
  const timelineSelectionAnchorRef = useRef<string | null>(null)
  const selectionSeekSkipRef = useRef<string | null>(null)
  const activeRecognitionRequestRef = useRef<string | null>(null)
  const mediaAnalysisAbortRef = useRef<AbortController | null>(null)
  const historyPastRef = useRef<EditSnapshot[]>([])
  const historyFutureRef = useRef<EditSnapshot[]>([])
  const historyTimerRef = useRef<number | null>(null)
  const historyRestoringRef = useRef(false)
  const visibleRangeRef = useRef({ start: 0, end: 1 })
  const timelineWheelFrameRef = useRef<number | null>(null)
  const pendingTimelineWheelRef = useRef<
    | { mode: 'pan'; deltaRatio: number }
    | { mode: 'zoom'; factor: number; anchorRatio: number }
    | null
  >(null)
  const initialEditSnapshotRef = useRef(
    createEditSnapshot(INITIAL_LINES, new Set(), new Set()),
  )
  const lastCommittedSnapshotRef = useRef(initialEditSnapshotRef.current)
  const currentEditSnapshotRef = useRef(initialEditSnapshotRef.current)

  const currentEditSnapshot = useMemo(
    () => createEditSnapshot(lines, timedIds, rejectedOverlapIds),
    [lines, rejectedOverlapIds, timedIds],
  )
  const currentEditSnapshotKey = useMemo(
    () => editSnapshotKey(currentEditSnapshot),
    [currentEditSnapshot],
  )
  currentEditSnapshotRef.current = currentEditSnapshot
  if (lyricContextMenu) lastLyricContextMenuRef.current = lyricContextMenu

  useEffect(() => {
    const validTimedIds = retainValidTimedIds(lines, timedIds)
    if (
      validTimedIds.size !== timedIds.size ||
      [...validTimedIds].some((id) => !timedIds.has(id))
    ) {
      setTimedIds(validTimedIds)
    }
    const conflicts = findTimingConflictIds(lines, validTimedIds)
    if (
      conflicts.size !== rejectedOverlapIds.size ||
      [...conflicts].some((id) => !rejectedOverlapIds.has(id))
    ) {
      setRejectedOverlapIds(conflicts)
    }
  }, [lines, rejectedOverlapIds, timedIds])

  useEffect(() => {
    const bridge = window.shadowtickDesktop
    if (!bridge) return
    return bridge.onAiProgress((progress: DesktopAiProgress) => {
      if (activeRecognitionRequestRef.current !== progress.requestId) return
      setRecognition((previous) => ({
        ...previous,
        status: 'running',
        progress: Math.max(previous.progress, progress.progress),
        message: progress.message,
      }))
    })
  }, [])

  useEffect(
    () => () => {
      mediaAnalysisAbortRef.current?.abort()
      const id = activeRecognitionRequestRef.current
      activeRecognitionRequestRef.current = null
      if (id) void window.shadowtickDesktop?.cancelAlignment(id).catch(() => {})
    },
    [],
  )

  const changeStep = useCallback(
    (nextStep: WorkStep) => {
      if (nextStep === currentStep) return
      if (mediaKind === 'video') { mediaRef.current?.pause(); setIsPlaying(false) }
      const root = document.documentElement
      const direction = nextStep > currentStep ? 'forward' : 'backward'
      const viewTransitionDocument = document as ViewTransitionDocument
      const reduceMotion = window.matchMedia(
        '(prefers-reduced-motion: reduce)',
      ).matches

      root.dataset.stepDirection = direction
      if (!viewTransitionDocument.startViewTransition || reduceMotion) {
        setCurrentStep(nextStep)
        delete root.dataset.stepDirection
        return
      }

      const transition = viewTransitionDocument.startViewTransition(() => {
        flushSync(() => setCurrentStep(nextStep))
      })
      void transition.finished.finally(() => {
        delete root.dataset.stepDirection
      })
    },
    [currentStep, mediaKind],
  )

  const updateHistoryAvailability = useCallback(() => {
    setHistoryAvailability({
      undo: historyPastRef.current.length,
      redo: historyFutureRef.current.length,
    })
  }, [])

  const commitHistorySnapshot = useCallback(
    (snapshot: EditSnapshot) => {
      if (
        editSnapshotKey(snapshot) ===
        editSnapshotKey(lastCommittedSnapshotRef.current)
      ) {
        return
      }
      historyPastRef.current = [
        ...historyPastRef.current,
        lastCommittedSnapshotRef.current,
      ].slice(-20)
      lastCommittedSnapshotRef.current = snapshot
      historyFutureRef.current = []
      updateHistoryAvailability()
    },
    [updateHistoryAvailability],
  )

  const commitPendingHistory = useCallback(() => {
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current)
      historyTimerRef.current = null
    }
    commitHistorySnapshot(currentEditSnapshotRef.current)
  }, [commitHistorySnapshot])

  const applyEditSnapshot = useCallback((snapshot: EditSnapshot) => {
    historyRestoringRef.current = true
    lastCommittedSnapshotRef.current = snapshot
    currentEditSnapshotRef.current = snapshot
    const validIds = new Set(snapshot.lines.map((line) => line.id))
    setLines(structuredClone(snapshot.lines))
    setTimedIds(new Set(snapshot.timedIds))
    setRejectedOverlapIds(new Set(snapshot.rejectedOverlapIds))
    setSelectedIds((previous) => {
      const next = new Set([...previous].filter((id) => validIds.has(id)))
      return next.size ? next : new Set(snapshot.lines[0] ? [snapshot.lines[0].id] : [])
    })
    setTimelineSelectedIds((previous) =>
      new Set([...previous].filter((id) => validIds.has(id))),
    )
    setFocusedLineId((previous) =>
      previous && validIds.has(previous) ? previous : snapshot.lines[0]?.id ?? null,
    )
  }, [])

  const undoEdit = useCallback(() => {
    commitPendingHistory()
    const previous =
      historyPastRef.current[historyPastRef.current.length - 1]
    if (!previous) return
    historyPastRef.current = historyPastRef.current.slice(0, -1)
    historyFutureRef.current = [
      lastCommittedSnapshotRef.current,
      ...historyFutureRef.current,
    ].slice(0, 20)
    applyEditSnapshot(previous)
    updateHistoryAvailability()
    setNotice('已撤销上一次编辑')
  }, [applyEditSnapshot, commitPendingHistory, updateHistoryAvailability])

  const redoEdit = useCallback(() => {
    commitPendingHistory()
    const next = historyFutureRef.current[0]
    if (!next) return
    historyFutureRef.current = historyFutureRef.current.slice(1)
    historyPastRef.current = [
      ...historyPastRef.current,
      lastCommittedSnapshotRef.current,
    ].slice(-20)
    applyEditSnapshot(next)
    updateHistoryAvailability()
    setNotice('已重做上一次编辑')
  }, [applyEditSnapshot, commitPendingHistory, updateHistoryAvailability])

  useEffect(() => {
    if (historyRestoringRef.current) {
      historyRestoringRef.current = false
      return
    }
    if (
      currentEditSnapshotKey ===
      editSnapshotKey(lastCommittedSnapshotRef.current)
    ) {
      return
    }
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current)
    }
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = null
      commitHistorySnapshot(currentEditSnapshotRef.current)
    }, 320)
    return () => {
      if (historyTimerRef.current !== null) {
        window.clearTimeout(historyTimerRef.current)
        historyTimerRef.current = null
      }
    }
  }, [commitHistorySnapshot, currentEditSnapshotKey])

  const selectedLines = useMemo(
    () => lines.filter((line) => selectedIds.has(line.id)),
    [lines, selectedIds],
  )
  const timedLines = useMemo(
    () =>
      lines
        .map((line, index) => ({ line, index }))
        .filter(
          ({ line }) =>
            timedIds.has(line.id) &&
            !rejectedOverlapIds.has(line.id) &&
            isValidTimingRange(line, confirmedDuration),
        ),
    [lines, rejectedOverlapIds, timedIds, confirmedDuration],
  )
  const pasteLineNumbers = useMemo(
    () =>
      Array.from(
        { length: Math.max(1, pasteText.replace(/\r\n/g, '\n').split('\n').length) },
        (_, index) => index + 1,
      ),
    [pasteText],
  )
  const firstSelectedId = selectedLines[0]?.id
  const maxLineEndMs = useMemo(
    () =>
      lines.reduce(
        (max, line) =>
          Number.isFinite(line.endMs) ? Math.max(max, line.endMs) : max,
        0,
      ),
    [lines],
  )
  const timelineDurationMs = mediaUrl
    ? Math.max(MIN_LINE_DURATION_MS, durationMs)
    : Math.max(maxLineEndMs + 10_000, 60_000)
  const playbackDurationMs = mediaUrl
    ? Math.max(1, durationMs)
    : Math.max(1, timelineDurationMs)
  const visibleRangeRatio = Math.max(MIN_TIMELINE_RANGE, viewEndRatio - viewStartRatio)
  const visibleStartMs = viewStartRatio * timelineDurationMs
  const visibleDurationMs = visibleRangeRatio * timelineDurationMs
  const visibleEndMs = visibleStartMs + visibleDurationMs
  const visibleWaveform = useMemo(() => {
    if (!waveform.length) return []
    const source = waveform
    const visibleChannels = source.map((channel) => {
      const start = Math.floor(viewStartRatio * channel.length)
      const end = Math.max(start + 1, Math.ceil(viewEndRatio * channel.length))
      return channel.slice(start, end)
    })
    if (visibleChannels.length <= 1) return visibleChannels
    const peakCount = Math.max(...visibleChannels.map((channel) => channel.length))
    return [
      Array.from({ length: peakCount }, (_, index): WaveformPeak => {
        let minimum = 1
        let maximum = -1
        visibleChannels.forEach((channel) => {
          const peak = channel[index]
          if (!peak) return
          minimum = Math.min(minimum, peak[0])
          maximum = Math.max(maximum, peak[1])
        })
        return maximum >= minimum ? [minimum, maximum] : [0, 0]
      }),
    ]
  }, [viewEndRatio, viewStartRatio, waveform])
  const vocalSpectrum = useMemo(
    () => attenuateNonVocalSpectrum(spectrum),
    [spectrum],
  )
  const validation = useMemo(() => {
    const result = validateLines(lines)
    const issue = exportIssue(lines, timedIds, rejectedOverlapIds, confirmedDuration)
    if (issue) result.errors.unshift(issue)
    return result
  }, [lines, timedIds, rejectedOverlapIds, confirmedDuration])
  useEffect(() => {
    if (mediaUrl && isPlaying) return
    const nextLineId = playbackLineAt(timedLines, currentTimeMs)
    if (playbackLineIdRef.current === nextLineId) return
    playbackLineIdRef.current = nextLineId
    setPlaybackLineId(nextLineId)
  }, [currentTimeMs, isPlaying, mediaUrl, timedLines])
  const conflictIds = useMemo(
    () => new Set(rejectedOverlapIds),
    [rejectedOverlapIds],
  )
  const timedLineCount = timedLines.length

  const setSelected = useCallback((id: string, syncPlayback = true) => {
    selectionSeekSkipRef.current = syncPlayback ? null : id
    setSelectedIds(new Set([id]))
  }, [])

  const focusPrecisionLine = useCallback((id: string) => {
    setFocusedLineId(id)
    window.requestAnimationFrame(() => {
      const container = precisionLyricsRef.current
      const row = container?.querySelector<HTMLElement>(
        `[data-line-id="${CSS.escape(id)}"]`,
      )
      if (!container || !row) return
      row.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
      })
    })
  }, [])

  const selectTimelineLines = useCallback(
    (ids: Set<string>, primaryId?: string) => {
      setTimelineSelectedIds(ids)
      if (primaryId) focusPrecisionLine(primaryId)
    },
    [focusPrecisionLine],
  )

  const paintPlaybackPosition = useCallback(
    (timeMs: number) => {
      const playbackRatio = clamp(timeMs / playbackDurationMs, 0, 1)
      if (transportProgressRef.current) {
        transportProgressRef.current.style.width = `${playbackRatio * 100}%`
      }
      if (transportHeadRef.current) {
        transportHeadRef.current.style.left = `${playbackRatio * 100}%`
      }
      if (transportClockRef.current) {
        transportClockRef.current.textContent = formatClock(timeMs)
      }
      if (analysisPlayheadRef.current) {
        const isVisible = timeMs >= visibleStartMs && timeMs <= visibleEndMs
        analysisPlayheadRef.current.style.display = isVisible ? 'block' : 'none'
        if (isVisible) {
          analysisPlayheadRef.current.style.left =
            `${((timeMs - visibleStartMs) / Math.max(1, visibleDurationMs)) * 100}%`
        }
      }
    },
    [playbackDurationMs, visibleDurationMs, visibleEndMs, visibleStartMs],
  )

  const updateLine = useCallback(
    (id: string, patch: Partial<LyricLine>) => {
      const changesTime = patch.startMs !== undefined || patch.endMs !== undefined
      const current = lines.find((line) => line.id === id)
      const updated = current ? { ...current, ...patch } : undefined
      setLines((previous) =>
        previous.map((line) => (line.id === id ? { ...line, ...patch, ...(patch.text !== undefined ? { words: reconcileWords(line.words, patch.text) } : {}) } : line)),
      )
      if (changesTime) {
        setTimedIds((previous) => {
          const next = new Set(previous)
          if (updated && isValidTimingRange(updated, confirmedDuration)) next.add(id)
          else next.delete(id)
          return next
        })
        setRejectedOverlapIds((previous) => {
          const next = new Set(previous)
          next.delete(id)
          return next
        })
      }
    },
    [lines, confirmedDuration],
  )

  const nudgeLines = useCallback(
    (ids: Set<string>, edge: 'start' | 'end' | 'both', amount: number) => {
      setLines((previous) =>
        previous.map((line) => {
          if (!ids.has(line.id)) return line
          const currentStart = clamp(
            line.startMs,
            0,
            Math.max(0, timelineDurationMs - MIN_LINE_DURATION_MS),
          )
          const currentEnd = clamp(
            Math.max(line.endMs, currentStart + MIN_LINE_DURATION_MS),
            currentStart + MIN_LINE_DURATION_MS,
            timelineDurationMs,
          )
          if (edge === 'both') {
            const delta = clamp(
              amount,
              -currentStart,
              timelineDurationMs - currentEnd,
            )
            return {
              ...line,
              startMs: currentStart + delta,
              endMs: currentEnd + delta,
            }
          }
          if (edge === 'start') {
            return {
              ...line,
              startMs: clamp(
                currentStart + amount,
                0,
                currentEnd - MIN_LINE_DURATION_MS,
              ),
              endMs: currentEnd,
            }
          }
          return {
            ...line,
            startMs: currentStart,
            endMs: clamp(
              currentEnd + amount,
              currentStart + MIN_LINE_DURATION_MS,
              timelineDurationMs,
            ),
          }
        }),
      )
      setTimedIds((previous) => {
        const next = new Set(previous)
        ids.forEach((id) => next.add(id))
        return next
      })
      setRejectedOverlapIds((previous) => {
        const next = new Set(previous)
        ids.forEach((id) => next.delete(id))
        return next
      })
    },
    [timelineDurationMs],
  )

  const setTimeFromPlayhead = useCallback(
    (edge: 'start' | 'end' = 'start') => {
      if (!selectedIds.size) {
        setNotice('先选择一行歌词，再用回车写入入点')
        return
      }
      const playheadMs = mediaUrl ? playbackPositionRef.current : currentTimeMs
      setLines((previous) =>
        previous.map((line) => {
          if (!selectedIds.has(line.id)) return line
          if (edge === 'start') {
            return {
              ...line,
              startMs: playheadMs,
              endMs: Math.max(line.endMs, playheadMs + MIN_LINE_DURATION_MS),
              source: 'manual',
            }
          }
          return {
            ...line,
            endMs: Math.max(line.startMs + MIN_LINE_DURATION_MS, playheadMs),
            source: 'manual',
          }
        }),
      )
      setTimedIds((previous) => {
        const next = new Set(previous)
        selectedIds.forEach((id) => next.add(id))
        return next
      })
      setNotice(`${selectedIds.size} 行已写入${edge === 'start' ? '入点' : '出点'} ${formatShortTime(playheadMs)}`)
    },
    [currentTimeMs, mediaUrl, selectedIds, timedIds],
  )

  const stampAndAdvance = useCallback(() => {
    if (!firstSelectedId) {
      const first = lines[0]
      if (first) setSelected(first.id)
      setNotice(first ? '已选择第一行，再按一次回车写入时间' : '请先导入或创建歌词')
      return
    }
    const playheadMs = mediaUrl ? playbackPositionRef.current : currentTimeMs
    const targetIds = new Set(selectedIds)
    const nextTimedIds = new Set(timedIds)
    targetIds.forEach((id) => nextTimedIds.add(id))
    const nextRejectedIds = new Set(rejectedOverlapIds)
    targetIds.forEach((id) => nextRejectedIds.delete(id))
    const stampedLines = lines.map((line) => {
      if (!targetIds.has(line.id)) return line
      return {
        ...line,
        startMs: playheadMs,
        endMs: playheadMs + MIN_LINE_DURATION_MS,
        source: 'manual' as const,
      }
    })

    targetIds.forEach((id) => {
      const index = stampedLines.findIndex((line) => line.id === id)
      if (index < 0) return
      const previousTimed = [...lines.slice(0, index)]
        .reverse()
        .find(
          (candidate) =>
            nextTimedIds.has(candidate.id) &&
            !targetIds.has(candidate.id) &&
            !nextRejectedIds.has(candidate.id),
        )
      const nextTimed = stampedLines
        .slice(index + 1)
        .find(
          (candidate) =>
            nextTimedIds.has(candidate.id) &&
            !targetIds.has(candidate.id) &&
            !nextRejectedIds.has(candidate.id),
        )
      const startMs = stampedLines[index].startMs
      const conflicts =
        (previousTimed ? startMs <= previousTimed.startMs : false) ||
        (nextTimed ? startMs >= nextTimed.startMs : false)

      if (conflicts) nextRejectedIds.add(id)
      else nextRejectedIds.delete(id)
    })

    const nextLines = deriveQuickTimingEnds(
      stampedLines,
      nextTimedIds,
      nextRejectedIds,
      durationMs,
    )
    const rejectedCount = [...targetIds].filter((id) =>
      nextRejectedIds.has(id),
    ).length
    setLines(nextLines)
    setTimedIds(nextTimedIds)
    setRejectedOverlapIds(nextRejectedIds)
    setNotice(
      rejectedCount
        ? `${targetIds.size} 行已记录入点，其中 ${rejectedCount} 行入点顺序冲突`
        : `${targetIds.size} 行已写入入点 ${formatShortTime(playheadMs)}`,
    )
    const currentIndex = lines.findIndex((line) => line.id === firstSelectedId)
    const next = lines[currentIndex + 1]
    if (next) setSelected(next.id, false)
  }, [
    currentTimeMs,
    durationMs,
    firstSelectedId,
    lines,
    mediaUrl,
    rejectedOverlapIds,
    selectedIds,
    setSelected,
    timedIds,
  ])

  const insertLineAt = useCallback((insertAt: number) => {
    const previousLine = lines[insertAt - 1]
    const nextLine = lines[insertAt]
    const startMs = previousLine?.endMs ?? nextLine?.startMs ?? 0
    const line: LyricLine = {
      id: makeId(),
      text: '新歌词行',
      startMs,
      endMs: startMs + 2600,
      source: 'manual',
    }
    setLines((previous) => {
      const next = [...previous]
      next.splice(insertAt, 0, line)
      return next
    })
    setSelectedIds(new Set([line.id]))
    setLyricContextMenu(null)
    setNotice('已插入歌词行')
  }, [lines])

  const duplicateLine = (id: string) => {
    if (!lines.some((line) => line.id === id)) return
    commitPendingHistory()
    const copyId = makeId()
    const nextLines = duplicateLyricLine(lines, id, copyId)
    const nextTimedIds = new Set(timedIds)
    if (timedIds.has(id)) nextTimedIds.add(copyId)
    flushSync(() => {
      setLines(nextLines)
      setTimedIds(nextTimedIds)
      setRejectedOverlapIds(findTimingConflictIds(nextLines, nextTimedIds))
    })
    commitPendingHistory()
    setSelectedIds(new Set([copyId]))
    setFocusedLineId(copyId)
    setLyricContextMenu(null)
    setNotice('已在下方复制一行，保留原时间；重叠时间可重新调整')
  }

  const clearRowDropMarker = () => {
    rowDropMarkerRef.current?.removeAttribute('data-drop-position')
    rowDropMarkerRef.current = null
  }
  const reorderLine = (id: string, targetId: string, after: boolean) => {
    clearRowDropMarker()
    const next = moveLyricLine(lines, id, targetId, after)
    if (next === lines) return
    commitPendingHistory()
    flushSync(() => {
      setLines(next)
      setRejectedOverlapIds(findTimingConflictIds(next, timedIds))
    })
    commitPendingHistory()
    setFocusedLineId(id)
    setNotice('已调整歌词行顺序，原时间保持不变；可撤销')
  }
  const rowDragProps = (line: LyricLine, index: number): HTMLAttributes<HTMLDivElement> => ({
    draggable: editingLineId !== line.id,
    title: '拖动调整行顺序；Alt + 上/下方向键也可移动',
    onDragStart(event) {
      event.dataTransfer.effectAllowed = 'copyMove'
      event.dataTransfer.setData('application/x-shadow-lrc-row', line.id)
      if (!timedIds.has(line.id) || conflictIds.has(line.id)) {
        event.dataTransfer.setData('application/x-shadow-lrc-line', line.id)
      }
      event.dataTransfer.setData('text/plain', line.text)
    },
    onDragOver(event) {
      if (!event.dataTransfer.types.includes('application/x-shadow-lrc-row')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      clearRowDropMarker()
      const rect = event.currentTarget.getBoundingClientRect()
      event.currentTarget.dataset.dropPosition = event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before'
      rowDropMarkerRef.current = event.currentTarget
    },
    onDragLeave(event) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearRowDropMarker()
    },
    onDragEnd: clearRowDropMarker,
    onDrop(event) {
      const id = event.dataTransfer.getData('application/x-shadow-lrc-row')
      if (!id) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      reorderLine(id, line.id, event.clientY >= rect.top + rect.height / 2)
    },
    onKeyDown(event) {
      if (editingLineId === line.id || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      const after = event.key === 'ArrowDown'
      const target = lines[index + (after ? 1 : -1)]
      if (target) reorderLine(line.id, target.id, after)
    },
  })

  const deleteLine = useCallback((id: string) => {
    setLines((previous) => previous.filter((line) => line.id !== id))
    setTimedIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setRejectedOverlapIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setTimelineSelectedIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setFocusedLineId((previous) => (previous === id ? null : previous))
    setSelectedIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setLyricContextMenu(null)
    setNotice('已删除歌词行')
  }, [])

  const clearLineTiming = useCallback((id: string) => {
    setLines((previous) => clearTimingForIds(previous, new Set([id])))
    setTimedIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setRejectedOverlapIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setTimelineSelectedIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setLyricContextMenu(null)
    setNotice('已清除当前行时间，可重新打轴')
  }, [])

  const deleteSelected = useCallback(() => {
    if (!selectedIds.size) return
    setLines((previous) => previous.filter((line) => !selectedIds.has(line.id)))
    setTimedIds((previous) => {
      const next = new Set(previous)
      selectedIds.forEach((id) => next.delete(id))
      return next
    })
    setRejectedOverlapIds((previous) => {
      const next = new Set(previous)
      selectedIds.forEach((id) => next.delete(id))
      return next
    })
    setTimelineSelectedIds((previous) => {
      const next = new Set(previous)
      selectedIds.forEach((id) => next.delete(id))
      return next
    })
    setFocusedLineId((previous) => (previous && selectedIds.has(previous) ? null : previous))
    setSelectedIds(new Set())
    setNotice(`已删除 ${selectedIds.size} 行`)
  }, [selectedIds])

  const getTimelineClipboardItems = useCallback(
    (ids: Set<string>) => {
      const selected = timedLines
        .map(({ line }) => line)
        .filter((line) => ids.has(line.id))
      if (!selected.length) return []
      const anchor = Math.min(...selected.map((line) => line.startMs))
      return selected.map((line): TimelineClipboardItem => ({
        id: line.id,
        offsetMs: line.startMs - anchor,
        durationMs: Math.max(MIN_LINE_DURATION_MS, line.endMs - line.startMs),
      }))
    },
    [timedLines],
  )

  const copyTimelineSelection = useCallback(() => {
    const items = getTimelineClipboardItems(timelineSelectedIds)
    if (!items.length) {
      setNotice('请先选择剪辑块')
      return false
    }
    timelineClipboardRef.current = items
    setNotice(`已复制 ${items.length} 个剪辑块`)
    return true
  }, [getTimelineClipboardItems, timelineSelectedIds])

  const cutTimelineSelection = useCallback(() => {
    const items = getTimelineClipboardItems(timelineSelectedIds)
    if (!items.length) return
    timelineClipboardRef.current = items
    const ids = new Set(items.map((item) => item.id))
    setLines((previous) => clearTimingForIds(previous, ids))
    setTimedIds((previous) => {
      const next = new Set(previous)
      ids.forEach((id) => next.delete(id))
      return next
    })
    setRejectedOverlapIds((previous) => {
      const next = new Set(previous)
      ids.forEach((id) => next.delete(id))
      return next
    })
    setTimelineSelectedIds(new Set())
    setNotice(`已剪切 ${items.length} 个剪辑块`)
  }, [getTimelineClipboardItems, timelineSelectedIds])

  const deleteTimelineSelection = useCallback(() => {
    if (!timelineSelectedIds.size) return
    setLines((previous) => clearTimingForIds(previous, timelineSelectedIds))
    setTimedIds((previous) => {
      const next = new Set(previous)
      timelineSelectedIds.forEach((id) => next.delete(id))
      return next
    })
    setRejectedOverlapIds((previous) => {
      const next = new Set(previous)
      timelineSelectedIds.forEach((id) => next.delete(id))
      return next
    })
    setNotice(`已从时间线移除 ${timelineSelectedIds.size} 个剪辑块`)
    setTimelineSelectedIds(new Set())
  }, [timelineSelectedIds])

  const pasteTimelineSelection = useCallback(() => {
    const items = timelineClipboardRef.current.filter((item) =>
      lines.some((line) => line.id === item.id),
    )
    if (!items.length) {
      setNotice('剪辑板为空')
      return
    }
    const pasteIds = new Set(items.map((item) => item.id))
    const existingTimedIds = new Set(
      [...timedIds].filter((id) => !pasteIds.has(id)),
    )
    let minimumAnchor = 0
    let maximumAnchor = timelineDurationMs
    items.forEach((item) => {
      const lineIndex = lines.findIndex((line) => line.id === item.id)
      const previousTimed = [...lines.slice(0, lineIndex)]
        .reverse()
        .find((line) => existingTimedIds.has(line.id))
      const nextTimed = lines
        .slice(lineIndex + 1)
        .find((line) => existingTimedIds.has(line.id))
      minimumAnchor = Math.max(
        minimumAnchor,
        (previousTimed?.endMs ?? 0) - item.offsetMs,
      )
      maximumAnchor = Math.min(
        maximumAnchor,
        (nextTimed?.startMs ?? timelineDurationMs) -
          item.offsetMs -
          item.durationMs,
      )
    })
    if (maximumAnchor < minimumAnchor) {
      setNotice('当前位置没有足够空间粘贴这些剪辑块')
      return
    }
    const playheadMs = mediaUrl ? playbackPositionRef.current : currentTimeMs
    const snappedPlayhead = snapEnabled ? roundTo(playheadMs, snapMs) : playheadMs
    const anchor = clamp(snappedPlayhead, minimumAnchor, maximumAnchor)
    const itemById = new Map(items.map((item) => [item.id, item]))
    setLines((previous) =>
      previous.map((line) => {
        const item = itemById.get(line.id)
        if (!item) return line
        const startMs = anchor + item.offsetMs
        return {
          ...line,
          startMs,
          endMs: startMs + item.durationMs,
          source: 'manual',
        }
      }),
    )
    setTimedIds((previous) => {
      const next = new Set(previous)
      pasteIds.forEach((id) => next.add(id))
      return next
    })
    setRejectedOverlapIds((previous) => {
      const next = new Set(previous)
      pasteIds.forEach((id) => next.delete(id))
      return next
    })
    setTimelineSelectedIds(pasteIds)
    setNotice(`已在播放头位置粘贴 ${items.length} 个剪辑块`)
  }, [
    currentTimeMs,
    lines,
    mediaUrl,
    snapEnabled,
    snapMs,
    timedIds,
    timelineDurationMs,
  ])

  const togglePlayback = useCallback(() => {
    const audio = mediaRef.current
    const line = currentStep === 3 && precisionMode === 'word' ? lines.find(item => item.id === firstSelectedId) ?? lines[0] : undefined
    if (line && (audio ? audio.paused : !isPlaying)) {
      const position = mediaUrl && audio ? audio.currentTime * 1000 : playbackPositionRef.current
      if (position < line.startMs || position >= line.endMs) {
        playbackPositionRef.current = line.startMs
        if (audio) audio.currentTime = line.startMs / 1000
        paintPlaybackPosition(line.startMs)
        setCurrentTimeMs(line.startMs)
      }
    }
    if (mediaUrl && audio) {
      if (audio.paused) {
        const restoreMs = clamp(
          playbackPositionRef.current,
          0,
          playbackDurationMs,
        )
        if (Math.abs(audio.currentTime * 1000 - restoreMs) > 20) {
          audio.currentTime = restoreMs / 1000
        }
        void audio.play().catch(() => {
          if (mediaRef.current !== audio || audio.currentSrc !== mediaUrl) return
          setIsPlaying(false)
          setProblem('无法播放当前媒体，请检查格式或重新关联文件')
        })
      } else {
        const next = audio.currentTime * 1000
        playbackPositionRef.current = next
        paintPlaybackPosition(next)
        setCurrentTimeMs(next)
        audio.pause()
        setIsPlaying(false)
      }
      return
    }
    setIsPlaying((playing) => !playing)
  }, [mediaUrl, paintPlaybackPosition, playbackDurationMs, currentStep, precisionMode, lines, firstSelectedId, isPlaying])

  const seekBy = (amount: number) => {
    const next = clamp(playbackPositionRef.current + amount, 0, playbackDurationMs)
    playbackPositionRef.current = next
    paintPlaybackPosition(next)
    setCurrentTimeMs(next)
    if (mediaRef.current && mediaUrl) mediaRef.current.currentTime = next / 1000
  }

  const seekTo = useCallback(
    (ms: number, syncState = true) => {
      const next = clamp(ms, 0, playbackDurationMs)
      playbackPositionRef.current = next
      paintPlaybackPosition(next)
      if (syncState) setCurrentTimeMs(next)
      if (mediaRef.current && mediaUrl) mediaRef.current.currentTime = next / 1000
    },
    [mediaUrl, paintPlaybackPosition, playbackDurationMs],
  )

  useEffect(() => {
    if (currentStep !== 2 || !firstSelectedId) return
    if (selectionSeekSkipRef.current === firstSelectedId) {
      selectionSeekSkipRef.current = null
      return
    }
    selectionSeekSkipRef.current = null
    const selectedIndex = lines.findIndex((line) => line.id === firstSelectedId)
    if (selectedIndex < 0) return
    const selectedLine = lines[selectedIndex]
    const previousLine = lines[selectedIndex - 1]
    if (previousLine && timedIds.has(previousLine.id)) {
      seekTo(previousLine.startMs)
      return
    }
    if (timedIds.has(selectedLine.id)) {
      seekTo(Math.max(0, selectedLine.startMs - 5000))
    }
  }, [currentStep, firstSelectedId, lines, seekTo, timedIds])

  const snapTime = useCallback(
    (timeMs: number) => (snapEnabled ? roundTo(timeMs, snapMs) : timeMs),
    [snapEnabled, snapMs],
  )

  const toggleSnap = useCallback(() => {
    setSnapEnabled((enabled) => {
      setNotice(enabled ? '时间线吸附已关闭' : `时间线吸附已开启 · ${snapMs} ms`)
      return !enabled
    })
  }, [snapMs])

  const timeToViewPercent = useCallback(
    (timeMs: number) => ((timeMs - visibleStartMs) / Math.max(1, visibleDurationMs)) * 100,
    [visibleDurationMs, visibleStartMs],
  )

  const setVisibleRange = useCallback((start: number, end: number) => {
    const width = clamp(end - start, MIN_TIMELINE_RANGE, 1)
    const nextStart = clamp(start, 0, 1 - width)
    visibleRangeRef.current = { start: nextStart, end: nextStart + width }
    setViewStartRatio(nextStart)
    setViewEndRatio(nextStart + width)
  }, [])

  const zoomTimelineAt = useCallback((factor: number, anchorRatio = 0.5) => {
    const { start, end } = visibleRangeRef.current
    const currentWidth = end - start
    const nextWidth = clamp(currentWidth * factor, MIN_TIMELINE_RANGE, 1)
    const anchor = start + currentWidth * clamp(anchorRatio, 0, 1)
    const nextStart = anchor - nextWidth * clamp(anchorRatio, 0, 1)
    setVisibleRange(nextStart, nextStart + nextWidth)
  }, [setVisibleRange])

  const panTimeline = useCallback((deltaRatio: number) => {
    const { start, end } = visibleRangeRef.current
    setVisibleRange(start + deltaRatio, end + deltaRatio)
  }, [setVisibleRange])

  const placeLineOnTimeline = (id: string, requestedTimeMs: number) => {
    const isRejected = rejectedOverlapIds.has(id)
    if (timedIds.has(id) && !isRejected) return
    const targetIndex = lines.findIndex((line) => line.id === id)
    if (targetIndex < 0) return
    const previousTimed = [...lines.slice(0, targetIndex)]
      .reverse()
      .find(
        (line) =>
          timedIds.has(line.id) && !rejectedOverlapIds.has(line.id),
      )
    const nextTimed = lines
      .slice(targetIndex + 1)
      .find(
        (line) =>
          timedIds.has(line.id) && !rejectedOverlapIds.has(line.id),
      )
    const gapStart = Math.max(0, previousTimed?.endMs ?? 0)
    const gapEnd = Math.min(
      timelineDurationMs,
      nextTimed?.startMs ?? timelineDurationMs,
    )
    const gapDuration = gapEnd - gapStart
    if (gapDuration < MIN_LINE_DURATION_MS) return

    const fillsGap = gapDuration < DEFAULT_INSERT_DURATION_MS
    const startMs = fillsGap
      ? gapStart
      : clamp(
          snapTime(requestedTimeMs),
          gapStart,
          gapEnd - DEFAULT_INSERT_DURATION_MS,
        )
    const endMs = fillsGap ? gapEnd : startMs + DEFAULT_INSERT_DURATION_MS
    const nextTimedIds = new Set(timedIds).add(id)
    setLines((previous) =>
      previous.map((line) => {
        if (line.id !== id) return line
        return {
          ...line,
          startMs,
          endMs,
          source: 'manual',
        }
      }),
    )
    setTimedIds(nextTimedIds)
    setRejectedOverlapIds((previous) => {
      const next = new Set(previous)
      next.delete(id)
      return next
    })
    setFocusedLineId(id)
    setSelected(id)
    seekTo(startMs)
    setNotice(`第 ${targetIndex + 1} 行已加入时间线`)
  }

  const handleTimelineDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const id = event.dataTransfer.getData('application/x-shadow-lrc-line')
    if (!id) return
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1)
    placeLineOnTimeline(id, visibleStartMs + ratio * visibleDurationMs)
  }

  const lastScheduledProject = useRef<string>()
  const [saves] = useState(() => createSaveQueue<StoredSession>(
    async session => {
      await saveRecentSession(session)
      void refreshRecentSessions()
    },
    () => setProblem('最近记录保存失败，请检查磁盘空间或另存工程。'),
  ))

  const cancelRecognition = useCallback(() => {
    const id = activeRecognitionRequestRef.current
    activeRecognitionRequestRef.current = null
    draftSource.current = null
    if (id && window.shadowtickDesktop) {
      const project = recentSessionIdRef.current
      setStoppingRecognition(true)
      void window.shadowtickDesktop.cancelAlignment(id).catch(() => {
        if (project === recentSessionIdRef.current) setProblem('取消失败，请稍后重试')
      }).finally(() => setStoppingRecognition(false))
    }
    setRecognition({ status: 'idle', progress: 0, message: '', draft: [], alignedIds: [] })
  }, [])

  const prepareSwitch = async (token: number) => {
    try { await saves.flush() }
    catch {
      if (token !== switchToken.current || !window.confirm('最近记录保存失败。仍要放弃未保存的修改并切换工程吗？')) return false
      saves.discard()
    }
    return token === switchToken.current
  }

  const beginProject = (id: string, next: LyricLine[], timed: Set<string>, replaceMedia: boolean) => {
    cancelRecognition()
    cancelTimelineDragRef.current?.()
    cancelPrecisionScrubRef.current?.()
    mediaRef.current?.pause()
    setIsPlaying(false)
    setIsScrubbing(false)
    if (replaceMedia) {
      mediaAnalysisAbortRef.current?.abort()
      mediaAnalysisAbortRef.current = null
      setConfirmedDuration(undefined)
      setWaveformStatus('idle')
    }
    recentSessionIdRef.current = id
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current)
    historyTimerRef.current = null
    historyPastRef.current = []
    historyFutureRef.current = []
    historyRestoringRef.current = false
    const conflicts = findTimingConflictIds(next, timed)
    const baseline = createEditSnapshot(next, timed, conflicts)
    currentEditSnapshotRef.current = lastCommittedSnapshotRef.current = baseline
    setRejectedOverlapIds(conflicts)
    updateHistoryAvailability()
    setEditingLineId(null)
    setLyricContextMenu(null)
    setTimelineSelectedIds(new Set())
    timelineClipboardRef.current = []
    timelineSelectionAnchorRef.current = null
    setProblem('')
  }

  const analyze = useCallback(async (file: Blob, path: string) => {
    mediaAnalysisAbortRef.current?.abort()
    const controller = new AbortController()
    mediaAnalysisAbortRef.current = controller
    setWaveformStatus('running')
    try {
      const analysis = await extractMediaAnalysis(file, path, controller.signal)
      if (mediaAnalysisAbortRef.current !== controller) return
      setWaveform(analysis.waveform)
      setSpectrum(analysis.spectrum)
      setWaveformStatus('ready')
    } catch (error) {
      if (controller.signal.aborted || mediaAnalysisAbortRef.current !== controller) return
      setWaveformStatus('error')
      setProblem(error instanceof Error ? error.message : '媒体分析失败，请重新选择媒体')
    } finally {
      if (mediaAnalysisAbortRef.current === controller) mediaAnalysisAbortRef.current = null
    }
  }, [])

  const handleMedia = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    event.currentTarget.value = ''
    if (!await prepareSwitch(++switchToken.current)) return
    beginProject(crypto.randomUUID(), lines, timedIds, true)
    setDurationMs(DEFAULT_DURATION_MS)
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    const url = URL.createObjectURL(file)
    objectUrlRef.current = url
    const kind: MediaKind = file.type.startsWith('video/') ? 'video' : 'audio'
    setMediaUrl(url)
    setMediaName(file.name)
    setMediaKind(kind)
    setMediaBlob(file)
    setMediaPath(getDesktopMediaPath(file))
    playbackPositionRef.current = 0
    setCurrentTimeMs(0)
    setWaveform([])
    setSpectrum([])
    await analyze(file, getDesktopMediaPath(file))
  }

  const activateAnalysisMode = useCallback(async (mode: 'mix' | 'voice') => {
    setWaveformMode(mode)
    if (!mediaBlob || (mode === 'mix' ? (waveform[0]?.length ?? 0) >= 16_384 : spectrum.length >= 2_048)) return
    await analyze(mediaBlob, mediaPath)
  }, [mediaBlob, mediaPath, spectrum.length, waveform, analyze])

  const handleLyricsFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    event.currentTarget.value = ''
    const token = ++switchToken.current
    const text = await file.text().catch(() => '')
    if (token !== switchToken.current) return
    const imported = parseImportedFile(file.name, text)
    if (!imported.length) { setProblem('无法读取有效歌词，请检查文件内容'); return }
    if (!await prepareSwitch(token)) return
    setPasteText(text)
    const extension = file.name.split('.').pop()?.toLowerCase()
    const format =
      extension === 'lrc' || extension === 'srt' || extension === 'ass' || extension === 'ssa'
        ? extension
        : detectLyricsTextFormat(text)
    const hasTimecodes = format !== 'plain'
    const importedTimedIds = hasTimecodes ? new Set(imported.map((line) => line.id)) : new Set<string>()
    beginProject(crypto.randomUUID(), imported, importedTimedIds, false)
    setLines(imported)
    setSelectedIds(new Set([imported[0].id]))
    setTimedIds(importedTimedIds)
    setFocusedLineId(imported[0].id)
    setOutputBaseName(file.name.replace(/\.[^.]+$/, ''))
    setNotice(`已导入 ${imported.length} 行${hasTimecodes ? '带时间码的歌词' : '歌词'}`)
  }

  const importPastedLyrics = async () => {
    const format = detectLyricsTextFormat(pasteText)
    const imported = parseLyricsText(pasteText, format)
    if (!imported.length) {
      setNotice('先粘贴几行歌词')
      return
    }
    if (!await prepareSwitch(++switchToken.current)) return
    const importedTimedIds = format === 'plain' ? new Set<string>() : new Set(imported.map((line) => line.id))
    beginProject(crypto.randomUUID(), imported, importedTimedIds, false)
    setLines(imported)
    setSelectedIds(new Set([imported[0].id]))
    setTimedIds(importedTimedIds)
    setFocusedLineId(imported[0].id)
    setNotice(`已从文本载入 ${imported.length} 行${format === 'plain' ? '' : '时间轴内容'}`)
  }

  const refreshRecentSessions = useCallback(async () => {
    try {
      setRecentSessions(await listRecentSessions())
    } catch {
      setRecentSessions([])
    }
  }, [])

  const saveTemporaryState = useCallback(() => {
    const state: TemporaryWorkState = {
      version: 1,
      savedAt: new Date().toISOString(),
      outputBaseName,
      pasteText,
      lines,
      timedIds: [...timedIds],
      selectedId: firstSelectedId,
      currentTimeMs: playbackPositionRef.current,
      durationMs,
      playbackRate,
      mediaName,
      mediaKind,
      waveform,
      spectrum,
      waveformMode,
      globalOffsetMs,
      snapMs,
      snapEnabled,
      precisionMode,
      wordZoom,
    }
    downloadText(
      `${outputBaseName.trim() || 'shadow-lrc'}.shadowlrc`,
      JSON.stringify(state, null, 2),
    )
    setNotice(`已发起工程下载${mediaName ? ' · 媒体文件需在其他设备上重新关联' : ''}`)
  }, [
    currentTimeMs,
    durationMs,
    firstSelectedId,
    globalOffsetMs,
    lines,
    mediaKind,
    mediaName,
    outputBaseName,
    pasteText,
    playbackRate,
    snapEnabled,
    snapMs,
    spectrum,
    timedIds,
    waveform,
    waveformMode,
    precisionMode,
    wordZoom,
  ])

  const applyWorkState = (state: TemporaryWorkState) => {
    setPrecisionMode(state.precisionMode === 'word' ? 'word' : 'line')
    setWordZoom([1, 2, 4, 8].includes(state.wordZoom ?? 1) ? state.wordZoom ?? 1 : 1)
    setOutputBaseName(state.outputBaseName || 'shadow-lrc')
    setPasteText(state.pasteText || '')
    const restoredLines = Array.isArray(state.lines) ? restoreLrcTiming(state.lines.map(normalizeLineWords), state.pasteText || '') : []
    const restoredDuration = Number.isFinite(state.durationMs)
      ? state.durationMs
      : DEFAULT_DURATION_MS
    const requestedTimedIds = new Set(state.timedIds || [])
    const restoredTimedIds = retainValidTimedIds(
      restoredLines,
      requestedTimedIds,
    )
    const repairedCount = requestedTimedIds.size - restoredTimedIds.size
    beginProject(crypto.randomUUID(), restoredLines, restoredTimedIds, true)
    setLines(restoredLines)
    setTimedIds(restoredTimedIds)
    setMediaPath('')
    setFocusedLineId(state.selectedId ?? null)
    setSelectedIds(new Set(state.selectedId ? [state.selectedId] : []))
    setCurrentTimeMs(Number.isFinite(state.currentTimeMs) ? state.currentTimeMs : 0)
    playbackPositionRef.current = Number.isFinite(state.currentTimeMs) ? state.currentTimeMs : 0
    setDurationMs(restoredDuration)
    setPlaybackRate(Number.isFinite(state.playbackRate) ? state.playbackRate : 1)
    const restoredWaveform = normalizeStoredWaveform(state.waveform)
    setWaveform(restoredWaveform)
    setWaveformStatus(restoredWaveform[0]?.length ? 'ready' : 'idle')
    setSpectrum(Array.isArray(state.spectrum) ? state.spectrum : [])
    setWaveformMode(state.waveformMode === 'voice' ? 'voice' : 'mix')
    setGlobalOffsetMs(Number.isFinite(state.globalOffsetMs) ? state.globalOffsetMs : 0)
    setSnapMs(Number.isFinite(state.snapMs) ? state.snapMs : 10)
    setSnapEnabled(state.snapEnabled !== false)
    setMediaName(state.mediaName || '')
    setMediaKind(state.mediaKind === 'video' ? 'video' : 'audio')
    setMediaBlob(null)
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    objectUrlRef.current = ''
    setMediaUrl('')
    setRecentOpen(false)
    const restoredMessage = state.mediaName
      ? `临时状态已恢复 · 请重新关联 ${state.mediaName}`
      : '临时状态已恢复'
    setNotice(
      repairedCount
        ? `${restoredMessage} · 已解除 ${repairedCount} 行异常时间占用`
        : restoredMessage,
    )
  }

  const handleWorkStateFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const token = ++switchToken.current
      const state = JSON.parse(await file.text()) as TemporaryWorkState
      if (state.version !== 1 || !Array.isArray(state.timedIds) || typeof state.pasteText !== 'string') throw new Error('invalid state')
      checkedLines(state.lines)
      if (!await prepareSwitch(token)) return
      applyWorkState(state)
    } catch {
      setProblem('无法读取这个临时状态文件')
    } finally {
      event.target.value = ''
    }
  }

  const restoreRecentSession = async (id: string) => {
    try {
      const token = ++switchToken.current
      if (!await prepareSwitch(token)) return
      if (id === recentSessionIdRef.current) { setRecentOpen(false); return }
      const session = await getRecentSession(id)
      if (token !== switchToken.current) return
      if (!session) throw new Error('missing session')
      checkedLines(session.lines)
      const requestedTimedIds = new Set(session.timedIds)
      const restoredLines = restoreLrcTiming(session.lines.map(normalizeLineWords), session.pasteText || '')
      const restoredTimedIds = retainValidTimedIds(
        restoredLines,
        requestedTimedIds,
      )
      const repairedCount = requestedTimedIds.size - restoredTimedIds.size
      if (!await prepareSwitch(token)) return
      const url = session.mediaBlob ? URL.createObjectURL(session.mediaBlob) : ''
      beginProject(session.id, restoredLines, restoredTimedIds, true)
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
      objectUrlRef.current = url
      setOutputBaseName(session.outputBaseName)
      setPasteText(session.pasteText)
      setLines(restoredLines)
      setPrecisionMode(session.precisionMode === 'word' ? 'word' : 'line')
      setWordZoom([1, 2, 4, 8].includes(session.wordZoom ?? 1) ? session.wordZoom ?? 1 : 1)
      setTimedIds(restoredTimedIds)
      setFocusedLineId(session.selectedId ?? null)
      setSelectedIds(new Set(session.selectedId ? [session.selectedId] : []))
      setCurrentTimeMs(session.currentTimeMs)
      playbackPositionRef.current = session.currentTimeMs
      setDurationMs(session.durationMs)
      setPlaybackRate(session.playbackRate)
      setMediaName(session.mediaName)
      setMediaKind(session.mediaKind)
      setMediaBlob(session.mediaBlob)
      setMediaPath(session.mediaPath ?? '')
      setMediaUrl(url)
      setWaveform(normalizeStoredWaveform(session.waveform))
      setSpectrum(Array.isArray(session.spectrum) ? session.spectrum : [])
      setWaveformMode(session.waveformMode)
      setGlobalOffsetMs(session.globalOffsetMs)
      setSnapMs(session.snapMs)
      setSnapEnabled(session.snapEnabled !== false)
      setRecentOpen(false)
      setNotice(
        `已重新打开 ${session.outputBaseName} / ${session.mediaName}${
          repairedCount ? ` · 已解除 ${repairedCount} 行异常时间占用` : ''
        }`,
      )
    } catch {
      setProblem('无法重新打开这条最近记录')
    }
  }

  const runRecognition = async () => {
    if (stoppingRecognition || activeRecognitionRequestRef.current) return
    const bridge = window.shadowtickDesktop
    if (!bridge || !mediaBlob || !lines.length) return
    const requestId = crypto.randomUUID()
    activeRecognitionRequestRef.current = requestId
    draftSource.current = null
    const source = currentEditSnapshotKey
    const current = () => activeRecognitionRequestRef.current === requestId
    setRecognition({ status: 'running', progress: 1, message: '正在检查模型', draft: [], alignedIds: [] })
    try {
      const modelStatus = await bridge.getModelStatus()
      if (!current()) return
      if (modelStatus.packages.some(item => item.required && !item.ready)) {
        setSettingsOpen(true)
        throw new Error('请先下载或修复所需模型')
      }
      const path = mediaPath || await bridge.selectMediaFile()
      if (!current()) return
      if (!path) { cancelRecognition(); return }
      setMediaPath(path)
      const result = await bridge.alignLyrics({
        requestId, mediaPath: path, durationMs: confirmedDuration ?? durationMs,
        lines: lines.map(({ id, text }) => ({ id, text })),
      })
      if (!current()) return
      if (editSnapshotKey(currentEditSnapshotRef.current) !== source) {
        throw new Error('歌词或时间已修改，请重新生成草稿')
      }
      const ids = new Set(lines.map(line => line.id))
      const aligned = (result.aligned ?? []).filter(item => ids.has(item.id) && isValidTimingRange(item, confirmedDuration))
      if (!aligned.length) throw new Error('没有可用的对齐结果，请检查歌词与媒体')
      const byId = new Map(aligned.map(item => [item.id, item]))
      const draft = lines.map(line => {
        const item = byId.get(line.id)
        return item ? { ...line, startMs: item.startMs, endMs: item.endMs, source: 'ai' as const, confidence: item.confidence } : line
      })
      draftSource.current = source
      setRecognition({ status: 'success', progress: 100, message: '草稿已生成', draft, alignedIds: [...byId.keys()] })
      if (result.warnings?.length) setProblem(result.warnings[0])
    } catch (error) {
      if (!current()) return
      const message = error instanceof Error ? error.message : 'AI 对齐失败'
      setRecognition({ status: 'error', progress: 0, message, draft: [], alignedIds: [] })
      setProblem(message)
    } finally {
      if (current()) activeRecognitionRequestRef.current = null
    }
  }

  const applyRecognitionDraft = () => {
    if (!recognition.draft.length) return
    if (draftSource.current !== currentEditSnapshotKey || draftSource.current !== editSnapshotKey(currentEditSnapshotRef.current)) {
      cancelRecognition()
      setProblem('歌词或时间已修改，请重新生成草稿')
      return
    }
    const alignedIds = retainValidTimedIds(recognition.draft, new Set(recognition.alignedIds), confirmedDuration)
    const patches = new Map(recognition.draft.filter(line => alignedIds.has(line.id)).map(line => [line.id, line]))
    commitPendingHistory()
    setLines(lines.map(line => patches.get(line.id) ?? line))
    setTimedIds(new Set([...timedIds, ...alignedIds]))
    setTimelineSelectedIds(new Set())
    cancelRecognition()
    setNotice(`已应用 ${alignedIds.size} 行 AI 对齐草稿`)
  }

  const saveWordTimings = useCallback((updates: Array<{ id: string; words: LyricWord[] }>) => {
    commitPendingHistory()
    const byId = new Map(updates.map(update => [update.id, update.words]))
    const next = currentEditSnapshotRef.current.lines.map(line => byId.has(line.id) ? { ...line, words: byId.get(line.id)! } : line)
    const snapshot = createEditSnapshot(next, timedIds, rejectedOverlapIds)
    currentEditSnapshotRef.current = snapshot
    setLines(next)
    commitHistorySnapshot(snapshot)
  }, [commitPendingHistory, commitHistorySnapshot, timedIds, rejectedOverlapIds])

  const saveWordTiming = useCallback((id: string, words: LyricWord[]) => saveWordTimings([{ id, words }]), [saveWordTimings])

  const wordLine = lines.find(item => item.id === firstSelectedId) ?? lines[0]
  const wordWaveform = useMemo(() => {
    if (!wordLine) return null
    const start = Math.max(0, wordLine.startMs / Math.max(1, durationMs))
    const end = Math.min(1, wordLine.endMs / Math.max(1, durationMs))
    if (waveformMode === 'voice' && vocalSpectrum.length) return <div className="word-real-wave"><SpectrumCanvas columns={vocalSpectrum} viewStartRatio={start} viewEndRatio={end} visibleStartMs={wordLine.startMs} visibleDurationMs={wordLine.endMs - wordLine.startMs} /></div>
    if (waveformMode === 'mix' && waveform.length) {
      const channels = waveform.map(channel => channel.slice(Math.floor(start * channel.length), Math.ceil(end * channel.length)))
      return <div className="word-real-wave"><WaveformCanvas channels={channels} visibleStartMs={wordLine.startMs} visibleDurationMs={wordLine.endMs - wordLine.startMs} /></div>
    }
    return <div className="word-wave-empty">{waveformStatus === 'running' ? '正在生成媒体分析…' : waveformStatus === 'error' ? '媒体分析失败，请重新选择媒体' : '载入媒体后显示波形与频谱'}</div>
  }, [wordLine?.startMs, wordLine?.endMs, waveform, vocalSpectrum, waveformMode, waveformStatus, durationMs])
  const incompleteWordLines = useMemo(() => lines.filter(line => ['partial', 'invalid'].includes(wordTimingStatus(line))), [lines])
  const [exportPreviewMode, setExportPreviewMode] = useState<'line' | 'word'>('line')

  const exportFile = (format: 'lrc' | 'srt' | 'ass') => {
    if (validation.errors.length) {
      setNotice(`导出已阻止 · ${validation.errors[0]}`)
      return
    }
    if (format === 'ass' && incompleteWordLines.length) {
      setNotice('请先完成或修正逐字时间，再导出 ASS。'); return
    }
    const baseName = outputBaseName.trim() || 'shadow-lrc'
    const content =
      format === 'lrc'
        ? buildLrc(fillTimedLineGapsForLrc(lines, timedIds), globalOffsetMs)
        : format === 'srt'
          ? buildSrt(lines, globalOffsetMs)
          : buildAss(lines, globalOffsetMs)
    downloadText(`${baseName}.${format}`, content)
    setNotice(`已发起 ${format.toUpperCase()} 下载 · ${validation.warnings.length ? '含警告' : '校验通过'}`)
  }

  // Preview only the affected clips; history, validation and persistence run on release.
  const createTimelinePreview = () => {
    cancelTimelineDragRef.current?.()
    commitPendingHistory()
    const nodes = new Map(
      Array.from(timelineRef.current?.querySelectorAll<HTMLElement>('.timeline-segment') ?? [])
        .map((node) => [node.dataset.lineId!, node] as const),
    )
    const patches = new Map<string, { startMs: number; endMs: number }>()
    return {
      update(id: string, startMs: number, endMs: number) {
        patches.set(id, { startMs, endMs })
        const node = nodes.get(id)
        if (!node) return
        const start = clamp(timeToViewPercent(startMs), 0, 100)
        const end = clamp(timeToViewPercent(endMs), 0, 100)
        node.style.setProperty('--drag-left', `${start}%`)
        node.style.setProperty('--drag-width', `${Math.max(0, end - start)}%`)
      },
      finish(cancelled: boolean) {
        nodes.forEach((node) => {
          node.style.removeProperty('--drag-left')
          node.style.removeProperty('--drag-width')
        })
        cancelTimelineDragRef.current = null
        setGlobalDragCursor(null)
        if (!cancelled) {
          flushSync(() => setLines((previous) => previous.map((line) => {
            const patch = patches.get(line.id)
            return patch && (patch.startMs !== line.startMs || patch.endMs !== line.endMs)
              ? { ...line, ...patch } : line
          })))
          commitPendingHistory()
        }
      },
    }
  }

  useEffect(() => () => cancelTimelineDragRef.current?.(), [currentStep])

  const beginDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    id: string,
    edge: 'start' | 'end',
  ) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(timelineSelectedIds)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      selectTimelineLines(next, next.has(id) ? id : undefined)
      timelineSelectionAnchorRef.current = next.has(id) ? id : null
      return
    }
    const track = timelineRef.current
    const timedIndex = timedLines.findIndex(({ line }) => line.id === id)
    const line = timedLines[timedIndex]?.line
    if (!track || !line) return
    selectTimelineLines(new Set([id]), id)
    timelineSelectionAnchorRef.current = id
    const preview = createTimelinePreview()
    const width = track.clientWidth || 1
    setGlobalDragCursor('ew-resize')
    const originX = event.clientX
    const originBoundary = edge === 'start' ? line.startMs : line.endMs
    const onMove = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientX - originX) / width) * visibleDurationMs
      const previousTimed = timedLines[timedIndex - 1]?.line
      const nextTimed = timedLines[timedIndex + 1]?.line
      const minimum =
        edge === 'start'
          ? previousTimed?.endMs ?? 0
          : line.startMs + MIN_LINE_DURATION_MS
      const maximum =
        edge === 'start'
          ? line.endMs - MIN_LINE_DURATION_MS
          : nextTimed?.startMs ?? timelineDurationMs
      const rawBoundary = originBoundary + delta
      const neighborBoundary =
        edge === 'start' ? previousTimed?.endMs : nextTimed?.startMs
      const magneticThreshold = (visibleDurationMs / width) * 8
      const snappedBoundary = snapEnabled ? magneticSnap(rawBoundary, [0], neighborBoundary === undefined ? [] : [neighborBoundary], magneticThreshold, snapMs) : rawBoundary
      const boundary = clamp(
        snappedBoundary,
        Math.max(0, minimum),
        Math.max(Math.max(0, minimum), maximum),
      )
      preview.update(id, edge === 'start' ? boundary : line.startMs, edge === 'end' ? boundary : line.endMs)
    }
    cancelTimelineDragRef.current = trackPointerDrag(event.pointerId, onMove, (cancelled) => {
      preview.finish(cancelled)
      setNotice(cancelled ? '已取消时间调整' : '时间区间已更新')
    })
  }

  const beginSegmentMove = (
    event: ReactPointerEvent<HTMLDivElement>,
    id: string,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    const track = timelineRef.current
    const line = timedLines.find(({ line: candidate }) => candidate.id === id)?.line
    if (!track || !line) return

    let movingIds: Set<string>
    if (event.shiftKey && timelineSelectionAnchorRef.current) {
      const orderedIds = timedLines.map(({ line: candidate }) => candidate.id)
      const anchorIndex = orderedIds.indexOf(timelineSelectionAnchorRef.current)
      const currentIndex = orderedIds.indexOf(id)
      if (anchorIndex >= 0 && currentIndex >= 0) {
        const start = Math.min(anchorIndex, currentIndex)
        const end = Math.max(anchorIndex, currentIndex)
        movingIds = new Set(orderedIds.slice(start, end + 1))
      } else {
        movingIds = new Set([id])
      }
    } else if (event.ctrlKey || event.metaKey) {
      movingIds = new Set(timelineSelectedIds)
      if (movingIds.has(id)) movingIds.delete(id)
      else movingIds.add(id)
    } else {
      movingIds = timelineSelectedIds.has(id)
        ? new Set(timelineSelectedIds)
        : new Set([id])
    }
    selectTimelineLines(movingIds, movingIds.has(id) ? id : undefined)
    timelineSelectionAnchorRef.current = movingIds.has(id) ? id : null
    if (!movingIds.has(id)) return

    const movingLines = timedLines
      .map(({ line: candidate }) => candidate)
      .filter((candidate) => movingIds.has(candidate.id))
    const origins = new Map(
      movingLines.map((candidate) => [
        candidate.id,
        {
          startMs: candidate.startMs,
          endMs: Math.max(
            candidate.endMs,
            candidate.startMs + MIN_LINE_DURATION_MS,
          ),
        },
      ]),
    )
    let minimumDelta = Number.NEGATIVE_INFINITY
    let maximumDelta = Number.POSITIVE_INFINITY
    movingLines.forEach((candidate) => {
      const origin = origins.get(candidate.id)
      if (!origin) return
      const lineIndex = lines.findIndex((item) => item.id === candidate.id)
      const previousTimed = [...lines.slice(0, lineIndex)]
        .reverse()
        .find((item) => timedIds.has(item.id) && !movingIds.has(item.id))
      const nextTimed = lines
        .slice(lineIndex + 1)
        .find((item) => timedIds.has(item.id) && !movingIds.has(item.id))
      minimumDelta = Math.max(
        minimumDelta,
        (previousTimed?.endMs ?? 0) - origin.startMs,
        -origin.startMs,
      )
      maximumDelta = Math.min(
        maximumDelta,
        (nextTimed?.startMs ?? timelineDurationMs) - origin.endMs,
        timelineDurationMs - origin.endMs,
      )
    })
    if (maximumDelta < minimumDelta) return

    const preview = createTimelinePreview()
    const width = track.clientWidth || 1
    setGlobalDragCursor('grabbing')
    const originX = event.clientX
    const originStart = line.startMs
    const groupStart = Math.min(...movingLines.map((candidate) => candidate.startMs))
    const groupEnd = Math.max(
      ...movingLines.map((candidate) =>
        Math.max(candidate.endMs, candidate.startMs + MIN_LINE_DURATION_MS),
      ),
    )
    const fixedBoundaries = timedLines
      .map(({ line: candidate }) => candidate)
      .filter((candidate) => !movingIds.has(candidate.id))
      .flatMap((candidate) => [candidate.startMs, candidate.endMs])
    let moved = false
    let latestDelta = 0

    const onMove = (moveEvent: PointerEvent) => {
      const rawDelta = ((moveEvent.clientX - originX) / width) * visibleDurationMs
      if (Math.abs(moveEvent.clientX - originX) >= 2) moved = true
      if (!moved) return
      const magneticThreshold = (visibleDurationMs / width) * 8
      const snappedDelta = snapEnabled ? magneticSnap(originStart + rawDelta, [groupStart - originStart, groupEnd - originStart], fixedBoundaries, magneticThreshold, snapMs) - originStart : rawDelta
      latestDelta = clamp(snappedDelta, minimumDelta, maximumDelta)
      origins.forEach((origin, movingId) => {
        preview.update(movingId, origin.startMs + latestDelta, origin.endMs + latestDelta)
      })
    }
    cancelTimelineDragRef.current = trackPointerDrag(event.pointerId, onMove, (cancelled) => {
      preview.finish(cancelled)
      if (cancelled) setNotice('已取消移动')
      else if (moved) setNotice(`${movingIds.size} 个字幕片段位置已更新`)
      else seekTo(originStart)
    })
  }

  const beginTimelineMarquee = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('.timeline-segment')) return
    event.preventDefault()
    const track = event.currentTarget
    const rect = track.getBoundingClientRect()
    const originX = clamp(event.clientX - rect.left, 0, rect.width)
    const originY = clamp(event.clientY - rect.top, 0, rect.height)
    const additive = event.ctrlKey || event.metaKey
    const baseSelection = additive
      ? new Set(timelineSelectedIds)
      : new Set<string>()
    const lineById = new Map(
      timedLines.map(({ line }) => [line.id, line]),
    )
    let latestSelection = baseSelection
    let moved = false

    const updateMarquee = (clientX: number, clientY: number) => {
      const currentX = clamp(clientX - rect.left, 0, rect.width)
      const currentY = clamp(clientY - rect.top, 0, rect.height)
      const left = Math.min(originX, currentX)
      const top = Math.min(originY, currentY)
      const width = Math.abs(currentX - originX)
      const height = Math.abs(currentY - originY)
      moved ||= width >= 3 || height >= 3
      setTimelineMarquee({ left, top, width, height })
      const selectionRect = {
        top: rect.top + top,
        bottom: rect.top + top + height,
      }
      const selectionStartMs =
        visibleStartMs + (left / Math.max(1, rect.width)) * visibleDurationMs
      const selectionEndMs =
        visibleStartMs +
        ((left + width) / Math.max(1, rect.width)) * visibleDurationMs
      const next = new Set(baseSelection)
      track
        .querySelectorAll<HTMLElement>('.timeline-segment[data-line-id]')
        .forEach((segment) => {
          const segmentRect = segment.getBoundingClientRect()
          const lineId = segment.dataset.lineId
          const line = lineId ? lineById.get(lineId) : undefined
          if (!lineId || !line) return
          const effectiveEnd = Math.max(
            line.endMs,
            line.startMs + MIN_LINE_DURATION_MS,
          )
          const timeOverlap =
            Math.min(effectiveEnd, selectionEndMs) -
            Math.max(line.startMs, selectionStartMs)
          const intersects =
            timeOverlap > 0 &&
            segmentRect.bottom >= selectionRect.top &&
            segmentRect.top <= selectionRect.bottom
          if (intersects) next.add(lineId)
        })
      setTimelineSelectedIds(next)
      latestSelection = next
    }

    const onMove = (moveEvent: PointerEvent) => {
      moveEvent.preventDefault()
      updateMarquee(moveEvent.clientX, moveEvent.clientY)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setTimelineMarquee(null)
      if (!moved && !additive) {
        setTimelineSelectedIds(new Set())
      } else if (latestSelection.size === 1) {
        focusPrecisionLine([...latestSelection][0])
      }
    }
    setTimelineMarquee({ left: originX, top: originY, width: 0, height: 0 })
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const seekFromTransportPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = clamp(
      (event.clientX - rect.left) / Math.max(1, rect.width),
      0,
      1,
    )
    seekTo(ratio * playbackDurationMs)
  }

  const cancelPrecisionScrubRef = useRef<(() => void) | null>(null)
  useEffect(() => () => cancelPrecisionScrubRef.current?.(), [currentStep, precisionMode])
  const beginPrecisionScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !analysisSurfaceRef.current) return
    event.preventDefault()
    cancelPrecisionScrubRef.current?.()
    const rect = analysisSurfaceRef.current.getBoundingClientRect()
    setIsScrubbing(true)
    setGlobalDragCursor('ew-resize')
    cancelPrecisionScrubRef.current = beginMediaScrub(event, {
      media: mediaRef.current, playing: isPlaying,
      position: x => visibleStartMs + clamp((x - rect.left) / Math.max(1, rect.width), 0, 1) * visibleDurationMs,
      seek: seekTo, onPlaying: setIsPlaying,
      onFinish: () => { cancelPrecisionScrubRef.current = null; setGlobalDragCursor(null); setIsScrubbing(false) },
    })
  }

  const beginRangeDrag = (
    event: ReactPointerEvent<HTMLDivElement | HTMLButtonElement>,
    mode: 'pan' | 'start' | 'end',
  ) => {
    event.preventDefault()
    event.stopPropagation()
    const navigator = event.currentTarget.closest('.timeline-range-navigator')
    if (!(navigator instanceof HTMLElement)) return
    setGlobalDragCursor(mode === 'pan' ? 'grabbing' : 'ew-resize')
    const originX = event.clientX
    const originStart = viewStartRatio
    const originEnd = viewEndRatio
    const onMove = (moveEvent: PointerEvent) => {
      const delta = (moveEvent.clientX - originX) / Math.max(1, navigator.clientWidth)
      if (mode === 'pan') {
        const width = originEnd - originStart
        setVisibleRange(originStart + delta, originStart + delta + width)
      } else if (mode === 'start') {
        setVisibleRange(Math.min(originStart + delta, originEnd - MIN_TIMELINE_RANGE), originEnd)
      } else {
        setVisibleRange(originStart, Math.max(originEnd + delta, originStart + MIN_TIMELINE_RANGE))
      }
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setGlobalDragCursor(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const handleTimelineWheel = useCallback((event: WheelEvent) => {
    event.preventDefault()
    const rect = (event.currentTarget as HTMLDivElement).getBoundingClientRect()
    const anchor = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1)
    const normalizedDelta = timelineWheelDelta(event, rect.width)
    if (!normalizedDelta) return
    if (event.altKey || event.ctrlKey || event.metaKey) {
      pendingTimelineWheelRef.current = {
        mode: 'zoom',
        factor: normalizedDelta > 0 ? 1.18 : 0.84,
        anchorRatio: anchor,
      }
    } else {
      const pending = pendingTimelineWheelRef.current
      const width = visibleRangeRef.current.end - visibleRangeRef.current.start
      const deltaRatio = (normalizedDelta / Math.max(1, rect.width)) * width
      pendingTimelineWheelRef.current = {
        mode: 'pan',
        deltaRatio: pending?.mode === 'pan' ? pending.deltaRatio + deltaRatio : deltaRatio,
      }
    }
    if (timelineWheelFrameRef.current !== null) return
    timelineWheelFrameRef.current = window.requestAnimationFrame(() => {
      timelineWheelFrameRef.current = null
      const pending = pendingTimelineWheelRef.current
      pendingTimelineWheelRef.current = null
      if (!pending) return
      if (pending.mode === 'zoom') {
        zoomTimelineAt(pending.factor, pending.anchorRatio)
      } else {
        panTimeline(pending.deltaRatio)
      }
    })
  }, [panTimeline, zoomTimelineAt])

  useEffect(() => {
    const surface = analysisSurfaceRef.current
    if (currentStep !== 3 || !surface) return
    surface.addEventListener('wheel', handleTimelineWheel, { passive: false })
    return () => surface.removeEventListener('wheel', handleTimelineWheel)
  }, [currentStep, handleTimelineWheel])

  useEffect(() => () => {
    if (timelineWheelFrameRef.current !== null) {
      window.cancelAnimationFrame(timelineWheelFrameRef.current)
    }
  }, [])

  const beginScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    scrubWasPlayingRef.current = mediaRef.current
      ? !mediaRef.current.paused
      : isPlaying
    setIsScrubbing(true)
    setGlobalDragCursor('ew-resize')
    seekFromTransportPointer(event)

    const media = mediaRef.current
    if (mediaUrl && media?.paused) {
      void media.play()
        .then(() => setIsPlaying(true))
        .catch(() => undefined)
    } else if (!mediaUrl) {
      setIsPlaying(true)
    }
  }

  const moveScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    event.preventDefault()
    seekFromTransportPointer(event)
  }

  const endScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
      setIsScrubbing(false)
      setGlobalDragCursor(null)
      return
    }
    seekFromTransportPointer(event)
    event.currentTarget.releasePointerCapture(event.pointerId)
    setIsScrubbing(false)
    setGlobalDragCursor(null)
    if (!scrubWasPlayingRef.current) {
      mediaRef.current?.pause()
      setIsPlaying(false)
    }
  }

  useEffect(() => {
    const audio = mediaRef.current
    if (!audio) return
    audio.playbackRate = playbackRate
  }, [currentStep, mediaUrl, playbackRate])

  useEffect(() => {
    const audio = mediaRef.current
    if (!audio) return
    const onLoaded = () => {
      if (audio.currentSrc !== mediaUrl || !Number.isFinite(audio.duration) || audio.duration <= 0) return
      const nextDuration = audio.duration * 1000
      setConfirmedDuration(nextDuration)
      setDurationMs(nextDuration)
      const restoreMs = clamp(playbackPositionRef.current, 0, nextDuration)
      audio.currentTime = restoreMs / 1000
      paintPlaybackPosition(restoreMs)
      setCurrentTimeMs(restoreMs)
    }
    const onEnded = () => {
      const next = audio.currentTime * 1000
      playbackPositionRef.current = next
      paintPlaybackPosition(next)
      setCurrentTimeMs(next)
      setIsPlaying(false)
    }
    const onPlay = () => setIsPlaying(true)
    const onPause = () => setIsPlaying(false)
    audio.addEventListener('playing', onPlay)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('error', onPause)
    if (audio.readyState >= 1 && audio.currentSrc === mediaUrl && !confirmedDuration) onLoaded()
    audio.addEventListener('loadedmetadata', onLoaded)
    audio.addEventListener('ended', onEnded)
    return () => {
      audio.removeEventListener('playing', onPlay)
      audio.removeEventListener('pause', onPause)
      audio.removeEventListener('error', onPause)
      audio.removeEventListener('loadedmetadata', onLoaded)
      audio.removeEventListener('ended', onEnded)
    }
  }, [currentStep, mediaUrl, paintPlaybackPosition])

  useEffect(() => {
    if (!mediaUrl || !isPlaying) return
    let frame = 0
    const syncPlaybackClock = () => {
      const media = mediaRef.current
      if (media) {
        const next = media.currentTime * 1000
        playbackPositionRef.current = next
        paintPlaybackPosition(next)
        const nextLineId = playbackLineAt(timedLines, next)
        const changedLine = playbackLineIdRef.current !== nextLineId
        if (changedLine) {
          const container = currentStep === 2 ? timingLyricsRef.current
            : currentStep === 3 ? precisionLyricsRef.current : exportLyricsRef.current
          const activeClass = currentStep === 2 ? 'is-playback-active' : 'is-active'
          container?.querySelector(`.${activeClass}`)?.classList.remove(activeClass)
          if (nextLineId) {
            const row = currentStep === 2 ? timingRowRefs.current.get(nextLineId)
              : container?.querySelector(`[data-line-id="${CSS.escape(nextLineId)}"]`)
            row?.classList.add(activeClass)
          }
          playbackLineIdRef.current = nextLineId
          setPlaybackLineId(nextLineId)
        }
        const now = performance.now()
        // The DOM clock and cursor already follow every frame. Only resync the full
        // timeline on line changes or when a zoomed viewport needs to follow.
        const interval = currentStep === 3 ? clamp(visibleDurationMs * 0.06, 80, 500) : 80
        if (!(currentStep === 3 && precisionMode === 'word') && (changedLine || now - playbackStateSyncRef.current >= interval)) {
          playbackStateSyncRef.current = now
          setCurrentTimeMs(next)
        }
      }
      frame = window.requestAnimationFrame(syncPlaybackClock)
    }
    frame = window.requestAnimationFrame(syncPlaybackClock)
    return () => window.cancelAnimationFrame(frame)
  }, [currentStep, precisionMode, isPlaying, mediaUrl, paintPlaybackPosition, timedLines, visibleDurationMs])

  useEffect(() => {
    void refreshRecentSessions()
  }, [refreshRecentSessions])

  useEffect(() => {
    if (!recentOpen) return
    const closeOnOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !recentAreaRef.current?.contains(event.target)
      ) {
        setRecentOpen(false)
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRecentOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutside)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [recentOpen])

  useEffect(() => {
    if (!lyricContextMenu) return
    const closeOnOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !lyricContextMenuRef.current?.contains(event.target)
      ) {
        setLyricContextMenu(null)
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLyricContextMenu(null)
    }
    document.addEventListener('pointerdown', closeOnOutside)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [lyricContextMenu])

  useEffect(() => {
    const bridge = window.shadowtickDesktop
    if (bridge?.onFlushRequest) return bridge.onFlushRequest(async () => {
      try { await saves.flush(); return true }
      catch { setProblem('保存失败，请重试或另存工程'); return false }
    })
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!saves.dirty) return
      void saves.flush().catch(() => setProblem('最近记录保存失败'))
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [saves])

  useEffect(() => {
    if (!mediaBlob && !lines.length && !pasteText.trim() && lastScheduledProject.current !== recentSessionIdRef.current) return
    lastScheduledProject.current = recentSessionIdRef.current
    saves.schedule({
      id: recentSessionIdRef.current, updatedAt: Date.now(), outputBaseName, pasteText, lines,
      timedIds: [...timedIds], selectedId: firstSelectedId, currentTimeMs: playbackPositionRef.current,
      durationMs, playbackRate, mediaName, mediaKind, mediaBlob, mediaPath, waveform, spectrum,
      waveformMode, globalOffsetMs, snapMs, snapEnabled, precisionMode, wordZoom,
    })
  }, [
    saves,
    isPlaying,
    durationMs,
    firstSelectedId,
    globalOffsetMs,
    lines,
    mediaBlob,
    mediaKind,
    mediaName,
    mediaPath,
    outputBaseName,
    pasteText,
    playbackRate,
    refreshRecentSessions,
    snapEnabled,
    snapMs,
    spectrum,
    timedIds,
    waveform,
    waveformMode,
    precisionMode,
    wordZoom,
  ])

  useEffect(() => {
    const targetId = playbackLineId
    if (!targetId || (currentStep !== 2 && currentStep !== 3 && currentStep !== 4)) return
    const container =
      currentStep === 2
        ? timingLyricsRef.current
        : currentStep === 3
          ? precisionLyricsRef.current
          : exportLyricsRef.current
    const row =
      currentStep === 2
        ? timingRowRefs.current.get(targetId)
          : container?.querySelector<HTMLElement>(`[data-line-id="${CSS.escape(targetId)}"]`)
    if (!container || !row) return
    const frame = window.requestAnimationFrame(() => {
      const containerRect = container.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      const centeredTop =
        container.scrollTop +
        rowRect.top +
        rowRect.height / 2 -
        (containerRect.top + containerRect.height / 2)
      const maximumTop = Math.max(0, container.scrollHeight - container.clientHeight)
      container.scrollTo({
        top: clamp(centeredTop, 0, maximumTop),
        behavior: 'instant',
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [currentStep, playbackLineId])

  useEffect(() => {
    if (currentStep !== 3 || precisionMode !== 'line' || !isPlaying) return
    const currentRatio = currentTimeMs / Math.max(1, timelineDurationMs)
    const width = viewEndRatio - viewStartRatio
    const leadingBoundary = viewStartRatio + width * 0.12
    const trailingBoundary = viewEndRatio - width * 0.12
    if (currentRatio >= leadingBoundary && currentRatio <= trailingBoundary) return
    const nextStart = currentRatio - width * 0.18
    setVisibleRange(nextStart, nextStart + width)
  }, [
    currentStep,
    precisionMode,
    currentTimeMs,
    isPlaying,
    setVisibleRange,
    timelineDurationMs,
    viewEndRatio,
    viewStartRatio,
  ])

  useEffect(() => {
    if (!isPlaying || mediaUrl) return
    const timer = window.setInterval(() => {
      setCurrentTimeMs((previous) => {
        const line = currentStep === 3 && precisionMode === 'word' ? lines.find(item => item.id === firstSelectedId) ?? lines[0] : undefined
        const advanced = previous + 100 * playbackRate
        const next = line && (advanced < line.startMs || advanced >= line.endMs) ? line.startMs : advanced
        playbackPositionRef.current = next
        if (next >= timelineDurationMs) {
          setIsPlaying(false)
          return timelineDurationMs
        }
        return next
      })
    }, 100)
    return () => window.clearInterval(timer)
  }, [mediaUrl, isPlaying, playbackRate, timelineDurationMs, currentStep, precisionMode, lines, firstSelectedId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (settingsOpen || isTextEditingTarget(event.target)) return
      const command = (event.ctrlKey || event.metaKey) && ['s', 'z', 'y'].includes(event.key.toLowerCase())
      if (!command && !isWorkspaceKeyTarget(event.target)) return
      if (event.code === 'Space') {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) togglePlayback()
        return
      }
      if (currentStep === 3 && precisionMode === 'word') {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!wordBusy) saveTemporaryState() }
        return
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'z'
      ) {
        event.preventDefault()
        if (event.shiftKey) redoEdit()
        else undoEdit()
        return
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'y'
      ) {
        event.preventDefault()
        redoEdit()
        return
      }
      if (event.repeat && (event.code === 'Space' || event.key === 'Enter')) {
        event.preventDefault()
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        if (currentStep === 2) stampAndAdvance()
        if (currentStep === 3) setTimeFromPlayhead('start')
        return
      }
      if (
        currentStep === 3 &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'a'
      ) {
        event.preventDefault()
        setTimelineSelectedIds(new Set(timedLines.map(({ line }) => line.id)))
        setNotice(`已选择 ${timedLines.length} 个剪辑块`)
        return
      }
      if (
        currentStep === 3 &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'c'
      ) {
        event.preventDefault()
        copyTimelineSelection()
        return
      }
      if (
        currentStep === 3 &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'x'
      ) {
        event.preventDefault()
        cutTimelineSelection()
        return
      }
      if (
        currentStep === 3 &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'v'
      ) {
        event.preventDefault()
        pasteTimelineSelection()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        saveTemporaryState()
        return
      }
      if (currentStep === 3 && event.key.toLowerCase() === 's') {
        event.preventDefault()
        toggleSnap()
        return
      }
      if (currentStep === 3 && (event.key === '+' || event.key === '=')) {
        event.preventDefault()
        zoomTimelineAt(0.72)
        return
      }
      if (currentStep === 3 && event.key === '-') {
        event.preventDefault()
        zoomTimelineAt(1.38)
        return
      }
      if (currentStep === 3 && event.key === '\\') {
        event.preventDefault()
        setVisibleRange(0, 1)
        return
      }
      if (event.key === '[') {
        event.preventDefault()
        setTimeFromPlayhead('start')
        return
      }
      if (event.key === ']') {
        event.preventDefault()
        setTimeFromPlayhead('end')
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        if (currentStep === 3) deleteTimelineSelection()
        else deleteSelected()
        return
      }
      if (
        currentStep === 3 &&
        event.key === 'ArrowLeft' &&
        timelineSelectedIds.size
      ) {
        event.preventDefault()
        nudgeLines(
          timelineSelectedIds,
          'both',
          event.shiftKey ? -snapMs * 10 : -snapMs,
        )
        return
      }
      if (
        currentStep === 3 &&
        event.key === 'ArrowRight' &&
        timelineSelectedIds.size
      ) {
        event.preventDefault()
        nudgeLines(
          timelineSelectedIds,
          'both',
          event.shiftKey ? snapMs * 10 : snapMs,
        )
        return
      }
      if (event.key === 'ArrowLeft' && selectedIds.size) {
        event.preventDefault()
        nudgeLines(selectedIds, event.shiftKey ? 'both' : 'start', -snapMs)
        return
      }
      if (event.key === 'ArrowRight' && selectedIds.size) {
        event.preventDefault()
        nudgeLines(selectedIds, event.shiftKey ? 'both' : 'start', snapMs)
        return
      }
      if (
        currentStep !== 3 &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      ) {
        event.preventDefault()
        const currentIndex = firstSelectedId
          ? lines.findIndex((line) => line.id === firstSelectedId)
          : -1
        const delta = event.key === 'ArrowUp' ? -1 : 1
        const nextIndex = clamp(currentIndex + delta, 0, Math.max(0, lines.length - 1))
        const next = lines[nextIndex]
        if (next) setSelected(next.id)
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (settingsOpen || isTextEditingTarget(event.target) || !isWorkspaceKeyTarget(event.target)) return
      if (event.code === 'Space' || event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
    }
  }, [
    settingsOpen,
    copyTimelineSelection,
    cutTimelineSelection,
    deleteSelected,
    deleteTimelineSelection,
    currentStep,
    firstSelectedId,
    lines,
    nudgeLines,
    pasteTimelineSelection,
    precisionMode,
    wordBusy,
    redoEdit,
    selectedIds,
    saveTemporaryState,
    setSelected,
    setTimeFromPlayhead,
    snapMs,
    stampAndAdvance,
    timedLines,
    timelineSelectedIds,
    setVisibleRange,
    toggleSnap,
    togglePlayback,
    undoEdit,
    zoomTimelineAt,
  ])

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
      if (historyTimerRef.current !== null) {
        window.clearTimeout(historyTimerRef.current)
      }
      setGlobalDragCursor(null)
    }
  }, [])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      wizardMainRef.current?.scrollTo({ top: 0 })
      window.scrollTo({ top: 0 })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [currentStep])

  const stepMeta: Array<{ id: WorkStep; title: string }> = [
    { id: 1, title: '导入素材' },
    { id: 2, title: '快速打轴' },
    { id: 3, title: '精确编辑' },
    { id: 4, title: '检查导出' },
  ]
  const renderTransport = (showScrub: boolean, word = false) => (
    <section className="transport-deck">
      <div className="transport-controls">
        <IconButton label="后退 5 秒" onClick={() => seekBy(-5000)}>
          <SkipBack size={18} />
        </IconButton>
        <button className="play-button icon-btn" onClick={togglePlayback} aria-label={isPlaying ? '暂停播放' : '开始播放'}>
          {isPlaying ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <IconButton label="前进 5 秒" onClick={() => seekBy(5000)}>
          <SkipForward size={18} />
        </IconButton>
        {currentStep === 2 ? (
          <>
            <AiActionButton
            running={recognition.status === 'running'}
            aria-busy={recognition.status === 'running'}
            aria-label={
              stoppingRecognition ? '正在停止 AI 对齐' : recognition.status === 'running'
                ? `取消 AI 对齐：${getAiProgressLabel(recognition.message, recognition.progress)} ${recognition.progress}%`
                : recognition.status === 'success' && recognition.draft.length
                  ? '重新生成 AI 对齐'
                  : recognition.status === 'error'
                    ? '重试 AI 对齐'
                    : 'AI 对齐'
            }
            disabled={
              stoppingRecognition || !mediaUrl ||
              !lines.length ||
              !hasDesktopAi()
            }
            title={
              !hasDesktopAi()
                ? 'AI 对齐需要 ShadowTick 桌面端'
                : recognition.status === 'running'
                  ? `点击取消 · ${getAiProgressLabel(recognition.message, recognition.progress)} ${recognition.progress}%`
                : recognition.status === 'error'
                  ? recognition.message
                : !mediaPath
                  ? '点击后重新关联媒体文件'
                  : undefined
            }
            onClick={() => recognition.status === 'running' ? cancelRecognition() : void runRecognition()}
          >
            {recognition.status === 'running' ? <Activity size={16} /> : <Sparkles size={16} />}
            <span className="transport-ai-copy">
              {stoppingRecognition ? '正在停止' : recognition.status === 'running' ? (
                <>
                  <span className="transport-ai-status">
                    <span className="transport-ai-message">
                      {getAiProgressLabel(recognition.message, recognition.progress)}
                    </span>
                    <small>{recognition.progress}%</small>
                  </span>
                  <span
                    className="transport-ai-progress"
                    role="progressbar"
                    aria-label="AI 对齐进度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={recognition.progress}
                  >
                    <span
                      style={{ width: `${clamp(recognition.progress, 0, 100)}%` }}
                    />
                  </span>
                </>
              ) : (
                recognition.status === 'success' && recognition.draft.length
                  ? '重新生成'
                  : recognition.status === 'error'
                    ? '重试'
                    : 'AI 对齐'
              )}
            </span>
            </AiActionButton>
            {recognition.status === 'success' && recognition.draft.length ? (
              <Button variant="ai" icon={<Check size={15} />} onClick={applyRecognitionDraft}>
                应用草稿
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
      <div className="transport-clock">
        <strong ref={node => { if (currentStep !== 3 || precisionMode === (word ? 'word' : 'line')) transportClockRef.current = node }}>{formatClock(currentTimeMs)}</strong>
        <span>/ {formatClock(playbackDurationMs)}</span>
      </div>
      <div className="speed-tabs" role="tablist" aria-label="播放速度">
        {PLAYBACK_RATES.map((rate) => (
          <button
            key={rate}
            className={playbackRate === rate ? 'is-active' : ''}
            onClick={() => setPlaybackRate(rate)}
            role="tab"
            aria-selected={playbackRate === rate}
          >
            {rate}×
          </button>
        ))}
      </div>
      {showScrub ? (
        <div
          className={`scrub-track ${isScrubbing ? 'is-scrubbing' : ''}`}
          onPointerDown={beginScrub}
          onPointerMove={moveScrub}
          onPointerUp={endScrub}
          onPointerCancel={endScrub}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') seekBy(-snapMs)
            if (event.key === 'ArrowRight') seekBy(snapMs)
          }}
          role="slider"
          tabIndex={0}
          aria-label="播放进度"
          aria-valuemin={0}
          aria-valuemax={playbackDurationMs}
          aria-valuenow={Math.round(currentTimeMs)}
        >
          <span
            ref={transportProgressRef}
            style={{
              width: `${clamp(currentTimeMs / playbackDurationMs, 0, 1) * 100}%`,
            }}
          />
          <span
            ref={transportHeadRef}
            className="scrub-head"
            style={{
              left: `${clamp(currentTimeMs / playbackDurationMs, 0, 1) * 100}%`,
            }}
            aria-hidden="true"
          />
        </div>
      ) : null}
    </section>
  )

  const visibleLyricContextMenu =
    lyricContextMenu ?? lastLyricContextMenuRef.current
  const lyricContextMenuPortal = visibleLyricContextMenu
    ? createPortal(
        <div
          ref={lyricContextMenuRef}
          className={`lyric-context-menu ${lyricContextMenu ? 'is-open' : ''}`}
          style={{
            left: visibleLyricContextMenu.x,
            top: visibleLyricContextMenu.y,
          }}
          role="menu"
          aria-hidden={!lyricContextMenu}
        >
          <button
            role="menuitem"
            tabIndex={lyricContextMenu ? 0 : -1}
            onClick={() => duplicateLine(visibleLyricContextMenu.lineId)}
          >
            复制
          </button>
          <button
            role="menuitem"
            tabIndex={lyricContextMenu ? 0 : -1}
            disabled={
              !timedIds.has(visibleLyricContextMenu.lineId) &&
              !rejectedOverlapIds.has(visibleLyricContextMenu.lineId)
            }
            onClick={() => clearLineTiming(visibleLyricContextMenu.lineId)}
          >
            清除当前行时间
          </button>
          <button
            role="menuitem"
            tabIndex={lyricContextMenu ? 0 : -1}
            onClick={() => deleteLine(visibleLyricContextMenu.lineId)}
          >
            删除该行
          </button>
          <button
            role="menuitem"
            tabIndex={lyricContextMenu ? 0 : -1}
            onClick={() => {
              const index = lines.findIndex(
                (line) => line.id === visibleLyricContextMenu.lineId,
              )
              if (index >= 0) insertLineAt(index)
            }}
          >
            在上方插入一行
          </button>
          <button
            role="menuitem"
            tabIndex={lyricContextMenu ? 0 : -1}
            onClick={() => {
              const index = lines.findIndex(
                (line) => line.id === visibleLyricContextMenu.lineId,
              )
              if (index >= 0) insertLineAt(index + 1)
            }}
          >
            在下方插入一行
          </button>
        </div>,
        document.body,
      )
    : null
  return (
    <div className={`app-shell wizard-shell step-${currentStep}`}>
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark">
            <img src="./favicon.svg" alt="" aria-hidden="true" />
          </div>
          <div>
            <div className="brand-name">ShadowTick</div>
          </div>
        </div>
        <div ref={recentAreaRef} className="topbar-actions">
          <IconButton
            label="撤销"
            disabled={!historyAvailability.undo || wordBusy}
            onClick={undoEdit}
          >
            <Undo2 size={17} />
          </IconButton>
          <IconButton
            label="重做"
            disabled={!historyAvailability.redo || wordBusy}
            onClick={redoEdit}
          >
            <Redo2 size={17} />
          </IconButton>
          <IconButton
            label="最近编辑"
            active={recentOpen}
            aria-expanded={recentOpen}
            aria-controls="recent-edit-menu"
            onClick={() => {
              setRecentOpen((open) => !open)
              void refreshRecentSessions()
            }}
          >
            <History size={17} />
          </IconButton>
          <IconButton label="保存临时状态" disabled={wordBusy} onClick={saveTemporaryState}>
            <Save size={17} />
          </IconButton>
          <IconButton
            label="设置"
            active={settingsOpen}
            aria-expanded={settingsOpen}
            aria-controls="app-settings-dialog"
            onClick={() => {
              setRecentOpen(false)
              setSettingsOpen(true)
            }}
          >
            <SettingsIcon size={17} />
          </IconButton>
          <div
            id="recent-edit-menu"
            className={`recent-menu ${recentOpen ? 'is-open' : ''}`}
            aria-label="最近编辑列表"
            aria-hidden={!recentOpen}
          >
            {recentSessions.map((session) => (
              <button
                key={session.id}
                tabIndex={recentOpen ? 0 : -1}
                onClick={() => void restoreRecentSession(session.id)}
              >
                {session.mediaKind === 'video' ? <Video size={15} /> : <FileAudio size={15} />}
                <span>
                  <strong>{session.outputBaseName}</strong>
                  <small>
                    {session.mediaName} · {new Intl.DateTimeFormat('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    }).format(session.updatedAt)}
                  </small>
                </span>
              </button>
            ))}
            {!recentSessions.length ? <div className="recent-empty">暂无最近组合</div> : null}
            <button
              className="recent-file-action"
              tabIndex={recentOpen ? 0 : -1}
              onClick={() => workStateInputRef.current?.click()}
            >
              <FolderOpen size={15} />
              <span>打开临时状态文件</span>
            </button>
          </div>
        </div>
      </header>

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />

      <nav className="step-rail" aria-label="制作步骤">
        {stepMeta.map((step) => {
          const complete =
            step.id === 1 ? Boolean(lines.length && mediaUrl) :
            step.id === 2 ? timedLineCount === lines.length && Boolean(lines.length) :
            step.id === 3 ? timedLineCount === lines.length && !validation.errors.length && Boolean(lines.length) :
            false
          return (
            <button
              key={step.id}
              className={`${currentStep === step.id ? 'is-active' : ''} ${complete ? 'is-complete' : ''}`}
              onClick={() => changeStep(step.id)}
              aria-label={step.title}
              aria-current={currentStep === step.id ? 'step' : undefined}
            >
              <span className="step-index">{complete ? <Check size={16} /> : `0${step.id}`}</span>
              <span>
                <strong>{step.title}</strong>
              </span>
            </button>
          )
        })}
      </nav>

      <main ref={wizardMainRef} className="wizard-main">
        <input
          ref={mediaInputRef}
          className="visually-hidden"
          type="file"
          accept="audio/*,video/*"
          onChange={(event) => void handleMedia(event)}
        />
        <input
          ref={lyricInputRef}
          className="visually-hidden"
          type="file"
          accept=".txt,.lrc,.srt,.ass,.ssa"
          onChange={(event) => void handleLyricsFile(event)}
        />
        <input
          ref={workStateInputRef}
          className="visually-hidden"
          type="file"
          accept=".shadowlrc,application/json"
          onChange={(event) => void handleWorkStateFile(event)}
        />
        {mediaKind === 'audio' ? (
          <audio
            ref={(node) => { mediaRef.current = node }}
            className="media-hidden"
            src={mediaUrl || undefined}
            preload="metadata"
          />
        ) : null}

        {currentStep === 1 ? (
          <section className="step-page import-step">
            <div className="import-grid">
              <section className="source-panel">
                <div className="source-panel-title">
                  <FileText size={20} />
                  <div><span>歌词文本</span></div>
                </div>
                <div className="lyrics-text-editor">
                  <div
                    ref={lyricLineNumbersRef}
                    className="lyrics-line-number-gutter"
                    aria-hidden="true"
                  >
                    {pasteLineNumbers.map((lineNumber) => (
                      <span key={lineNumber}>{String(lineNumber).padStart(2, '0')}</span>
                    ))}
                  </div>
                  <textarea
                    value={pasteText}
                    onChange={(event) => setPasteText(event.target.value)}
                    onScroll={(event) => {
                      if (lyricLineNumbersRef.current) {
                        lyricLineNumbersRef.current.scrollTop = event.currentTarget.scrollTop
                      }
                    }}
                    placeholder={'粘贴歌词或字幕内容（支持 TXT / LRC / SRT / ASS）'}
                    rows={12}
                    wrap="off"
                  />
                </div>
                <div className="source-actions">
                  <Button variant="outline" icon={<ClipboardPaste size={16} />} onClick={importPastedLyrics}>载入粘贴文本</Button>
                  <Button variant="outline" icon={<FolderOpen size={16} />} onClick={() => lyricInputRef.current?.click()}>导入歌词文件</Button>
                </div>
              </section>
              <section className="source-panel media-source-panel">
                <div className="source-panel-title">
                  {mediaKind === 'video' ? <Video size={20} /> : <FileAudio size={20} />}
                  <div><span>音频或视频</span></div>
                </div>
                <button className="media-dropzone" onClick={() => mediaInputRef.current?.click()}>
                  <span className="dropzone-icon">{mediaUrl ? <Check size={28} /> : <AudioLines size={28} />}</span>
                  <strong>{mediaName || '选择本地媒体文件'}</strong>
                  <small>{mediaUrl ? `${mediaKind === 'video' ? '视频' : '音频'}已连接` : '支持浏览器可播放的 audio / video 格式'}</small>
                </button>
                <div
                  className={`analysis-status ${
                    waveformStatus === 'running' || waveformStatus === 'error'
                      ? 'is-visible'
                      : ''
                  }`}
                  aria-hidden={
                    waveformStatus !== 'running' && waveformStatus !== 'error'
                  }
                >
                  {waveformStatus === 'running' || waveformStatus === 'error' ? (
                    <>
                    <Activity size={16} />
                    <span>{waveformStatus === 'running' ? '正在生成波形…' : '当前编码无法解析波形'}</span>
                    </>
                  ) : null}
                </div>
              </section>
            </div>
          </section>
        ) : null}

        {currentStep === 2 ? (
          <section className="step-page timing-step">
            <div className={`timing-layout ${mediaKind === 'video' ? 'has-video' : ''}`}>
              <div className="timing-stage">
                {mediaKind === 'video' && mediaUrl ? (
                  <video
                    ref={(node) => { mediaRef.current = node }}
                    className="video-preview"
                    src={mediaUrl}
                    preload="metadata"
                  />
                ) : null}
                {renderTransport(true)}
                <div ref={timingLyricsRef} className="timing-lyrics-list">
                  {lines.map((line, index) => (
                    <div
                      key={line.id}
                      data-line-id={line.id}
                      ref={(node) => {
                        if (node) timingRowRefs.current.set(line.id, node)
                        else timingRowRefs.current.delete(line.id)
                      }}
                      {...rowDragProps(line, index)}
                      className={`timing-line ${selectedIds.has(line.id) ? 'is-selected' : ''} ${isPlaying && playbackLineId === line.id ? 'is-playback-active' : ''} ${timedIds.has(line.id) && currentTimeMs >= line.startMs ? 'is-passed' : ''} ${conflictIds.has(line.id) ? 'has-conflict' : ''} ${editingLineId === line.id ? 'is-editing' : ''}`}
                      onClick={() => setSelected(line.id)}
                      onDoubleClick={(event) => {
                        event.preventDefault()
                        setSelected(line.id)
                        setEditingLineId(line.id)
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        setSelected(line.id)
                        setLyricContextMenu({
                          lineId: line.id,
                          x: event.clientX,
                          y: event.clientY,
                        })
                      }}
                      role="button"
                      tabIndex={0}
                    >
                      <span className="timing-line-index">{String(index + 1).padStart(2, '0')}</span>
                      {editingLineId === line.id ? (
                        <input
                          className="timing-line-editor"
                          value={line.text}
                          autoFocus
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) =>
                            updateLine(line.id, {
                              text: event.target.value,
                              source: 'manual',
                            })
                          }
                          onClick={(event) => event.stopPropagation()}
                          onBlur={() => setEditingLineId(null)}
                          onKeyDown={(event) => {
                            event.stopPropagation()
                            if (event.key === 'Enter' || event.key === 'Escape') {
                              event.preventDefault()
                              setEditingLineId(null)
                            }
                          }}
                          aria-label={`第 ${index + 1} 行歌词`}
                        />
                      ) : (
                        <strong>{line.text || '空行'}</strong>
                      )}
                      <time
                        className={timedIds.has(line.id) ? 'has-time' : ''}
                        role={timedIds.has(line.id) ? 'button' : undefined}
                        tabIndex={timedIds.has(line.id) ? 0 : undefined}
                        aria-label={timedIds.has(line.id) ? `跳转到 ${formatShortTime(line.startMs)}` : undefined}
                        onClick={(event) => {
                          if (!timedIds.has(line.id)) return
                          event.stopPropagation()
                          seekTo(line.startMs)
                        }}
                        onKeyDown={(event) => {
                          if (!timedIds.has(line.id)) return
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            event.stopPropagation()
                            seekTo(line.startMs)
                          }
                        }}
                      >
                        {timedIds.has(line.id) ? formatShortTime(line.startMs) : '--:--.--'}
                      </time>
                    </div>
                  ))}
                  {!lines.length ? <div className="timing-empty">尚未载入歌词</div> : null}
                </div>
              </div>
            </div>
          </section>
        ) : null}

          <section className="step-page precision-step" hidden={currentStep !== 3}>
            {currentStep === 3 && mediaKind === 'video' ? (
              <video
                ref={(node) => { mediaRef.current = node }}
                className="media-hidden"
                src={mediaUrl || undefined}
                preload="metadata"
              />
            ) : null}
            <div className="precision-mode-toolbar">
              <SegmentedControl label="剪辑模式" value={precisionMode}
                options={[{ value: 'line', label: '整行' }, { value: 'word', label: '逐字' }]}
                onChange={(mode) => { mediaRef.current?.pause(); setIsPlaying(false); cancelTimelineDragRef.current?.(); setPrecisionMode(mode); if (mode === 'word' && wordLine) seekTo(wordLine.startMs) }} />
            </div>
            <div className="precision-mode-stack">
            <ModePanel className="precision-mode-panel" active={precisionMode === 'word'}><PlaybackWordEditor key={recentSessionIdRef.current}
              active={currentStep === 3 && precisionMode === 'word' && !settingsOpen && !recentOpen}
              mediaPath={mediaPath} mediaKey={mediaUrl} onMediaPath={setMediaPath} onRequireModels={() => setSettingsOpen(true)}
              lines={lines} selectedId={firstSelectedId} timedIds={timedIds} mediaRef={mediaRef} durationMs={playbackDurationMs}
              mediaReady={!!mediaUrl} currentTimeMs={currentTimeMs} playing={isPlaying} playbackRate={playbackRate}
              transport={renderTransport(false, true)} waveform={wordWaveform} analysisMode={waveformMode} onAnalysisMode={activateAnalysisMode} onSeek={seekTo} onPlaying={setIsPlaying} onRate={setPlaybackRate}
              onSelect={(id) => { mediaRef.current?.pause(); setIsPlaying(false); setSelectedIds(new Set([id])); setFocusedLineId(id); const line = lines.find(item => item.id === id); if (line) seekTo(line.startMs) }}
              onChange={saveWordTiming} onChangeBatch={saveWordTimings} onLineTime={(id, edge, value) => { if (Number.isFinite(value) && value >= 0) updateLine(id, edge === 'start' ? { startMs: value } : { endMs: value }) }}
              split={precisionSplit} onSplit={setPrecisionSplit}
              zoom={wordZoom} onZoom={setWordZoom} onBusy={setWordBusy}
              snap={snapEnabled} snapMs={snapMs} onToggleSnap={toggleSnap} onNotice={setNotice}
              onUndo={undoEdit} onRedo={redoEdit} canUndo={!!historyAvailability.undo} canRedo={!!historyAvailability.redo}
            /></ModePanel>
            <ModePanel className="precision-mode-panel" active={precisionMode === 'line'}><PrecisionWorkspace split={precisionSplit} onSplit={setPrecisionSplit}>
              <div className="precision-main">
                {renderTransport(false)}
                <section className="waveform-panel">
                  <div className="waveform-toolbar">
                    <div><Waves size={17} /><span>媒体波形</span></div>
                    <div className="waveform-toolbar-actions">
                      <TimelineSnapToggle checked={snapEnabled} onToggle={toggleSnap} interval={snapMs} />
                      <SegmentedControl label="媒体显示" value={waveformMode} options={[{ value: 'mix', label: '原始波形' }, { value: 'voice', label: '人声频谱图' }]} onChange={activateAnalysisMode} />
                    </div>
                  </div>
                  <div
                    ref={analysisSurfaceRef}
                    className="analysis-sync-surface"
                  >
                    <div className="analysis-zoom-content">
                      <div className="waveform-view" onPointerDown={beginPrecisionScrub}>
                      {waveformMode === 'mix' && visibleWaveform.length ? (
                        <WaveformCanvas
                          channels={visibleWaveform}
                          visibleStartMs={visibleStartMs}
                          visibleDurationMs={visibleDurationMs}
                        />
                      ) : waveformMode === 'voice' && vocalSpectrum.length ? (
                        <SpectrumCanvas
                          columns={vocalSpectrum}
                          viewStartRatio={viewStartRatio}
                          viewEndRatio={viewEndRatio}
                          visibleStartMs={visibleStartMs}
                          visibleDurationMs={visibleDurationMs}
                        />
                      ) : null}
                      </div>
                      <section className="timeline-panel precision-timeline">
                      <TimelineRangeNavigator startLabel={formatShortTime(visibleStartMs)} endLabel={formatShortTime(visibleEndMs)} start={viewStartRatio} span={visibleRangeRatio} onDrag={beginRangeDrag} />
                      <div
                        ref={timelineRef}
                        className="timeline-track"
                        onPointerDown={beginTimelineMarquee}
                        onDragOver={(event) => {
                          event.preventDefault()
                          event.dataTransfer.dropEffect = 'copy'
                        }}
                        onDrop={handleTimelineDrop}
                      >
                        <div className="timeline-grid-lines" aria-hidden="true">
                          {Array.from({ length: 9 }).map((_, index) => <span key={index} style={{ left: `${(index / 8) * 100}%` }} />)}
                        </div>
                        <div className="timeline-lane">
                          {timedLines.map(({ line, index }) => {
                            const effectiveEnd = Math.max(
                              line.endMs,
                              line.startMs + MIN_LINE_DURATION_MS,
                            )
                            if (effectiveEnd <= visibleStartMs || line.startMs >= visibleEndMs) return null
                            const start = clamp(timeToViewPercent(line.startMs), 0, 100)
                            const end = clamp(timeToViewPercent(effectiveEnd), 0, 100)
                            return (
                              <div
                                key={line.id}
                                data-line-id={line.id}
                                className={`timeline-segment ${timelineSelectedIds.has(line.id) ? 'is-selected' : ''}`}
                                style={{ left: `${start}%`, width: `${Math.max(0, end - start)}%` }}
                                onPointerDown={(event) => beginSegmentMove(event, line.id)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault()
                                    selectTimelineLines(new Set([line.id]), line.id)
                                    timelineSelectionAnchorRef.current = line.id
                                    seekTo(line.startMs)
                                  }
                                }}
                                role="button"
                                aria-pressed={timelineSelectedIds.has(line.id)}
                                tabIndex={0}
                                title={line.text || '空行'}
                              >
                                <div className="timeline-segment-copy">
                                  <span>{String(index + 1).padStart(2, '0')}</span>
                                  <strong>{line.text || '空行'}</strong>
                                </div>
                                <button
                                  className="segment-edge is-start"
                                  onPointerDown={(event) => beginDrag(event, line.id, 'start')}
                                  aria-label={`调整第 ${index + 1} 行入点`}
                                />
                                <button
                                  className="segment-edge is-end"
                                  onPointerDown={(event) => beginDrag(event, line.id, 'end')}
                                  aria-label={`调整第 ${index + 1} 行出点`}
                                />
                              </div>
                            )
                          })}
                          {!timedLines.length ? <div className="timeline-empty">尚无时间码</div> : null}
                          {timelineMarquee ? (
                            <div
                              className="timeline-marquee"
                              style={{
                                left: timelineMarquee.left,
                                top: timelineMarquee.top,
                                width: timelineMarquee.width,
                                height: timelineMarquee.height,
                              }}
                              aria-hidden="true"
                            />
                          ) : null}
                        </div>
                      </div>
                      </section>
                      <div
                        ref={analysisPlayheadRef}
                        className="analysis-playhead"
                        style={{
                          left: `${timeToViewPercent(currentTimeMs)}%`,
                          display:
                            currentTimeMs >= visibleStartMs && currentTimeMs <= visibleEndMs
                              ? 'block'
                              : 'none',
                        }}
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                </section>
              </div>
              <section className="lyrics-panel precision-lyrics">
                <LyricProgressHeading total={lines.length} completed={timedLineCount} />
                <div ref={precisionLyricsRef} className="lyric-list">
                  {lines.map((line, index) => (
                    <MemoLyricRow
                      key={line.id}
                      line={line}
                      index={index}
                      focused={focusedLineId === line.id}
                      active={isPlaying && playbackLineId === line.id}
                      timed={timedIds.has(line.id) && !conflictIds.has(line.id) && isValidTimingRange(line, confirmedDuration)}
                      conflict={conflictIds.has(line.id)}
                      editing={editingLineId === line.id}
                      onSelect={() => setFocusedLineId(line.id)}
                      onChange={(patch) => updateLine(line.id, patch)}
                      onBeginEdit={() => {
                        setFocusedLineId(line.id)
                        setEditingLineId(line.id)
                      }}
                      onFinishEdit={() => setEditingLineId(null)}
                      dragProps={rowDragProps(line, index)}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        setFocusedLineId(line.id)
                        setLyricContextMenu({
                          lineId: line.id,
                          x: event.clientX,
                          y: event.clientY,
                        })
                      }}
                    />
                  ))}
                </div>
              </section>
            </PrecisionWorkspace></ModePanel>
            </div>
          </section>

        {currentStep === 4 ? (
          <section className="step-page export-step">
            {mediaKind === 'video' ? (
              <video
                ref={(node) => { mediaRef.current = node }}
                className="media-hidden"
                src={mediaUrl || undefined}
                preload="metadata"
              />
            ) : null}
            <div className="export-workspace">
              {renderTransport(true)}
              <SegmentedControl label="歌词预览模式" value={exportPreviewMode} options={[{ value: 'line', label: '整行' }, { value: 'word', label: '逐字' }]} onChange={setExportPreviewMode} />
              <div ref={exportLyricsRef} className="export-lyrics-preview" data-preview-mode={exportPreviewMode}>
                {lines.map((line) => {
                  const timed = timedIds.has(line.id) && !conflictIds.has(line.id) && isValidTimingRange(line, confirmedDuration)
                  const active = playbackLineId === line.id
                  return (
                    <button
                      key={line.id}
                      data-line-id={line.id}
                      className={`${active ? 'is-active' : ''} ${timed && currentTimeMs >= line.startMs ? 'is-passed' : ''}`}
                      disabled={!timed}
                      onClick={() => seekTo(line.startMs)}
                    >
                      {exportPreviewMode === 'word' && ['complete', 'review'].includes(wordTimingStatus(line)) ? <KaraokePreview line={line} timeMs={clamp(currentTimeMs, line.startMs, line.endMs)} playing={isPlaying && active} rate={playbackRate} mediaRef={mediaRef} /> : line.text || '空行'}
                    </button>
                  )
                })}
              </div>
              <section className="export-actions">
                <button onClick={() => exportFile('lrc')} disabled={Boolean(validation.errors.length)}>
                  <FileText size={18} />
                  <span>LRC</span>
                  <Download size={18} />
                </button>
                <button onClick={() => exportFile('srt')} disabled={Boolean(validation.errors.length)}>
                  <FileDown size={18} />
                  <span>SRT</span>
                  <Download size={18} />
                </button>
                <button onClick={() => exportFile('ass')} disabled={Boolean(validation.errors.length) || (!!incompleteWordLines.length)}>
                  <WandSparkles size={18} />
                  <span>ASS</span>
                  <Download size={18} />
                </button>
              </section>
            </div>
          </section>
        ) : null}
        {lyricContextMenuPortal}
        {(problem || (currentStep === 4 && (validation.errors[0] || incompleteWordLines.length > 0))) ? (
          <div className="project-notice" role="alert">
            <span>{problem || validation.errors[0] || '请先完成逐字时间，再导出 ASS'}</span>
            {problem && <IconButton label="关闭提示" onClick={() => setProblem('')}><X size={14} /></IconButton>}
          </div>
        ) : null}
        <span className="visually-hidden" aria-live="polite">{notice}</span>
        {currentStep < 4 ? (
          <div className="page-navigation">
            <Button
              variant="solid"
              icon={<ArrowRight size={16} />}
              disabled={currentStep === 1 && (!lines.length || !mediaUrl)}
              onClick={() => changeStep((currentStep + 1) as WorkStep)}
            >
              {currentStep === 1 ? '开始打轴' : currentStep === 2 ? '精确编辑' : '检查导出'}
            </Button>
          </div>
        ) : null}
      </main>
    </div>
  )
}

export default App
