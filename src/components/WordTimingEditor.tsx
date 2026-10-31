import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { AlertCircle, MousePointer2, CornerDownLeft, Link2, Repeat2, Scissors, Undo2, ListPlus } from 'lucide-react'
import { PrecisionWorkspace, Button, ContextMenu, IconButton, ModePanel, SegmentedControl, TimelineSnapToggle, TimelineRangeNavigator, LyricProgressHeading } from './Ui'
import { trackPointerDrag } from '../lib/pointerDrag'
import { formatShortTime, magneticSnap, timelineWheelDelta } from '../lib/time'
import { beginMediaScrub } from '../lib/mediaScrub'
import { hasWordTime, distributeWords, fillWordTimes, pasteWordRhythm, splitLyricWords, wordTimingStatus, resizeWord, shiftWords, placeWords, mergeWords, splitWordAt } from '../lib/wordTiming'
import type { LyricLine, LyricWord } from '../types'
import './word-timing.css'
import { useWordAiDraft } from './useWordAiDraft'

type Recording = { first: number; last: number; marks: number[]; base: LyricWord[] }
type WordMarquee = { left: number; top: number; width: number; height: number }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const glyphs = (text: string) => Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), part => part.segment)

interface Props {
  mediaPath: string
  mediaKey: string
  onMediaPath: (path: string) => void
  onRequireModels: () => void
  aiControls?: ReactNode
  onChangeBatch: (updates: Array<{ id: string; words: LyricWord[] }>) => void
  split: number
  onSplit: (value: number) => void
  active: boolean
  lines: LyricLine[]
  selectedId?: string
  timedIds: Set<string>
  mediaRef: RefObject<HTMLMediaElement | null>
  mediaReady: boolean
  durationMs: number
  currentTimeMs: number
  playing: boolean
  playbackRate: number
  transport: ReactNode
  waveform: ReactNode
  analysisMode: 'mix' | 'voice'
  onAnalysisMode: (mode: 'mix' | 'voice') => void
  onSelect: (id: string) => void
  onChange: (id: string, words: LyricWord[]) => void
  onLineTime: (id: string, edge: 'start' | 'end', value: number) => void
  onSeek: (ms: number, syncState?: boolean) => void
  onPlaying: (playing: boolean) => void
  onRate: (rate: number) => void
  onUndo: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
  onBusy: (busy: boolean) => void
  zoom: number
  onZoom: (zoom: number) => void
  snap: boolean
  snapMs: number
  onToggleSnap: () => void
  onNotice: (message: string) => void
}

export function WordTimingEditor(props: Props) {
  const { active, lines, selectedId, onSelect } = props
  const [rhythm, setRhythm] = useState<LyricLine | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const [message, setMessage] = useState('')
  useEffect(() => { if (!message) return; props.onNotice(message); const timer = window.setTimeout(() => setMessage(''), 5000); return () => window.clearTimeout(timer) }, [message, props.onNotice])
  const selected = lines.find(line => line.id === selectedId) ?? lines[0]
  const [editorBusy, setEditorBusy] = useState(false)
  const reportBusy = useCallback((busy: boolean) => { setEditorBusy(busy); props.onBusy(busy) }, [props.onBusy])
  const ai = useWordAiDraft({ ...props, selected, busy: editorBusy })
  const copyRhythm = (line: LyricLine) => {
    if (!['complete', 'review'].includes(wordTimingStatus(line))) { setMessage('请先完成本行所有字点，再复制节奏'); return }
    setRhythm(structuredClone(line)); setMessage(`已复制 ${line.words!.length} 个单元的节奏`)
  }
  const pasteRhythm = (line: LyricLine) => {
    if (!rhythm) { setMessage('请先复制一行逐字节奏'); return }
    if (!props.timedIds.has(line.id)) { setMessage('请先在整行模式确定目标行时间'); return }
    const count = (line.words ?? splitLyricWords(line.text)).length
    const next = pasteWordRhythm(rhythm, line)
    if (!next) { setMessage(count !== rhythm.words!.length ? `来源 ${rhythm.words!.length} 个单元，目标 ${count} 个；请先拆分或合并目标单元后再粘贴` : '目标行时间过短，无法容纳来源节奏'); return }
    props.onChange(line.id, next); setMessage('已按目标行时长粘贴节奏，文字保留；请试听确认')
  }
  if (!selected) return <div className="empty-state">请先载入歌词，再选择需要制作逐字的一行。</div>
  return <section className="word-preview" aria-label="逐字编辑">
    <PrecisionWorkspace split={props.split} onSplit={props.onSplit}>
      <WordLineEditor key={selected.id} {...props} aiControls={ai.controls} lineData={ai.line!} onChange={ai.onChange} onBusy={reportBusy} onUndo={ai.showing ? ai.undo : props.onUndo} onRedo={ai.showing ? ai.redo : props.onRedo} onCopyRhythm={() => copyRhythm(selected)} onPasteRhythm={() => pasteRhythm(selected)} />
      <WordLineList lines={lines} selectedId={selected.id} active={active} onSelect={onSelect} onContext={(event, id) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, id }) }} />
    </PrecisionWorkspace>
    <ContextMenu position={menu} label="歌词行节奏" onClose={() => setMenu(null)}>
      <button role="menuitem" onClick={() => { const line = lines.find(line => line.id === menu?.id); if (line) copyRhythm(line); setMenu(null) }}>复制逐字节奏</button>
      <button role="menuitem" disabled={!rhythm} onClick={() => { const line = lines.find(line => line.id === menu?.id); if (line) pasteRhythm(line); setMenu(null) }}>粘贴逐字节奏（适配行时长）</button>
    </ContextMenu>
  </section>
}

const WordLineList = memo(function WordLineList({ lines, selectedId, active, onSelect, onContext }: Pick<Props, 'lines' | 'selectedId' | 'active' | 'onSelect'> & { onContext: (event: ReactMouseEvent<HTMLElement>, id: string) => void }) {
  const states = useMemo(() => lines.map(wordTimingStatus), [lines])
  return       <aside className="word-sidebar" aria-label="歌词行">
        <LyricProgressHeading total={lines.length} completed={states.filter(state => state === 'complete' || state === 'review').length} />
        <div className="word-line-list">{lines.map((line, i) => {
          const state = states[i]
          const label = { none: '未打点', partial: '未完成', invalid: '字点越界或冲突', review: '草稿待确认', complete: '已完成' }[state]
          return <button key={line.id} className={`word-line-option ${state === 'complete' || state === 'review' ? 'is-timed' : ''} ${state === 'invalid' ? 'has-conflict' : ''} ${selectedId === line.id ? 'is-current' : ''}`} aria-pressed={selectedId === line.id} disabled={!active} onContextMenu={event => onContext(event, line.id)} onFocus={() => onSelect(line.id)} onClick={() => onSelect(line.id)} title={label} aria-label={`${line.text}，${label}`}>
            <span className="word-line-index">{String(i + 1).padStart(2, '0')}</span><span><strong>{line.text || '空行'}</strong></span>{state === 'invalid' ? <AlertCircle size={14} aria-label={label} /> : null}
          </button>
        })}</div>
      </aside>
})

function WordLineEditor({ aiControls, active, lineData, timedIds, mediaRef, mediaReady, currentTimeMs, playing, playbackRate, transport, waveform, analysisMode, onAnalysisMode, onChange, onLineTime, onSeek, onPlaying, onRate, onUndo, onRedo, onBusy, zoom, onZoom: setZoom, snap, snapMs, onToggleSnap, onCopyRhythm, onPasteRhythm }: Props & { lineData: LyricLine; onCopyRhythm: () => void; onPasteRhythm: () => void }) {
  const baseWords = useMemo(() => lineData.words ?? splitLyricWords(lineData.text), [lineData.words, lineData.text])
  const line = { ...lineData, durationMs: Math.max(1, lineData.endMs - lineData.startMs), words: baseWords }
  const [selection, setSelection] = useState<[number, number]>([0, 0])
  const [dragging, setDragging] = useState(false)
  const [marquee, setMarquee] = useState<WordMarquee | null>(null)
  const rate = String(playbackRate)
  const setRate = (value: string) => onRate(Number(value))
  const [loop, setLoop] = useState(true)
  const [loopScope, setLoopScope] = useState<'word' | 'selection' | 'line'>('line')
  const [tool, setTool] = useState<'select' | 'cut'>('select')
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const [more, setMore] = useState(false)
  const [recording, setRecording] = useState<Recording | null>(null)
  const [notice, setNotice] = useState('选中一个字，拖动精修；Shift 点击可连续多选。')
  const moreRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more) return
    const close = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('#word-more-options') && !moreRef.current?.contains(event.target)) setMore(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [more])
  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewStart, setViewStart] = useState(0)
  const viewSpan = 1 / zoom
  const boundedStart = clamp(viewStart, 0, 1 - viewSpan)
  const zoomAt = (factor: number, anchor = .5) => {
    const nextSpan = clamp(viewSpan * factor, 1 / 8, 1)
    setViewStart(clamp(boundedStart + (viewSpan - nextSpan) * anchor, 0, 1 - nextSpan))
    setZoom(1 / nextSpan)
  }
  useEffect(() => {
    const surface = scrollRef.current
    if (!active || !surface) return
    let frame = 0
    let pending: { factor?: number; anchor: number; delta: number } | null = null
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      if (dragging || recording) return
      const rect = surface.getBoundingClientRect()
      const delta = timelineWheelDelta(event, rect.width)
      if (!delta) return
      const anchor = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1)
      pending = event.altKey || event.ctrlKey || event.metaKey
        ? { factor: delta > 0 ? 1.18 : .84, anchor, delta: 0 }
        : { anchor, delta: (pending?.factor ? 0 : pending?.delta ?? 0) + delta }
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        if (pending?.factor) zoomAt(pending.factor, pending.anchor)
        else if (pending) surface.scrollLeft += pending.delta
        pending = null
      })
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => { surface.removeEventListener('wheel', wheel); cancelAnimationFrame(frame) }
  }, [active, dragging, recording, zoom, boundedStart])
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = boundedStart * scrollRef.current.scrollWidth
  }, [boundedStart, zoom])
  const trackRef = useRef<HTMLDivElement>(null)
  const clipsRef = useRef<HTMLDivElement>(null)
  const unitStripRef = useRef<HTMLDivElement>(null)
  const cancelDragRef = useRef<(() => void) | null>(null)
  const timeRef = useRef(currentTimeMs - line.startMs)
  const playheadRef = useRef<HTMLButtonElement>(null)
  const fillRefs = useRef<(HTMLSpanElement | null)[]>([])
  const ghostRef = useRef<HTMLDivElement>(null)
  const scrubRef = useRef<(() => void) | null>(null)
  const recordRef = useRef(recording)
  const ownedPlayback = useRef(active)
  const words = baseWords
  const first = Math.min(selection[0], Math.max(0, words.length - 1))
  const last = Math.min(selection[1], Math.max(0, words.length - 1))
  const word = words[first]
  const timed = timedIds.has(line.id)
  const locked = !!recording || !words.length
  const canPlay = timed && mediaReady && line.endMs > line.startMs
  const status = useMemo(() => wordTimingStatus(lineData), [lineData])
  const setPlaying = (value: boolean) => {
    const media = mediaRef.current
    if (!value) { media?.pause(); if (media) onSeek(media.currentTime * 1000); onPlaying(false); return }
    if (!canPlay || !media) return
    if ((!recordRef.current && media.currentTime * 1000 < line.startMs + rangeStart) || media.currentTime * 1000 >= line.startMs + rangeEnd) seek(rangeStart)
    void media.play().then(() => { if (ownedPlayback.current && !media.paused) onPlaying(true) }).catch(() => { onPlaying(false); setNotice('无法播放当前媒体，请重新关联后重试。') })
  }
  recordRef.current = recording

  const saveWords = (next: LyricWord[]) => {
    if (JSON.stringify(next) !== JSON.stringify(baseWords)) onChange(line.id, next)
  }
  const fillAll = () => {
    if (!timed || locked) return
    const next = fillWordTimes(words, line.durationMs)
    saveWords(next)
    setNotice(next === words ? '现有字点之间空间不足，请先调整边界' : '未放置文字已填入空隙，已有字点保留；请试听确认草稿')
  }
  const seek = (next: number, syncState = true) => { timeRef.current = clamp(next, -Math.min(600, line.startMs), line.durationMs); paintTime(timeRef.current); onSeek(line.startMs + timeRef.current, syncState) }
  const undo = (redo = false) => {
    if (recording || cancelDragRef.current) return
    if (redo) onRedo(); else onUndo()
    setSelection([0, 0])
  }
  const recordedWords = (take: Recording) => take.base.map((item, index) => {
    const offset = index - take.first
    return offset >= 0 && index <= take.last && offset < take.marks.length
      ? { ...item, startMs: take.marks[offset], endMs: take.marks[offset + 1] ?? null, review: false, source: 'manual' as const } : item
  })
  const stopRecording = (cancelled = false) => {
    recordRef.current = null
    if (recording && !cancelled && recording.marks.length) saveWords(recordedWords(recording))
    setRecording(null)
    setPlaying(false)
    setNotice(cancelled ? '已取消这次录制，原字点保持不变' : '录制已暂停保存；未完成字点仍可继续编辑')
  }
  const startRecording = (selectedOnly: boolean) => {
    if (!canPlay || !words.length) return
    setMore(false)
    const start = selectedOnly ? first : 0
    const end = selectedOnly ? last : words.length - 1
    const take = { first: start, last: end, marks: [], base: baseWords }
    recordRef.current = take
    setRecording(take)
    setSelection([start, start])
    seek((words[start].startMs ?? words[start - 1]?.endMs ?? 0) - 600)
    setPlaying(true)
    setNotice('听到字头按 Enter，最后再按一次记录尾音结束。')
  }
  const stamp = () => {
    if (!recording || !playing) return
    const point = Math.round((mediaRef.current?.currentTime ?? 0) * 1000 - line.startMs)
    const previous = recording.marks[recording.marks.length - 1] ?? (recording.base[recording.first - 1]?.endMs ?? 0) - 10
    const limit = recording.base[recording.last + 1]?.startMs ?? line.durationMs
    if (point < previous + 10 || point > limit) {
      setNotice('此处超出可录范围，请定位到选区内再继续。')
      return
    }
    const next = { ...recording, marks: [...recording.marks, point] }
    if (next.marks.length === next.last - next.first + 2) {
      saveWords(recordedWords(next))
      recordRef.current = null
      setRecording(null)
      setPlaying(false)
      setNotice('这段字点已记录，可试听后确认。')
    } else {
      setRecording(next)
      const nextIndex = Math.min(next.last, next.first + next.marks.length)
      setSelection([nextIndex, nextIndex])
    }
  }
  const auditionRange = () => {
    if (loopScope === 'line') return [0, line.durationMs]
    const endIndex = loopScope === 'word' ? first : last
    return [Math.max(0, (words[first]?.startMs ?? 0) - 400), Math.min(line.durationMs, (words[endIndex]?.endMs ?? line.durationMs) + 400)]
  }
  const [rangeStart, rangeEnd] = auditionRange()
  const displayed = useMemo(() => recording ? recordedWords(recording) : words, [recording, words])
  const paintTime = useCallback((next: number) => {
    timeRef.current = next
    if (playheadRef.current) {
      playheadRef.current.style.visibility = next >= 0 && next <= line.durationMs ? 'visible' : 'hidden'
      playheadRef.current.style.left = `${clamp(next / line.durationMs, 0, 1) * 100}%`
      playheadRef.current.setAttribute('aria-valuenow', String(Math.round(next)))
    }
    displayed.forEach((item, i) => {
      const progress = hasWordTime(item) ? clamp((next - item.startMs!) / (item.endMs! - item.startMs!), 0, 1) * 100 : 0
      if (fillRefs.current[i]) fillRefs.current[i]!.style.clipPath = `inset(0 ${100 - progress}% 0 0)`
    })
  }, [displayed, line.startMs, line.durationMs])
  useEffect(() => { paintTime(timeRef.current) }, [paintTime])
  useEffect(() => {
    if (!playing || !active) return
    let frame = 0
    const tick = () => {
      const media = mediaRef.current
      if (!media) return
      let next = media.currentTime * 1000 - line.startMs
      const end = recordRef.current ? line.durationMs : rangeEnd
      if (!scrubRef.current && next >= end) {
        if (loop && !recordRef.current) { next = rangeStart; onSeek(line.startMs + next, false) }
        else { next = end; media.pause(); onPlaying(false); onSeek(line.startMs + next) }
      }
      paintTime(next)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, active, loop, rangeStart, rangeEnd, line.durationMs, line.startMs, mediaRef, onSeek, onPlaying, paintTime])
  useEffect(() => {
    if (!playing) paintTime(clamp(currentTimeMs - line.startMs, -Math.min(600, line.startMs), line.durationMs))
  }, [currentTimeMs, playing, line.startMs, line.durationMs, paintTime])
  const scrub = (event: ReactPointerEvent<HTMLElement>) => {
    if (recording || event.button !== 0) return
    event.preventDefault(); event.stopPropagation()
    scrubRef.current?.()
    const rect = trackRef.current!.getBoundingClientRect()
    scrubRef.current = beginMediaScrub(event, {
      media: mediaRef.current, playing,
      position: x => line.startMs + clamp((x - rect.left) / rect.width, 0, 1) * line.durationMs,
      seek: (ms, syncState) => seek(ms - line.startMs, syncState), onPlaying,
      onFinish: () => { scrubRef.current = null },
    })
  }
  const finishRef = useRef(() => {})
  finishRef.current = () => {
    if (!ownedPlayback.current && !recordRef.current && !cancelDragRef.current && !scrubRef.current) return
    cancelDragRef.current?.()
    scrubRef.current?.()
    const take = recordRef.current
    if (take?.marks.length) onChange(line.id, recordedWords(take))
    recordRef.current = null
    setRecording(null)
    mediaRef.current?.pause()
    onPlaying(false)
    onBusy(false)
  }
  useEffect(() => {
    if (!active) finishRef.current()
    ownedPlayback.current = active
  }, [active])
  useEffect(() => {
    const blur = () => finishRef.current()
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('blur', blur); finishRef.current() }
  }, [])

  useEffect(() => { onBusy(!!recording || dragging) }, [recording, dragging, onBusy])

  const selectWord = (index: number, extend = false) => {
    if (recording) return
    setSelection(extend ? [Math.min(first, index), Math.max(first, index)] : [index, index])
  }
  const previewWords = (next: LyricWord[]) => {
    trackRef.current?.querySelectorAll<HTMLElement>('[data-word-index]').forEach(node => {
      const item = next[Number(node.dataset.wordIndex)]
      if (!hasWordTime(item)) return
      node.style.left = `${clamp(item.startMs! / line.durationMs, 0, 1) * 100}%`
      node.style.width = `${Math.max(0, Math.min(item.endMs!, line.durationMs) - Math.max(0, item.startMs!)) / line.durationMs * 100}%`
    })
  }
  const selectByBox = (event: ReactPointerEvent<HTMLElement>) => {
    if (locked || event.button !== 0) return
    event.preventDefault(); event.stopPropagation()
    const clips = clipsRef.current
    if (!clips) return
    const rect = clips.getBoundingClientRect()
    const originX = clamp(event.clientX - rect.left, 0, rect.width)
    const originY = clamp(event.clientY - rect.top, 0, rect.height)
    setDragging(true)
    const updateMarquee = (clientX: number, clientY: number) => {
      const currentX = clamp(clientX - rect.left, 0, rect.width)
      const currentY = clamp(clientY - rect.top, 0, rect.height)
      const left = Math.min(originX, currentX)
      const top = Math.min(originY, currentY)
      const width = Math.abs(currentX - originX)
      const height = Math.abs(currentY - originY)
      setMarquee({ left, top, width, height })
      if (width < 3 && height < 3) return
      const selectionRect = { left: rect.left + left, right: rect.left + left + width, top: rect.top + top, bottom: rect.top + top + height }
      const hit = [...clips.querySelectorAll<HTMLElement>('[data-word-index]')]
        .filter(node => { const item = node.getBoundingClientRect(); return item.right >= selectionRect.left && item.left <= selectionRect.right && item.bottom >= selectionRect.top && item.top <= selectionRect.bottom })
        .map(node => Number(node.dataset.wordIndex))
      if (hit.length) setSelection([hit[0], hit[hit.length - 1]])
    }
    setMarquee({ left: originX, top: originY, width: 0, height: 0 })
    cancelDragRef.current = trackPointerDrag(event.pointerId, move => {
      updateMarquee(move.clientX, move.clientY)
    }, cancelled => { cancelDragRef.current = null; setDragging(false); setMarquee(null); if (cancelled) setSelection([first, last]) })
  }

  const drag = (event: ReactPointerEvent<HTMLElement>, index: number, edge: 'move' | 'start' | 'end' | 'join') => {
    if (locked || event.button !== 0 || !hasWordTime(words[index])) return
    event.preventDefault(); event.stopPropagation()
    if (event.shiftKey) { selectWord(index, true); return }
    if (tool === 'cut' && edge === 'move') { cutFromPointer(event, index); return }
    const inSelection = index >= first && index <= last
    const lo = edge === 'move' && inSelection ? first : index
    const hi = edge === 'move' && inSelection ? last : index
    setSelection([lo, hi]); setDragging(true)
    const origin = event.clientX
    const width = trackRef.current?.getBoundingClientRect().width ?? 1
    const original = baseWords
    const anchor = edge === 'move' ? original[lo].startMs! : edge === 'start' ? original[index].startMs! : original[index].endMs!
    const fixed = [0, line.durationMs, ...original.flatMap((word, i) => i >= lo && i <= hi ? [] : [word.startMs, word.endMs].filter((value): value is number => value !== null))]
    const offsets = edge === 'move' ? [0, original[hi].endMs! - anchor] : [0]
    let next = original
    cancelDragRef.current = trackPointerDrag(event.pointerId, moveEvent => {
      const raw = (moveEvent.clientX - origin) / width * line.durationMs
      const delta = snap && !moveEvent.altKey ? magneticSnap(anchor + raw, offsets, [...fixed, timeRef.current], line.durationMs / width * 8, snapMs) - anchor : Math.round(raw)
      next = edge === 'move' ? shiftWords(original, lo, hi, delta, line.durationMs)
        : resizeWord(original, index, edge, (edge === 'start' ? original[index].startMs! : original[index].endMs!) + delta, line.durationMs)
      previewWords(next)
    }, cancelled => {
      cancelDragRef.current = null; setDragging(false); previewWords(original)
      if (!cancelled) saveWords(next)
      setNotice(cancelled ? '已回退拖动' : '字点已更新')
    })
  }
  const dragRange = (event: ReactPointerEvent<HTMLDivElement | HTMLButtonElement>, mode: 'pan' | 'start' | 'end') => {
    if (event.button !== 0) return
    event.preventDefault(); event.stopPropagation()
    const width = event.currentTarget.closest('.timeline-range-navigator')!.getBoundingClientRect().width
    const origin = event.clientX, initialStart = boundedStart, initialSpan = viewSpan
    setDragging(true)
    cancelDragRef.current = trackPointerDrag(event.pointerId, pointer => {
      const delta = (pointer.clientX - origin) / width
      const start = mode === 'end' ? initialStart : clamp(initialStart + delta, 0, mode === 'pan' ? 1 - initialSpan : initialStart + initialSpan - 1 / 8)
      const end = mode === 'pan' ? start + initialSpan : mode === 'start' ? initialStart + initialSpan : clamp(initialStart + initialSpan + delta, initialStart + 1 / 8, 1)
      setZoom(1 / (end - start)); setViewStart(start)
    }, cancelled => {
      if (cancelled) { setZoom(1 / initialSpan); setViewStart(initialStart) }
      cancelDragRef.current = null; setDragging(false)
    })
  }
  const place = (event: ReactPointerEvent<HTMLElement>, index: number, endIndex = index) => {
    if (locked || event.button !== 0 || words.slice(index, endIndex + 1).every(hasWordTime)) return
    if (tool === 'cut') { cutFromPointer(event, index); return }
    if (event.shiftKey) { selectWord(index, true); return }
    event.preventDefault()
    const lo = index
    const hi = index
    setSelection([lo, hi]); setDragging(true)
    const original = endIndex > index ? mergeWords(baseWords, index, endIndex) : baseWords
    const boundaries = [0, line.durationMs, ...original.flatMap((word, i) => i === lo ? [] : [word.startMs, word.endMs].filter((value): value is number => value !== null))]
    let next = original
    let inside = false
    cancelDragRef.current = trackPointerDrag(event.pointerId, move => {
      const track = trackRef.current!.getBoundingClientRect()
      inside = move.clientX >= track.left && move.clientX <= track.right && move.clientY >= track.top && move.clientY <= track.bottom
      const at = (move.clientX - track.left) / track.width * line.durationMs
      next = inside && timed ? placeWords(original, lo, hi, snap && !move.altKey ? magneticSnap(at, [0], [...boundaries, timeRef.current], line.durationMs / track.width * 8, snapMs) : Math.round(at), line.durationMs) : original
      const ghost = ghostRef.current
      if (ghost) {
        ghost.hidden = next === original
        if (next !== original) {
          ghost.style.left = `${next[lo].startMs! / line.durationMs * 100}%`
          ghost.style.width = `${(next[hi].endMs! - next[lo].startMs!) / line.durationMs * 100}%`
          ghost.textContent = next.slice(lo, hi + 1).map(item => item.text).join('')
        }
      }
    }, cancelled => {
      cancelDragRef.current = null; setDragging(false)
      if (ghostRef.current) ghostRef.current.hidden = true
      if (!cancelled && inside) saveWords(next)
      if (!timed) setNotice('先在整行模式确定本行时间')
    })
  }
  const openContext = (event: ReactMouseEvent<HTMLElement>, index: number) => {
    event.preventDefault(); event.stopPropagation()
    if (locked) return
    if (index < first || index > last) setSelection([index, index])
    event.currentTarget.focus()
    setContextMenu({ x: event.clientX, y: event.clientY })
  }
  const cutPosition = (event: ReactPointerEvent<HTMLElement>, index: number) => {
    const letters = glyphs(words[index].text)
    const rect = event.currentTarget.getBoundingClientRect()
    const letter = (event.target as HTMLElement).closest<HTMLElement>('[data-cut-offset]')
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1)
    const offset = letter ? Number(letter.dataset.cutOffset) : clamp(Math.round(ratio * letters.length), 1, letters.length - 1)
    const fraction = letter ? offset / letters.length : ratio
    return { offset, at: hasWordTime(words[index]) ? words[index].startMs! + (words[index].endMs! - words[index].startMs!) * fraction : undefined,
      x: letter ? letter.getBoundingClientRect().right - rect.left : event.clientX - rect.left }
  }
  const previewCut = (event: ReactPointerEvent<HTMLElement>, index: number) => {
    if (tool !== 'cut' || glyphs(words[index].text).length < 2) return
    event.currentTarget.style.setProperty('--cut-x', `${cutPosition(event, index).x}px`)
    event.currentTarget.dataset.cutting = 'true'
  }
  const cutFromPointer = (event: ReactPointerEvent<HTMLElement>, index: number) => {
    if (locked || event.button !== 0) return
    event.preventDefault(); event.stopPropagation()
    const letters = glyphs(words[index].text)
    if (letters.length < 2) { setNotice('单字无需拆分；先合并为多字单元可重新切分。'); return }
    const { offset, at } = cutPosition(event, index)
    saveWords(splitWordAt(words, index, offset, at))
    setSelection([index, index]); setNotice('已在所选位置拆分，剪刀可继续切分其他单元。')
  }
  const adjust = (edge: 'start' | 'end', value: number) => {
    if (!Number.isFinite(value) || locked) return
    const next = resizeWord(baseWords, first, edge, value, line.durationMs)
    if (JSON.stringify(next) !== JSON.stringify(baseWords)) saveWords(next)
  }

  useEffect(() => {
    if (!active) return
    const keydown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable="true"], [role="menu"], [role="separator"]')) return
      if (event.repeat && ['Enter', 'Space'].includes(event.code)) { event.preventDefault(); return }
      const key = event.key.toLowerCase()
      if (event.defaultPrevented) return
      if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(key)) {
        event.preventDefault(); undo(key === 'y' || event.shiftKey); return
      }
      if (recording) {
        if (event.key === 'Enter') { event.preventDefault(); stamp() }
        if (event.key === 'Backspace') { event.preventDefault(); setRecording({ ...recording, marks: recording.marks.slice(0, -1) }) }
        if (event.key === 'Escape') { event.preventDefault(); stopRecording(true) }
        return
      }
      if (event.key === 'Escape') { if (more) { setMore(false); moreRef.current?.querySelector('button')?.focus(); return } setTool('select'); setContextMenu(null); unitStripRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus(); return }
      if (locked || dragging) return
      if (event.ctrlKey || event.metaKey) {
        if (key === 'a') { event.preventDefault(); setSelection([0, words.length - 1]) }
        if (key === 'c') { event.preventDefault(); onCopyRhythm() }
        if (key === 'v') { event.preventDefault(); onPasteRhythm() }
        return
      }
      if (key === 's') { event.preventDefault(); onToggleSnap(); return }
      if (['+', '=', '-', '\\'].includes(key)) { event.preventDefault(); if (key === '\\') { setZoom(1); setViewStart(0) } else zoomAt(key === '-' ? 1.38 : .72); return }
      if (key === 'c') { setTool('cut'); return }
      if (key === 'v') { setTool('select'); return }
      if (event.key === 'Enter') { event.preventDefault(); if (!words.slice(first, last + 1).some(hasWordTime)) saveWords(placeWords(words, first, last, timeRef.current, line.durationMs)); else adjust('start', timeRef.current); return }
      if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault()
        const direction = event.key === 'ArrowLeft' ? -1 : 1
        saveWords(shiftWords(words, first, last, direction * (event.altKey ? 1 : snapMs * (event.shiftKey ? 10 : 1)), line.durationMs))
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); selectWord(clamp(first + (event.key === 'ArrowUp' ? -1 : 1), 0, words.length - 1), event.shiftKey) }
      if (event.key === '[' || event.key === ']') { event.preventDefault(); adjust(event.key === '[' ? 'start' : 'end', timeRef.current) }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); saveWords(words.map((item, i) => i >= first && i <= last ? { ...item, startMs: null, endMs: null } : item)) }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })
  const issueCount = words.filter(item => item.review && item.source !== 'manual').length
  const complete = timed && ['complete', 'review'].includes(status)
  const clearSelected = () => saveWords(words.map((item, i) => i >= first && i <= last ? { ...item, startMs: null, endMs: null } : item))
  const closeContext = () => { setContextMenu(null); unitStripRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus() }
  const unitText = (item: LyricWord) => tool === 'cut'
    ? glyphs(item.text).map((letter, i, letters) => <span key={i} data-cut-offset={i < letters.length - 1 ? i + 1 : undefined}>{letter}</span>)
    : item.text
  return <div className={`word-main ${tool === 'cut' ? 'is-cutting' : ''}`}>
    <span className="visually-hidden" role="status">{status === 'invalid' ? '字点越界或交叠，请修正' : notice}</span>
    <div className={`word-karaoke ${recording ? 'is-recording' : ''}`} aria-label="KTV 染色预览" title={notice}>
      <div className="word-karaoke-text">{displayed.map((item, i) => <span key={item.id} className="word-sung"><span>{item.text}</span><span ref={node => { fillRefs.current[i] = node }} aria-hidden="true" className="word-sung-fill">{item.text}</span></span>)}</div>
      <span className="word-karaoke-caption" role="status">{recording ? `下一点：${recording.marks.length > recording.last - recording.first ? '末字收尾' : recording.base[recording.first + recording.marks.length]?.text}` : ''}</span>
    </div>
    {transport}
    <ModePanel className="word-options-panel" active={more}><div id="word-more-options" className="word-options-content">
      <div className="word-inline-options"><span>播放</span><SegmentedControl label="播放速度" value={rate} options={[{ value: '0.5', label: '0.5×' }, { value: '0.75', label: '0.75×' }, { value: '1', label: '1×' }]} onChange={setRate} /><IconButton label="循环播放" aria-pressed={loop} active={loop} onClick={() => setLoop(!loop)}><Repeat2 size={17} /></IconButton><SegmentedControl label="试听范围" value={loopScope} options={[{ value: 'word', label: '当前字' }, { value: 'selection', label: '选区' }, { value: 'line', label: '整行' }]} onChange={setLoopScope} /></div>
      <div className="word-inline-options"><Button disabled={locked || !timed} onClick={() => { saveWords(distributeWords(words, line.durationMs)); setNotice('已均分为草稿，请试听修正。'); setMore(false) }}>均分为草稿</Button><Button disabled={!issueCount || locked} onClick={() => { const indices = words.map((item, i) => item.review && item.source !== 'manual' ? i : -1).filter(i => i >= 0); selectWord(indices.find(i => i > first) ?? indices[0]); setMore(false) }}>下一处草稿</Button><Button disabled={!complete || locked} onClick={() => { saveWords(words.map(item => ({ ...item, review: false }))); setMore(false); setNotice('当前行已确认') }}>确认本行</Button></div>
      {!timed ? <div className="word-inline-options"><span>本行尚未定时，可先在整行模式设置。</span><Button onClick={() => onLineTime(line.id, 'start', (mediaRef.current?.currentTime ?? 0) * 1000)}>播放头设行入点</Button><Button onClick={() => onLineTime(line.id, 'end', (mediaRef.current?.currentTime ?? 0) * 1000)}>播放头设行出点</Button></div> : null}
    </div></ModePanel>
    <ModePanel className="word-record-panel" active={!!recording}><div className="word-record-controls"><span>跟随音频打点 · {recording?.marks.length ?? 0} 个点</span><Button variant="solid" disabled={!playing} icon={<CornerDownLeft size={16} />} onClick={stamp}>记下一个点</Button><Button disabled={!recording?.marks.length} icon={<Undo2 size={16} />} onClick={() => { if (recording) setRecording({ ...recording, marks: recording.marks.slice(0, -1) }) }}>撤回上一个点</Button><Button variant="ghost" onClick={() => stopRecording(true)}>取消这次录制</Button></div></ModePanel>
    <div className="word-track-toolbar">
      <div className="word-actions"><IconButton label="选择工具" active={tool === 'select'} aria-pressed={tool === 'select'} onClick={() => setTool('select')}><MousePointer2 size={16} /></IconButton><IconButton label="剪刀工具" active={tool === 'cut'} aria-pressed={tool === 'cut'} onClick={() => setTool('cut')}><Scissors size={16} /></IconButton><IconButton label="全部放入时间线（保留已有字点）" disabled={locked || !timed || words.every(hasWordTime)} onClick={fillAll}><ListPlus size={16} /></IconButton>{aiControls}</div>

      <div className="word-actions"><TimelineSnapToggle checked={snap} interval={snapMs} onToggle={onToggleSnap} /><SegmentedControl label="逐字媒体显示" value={analysisMode} options={[{ value: 'mix', label: '原始波形' }, { value: 'voice', label: '人声频谱图' }]} onChange={onAnalysisMode} /></div>
    </div>
    <div ref={scrollRef} className="word-track-scroll" onScroll={event => setViewStart(event.currentTarget.scrollLeft / event.currentTarget.scrollWidth)} data-word-editor tabIndex={0} aria-label="逐字时间线，上下选字，左右微调，Shift 加速" title="Alt / Ctrl + 滚轮缩放，滚轮平移；+ / - 缩放，反斜杠显示全部">
      <div ref={trackRef} className="word-track" style={{ width: `${zoom * 100}%` }}>
        <div className="word-ruler" onPointerDown={scrub}>{Array.from({ length: 9 }, (_, i) => <span key={i} style={{ left: `${i * 12.5}%` }}>{((line.startMs + line.durationMs * i / 8) / 1000).toFixed(2)}</span>)}</div>
        <div className="word-analysis" onPointerDown={scrub}>{waveform}</div>
        <div className="word-range" style={{ width: `${100 / zoom}%` }}><TimelineRangeNavigator startLabel={formatShortTime(line.startMs + boundedStart * line.durationMs)} endLabel={formatShortTime(line.startMs + (boundedStart + viewSpan) * line.durationMs)} start={boundedStart} span={viewSpan} onDrag={dragRange} /></div>
        <div ref={clipsRef} className="word-clips" onPointerDown={event => { if (event.target === event.currentTarget) selectByBox(event); else scrub(event) }}>
          {displayed.map((item, i) => hasWordTime(item) ? <div key={item.id} data-word-index={i} className={`word-clip ${i >= first && i <= last ? 'is-selected' : ''} ${status === 'invalid' ? 'has-conflict' : ''}`} style={{ left: `${clamp(item.startMs! / line.durationMs, 0, 1) * 100}%`, width: `${Math.max(0, Math.min(item.endMs!, line.durationMs) - Math.max(0, item.startMs!)) / line.durationMs * 100}%` }}>
            <button className="word-clip-body" onPointerMove={event => previewCut(event, i)} onPointerLeave={event => { delete event.currentTarget.dataset.cutting }} aria-label={`字块 ${item.text}`} aria-pressed={i >= first && i <= last} onContextMenu={event => openContext(event, i)} onPointerDown={event => drag(event, i, 'move')} onClick={event => { if (event.detail === 0) selectWord(i) }}><span>{unitText(item)}</span></button>
            {tool === 'select' && i === first && first === last ? <><button className="word-edge start" aria-label={`${item.text} 入点手柄`} onPointerDown={event => drag(event, i, 'start')} /><button className="word-edge end" aria-label={`${item.text} 出点手柄`} onPointerDown={event => drag(event, i, 'end')} /></> : null}
            {tool === 'select' && i < displayed.length - 1 && item.endMs === displayed[i + 1].startMs ? <button className="word-join" title="一起调整前字出点与后字入点" aria-label={`${item.text} 与 ${displayed[i + 1].text} 交界`} onPointerDown={event => drag(event, i, 'join')}><Link2 size={12} /></button> : null}
          </div> : null)}
          {marquee ? <div className="word-marquee" style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }} aria-hidden="true" /> : null}
          <div ref={ghostRef} className="word-clip word-drop-preview" hidden />
          {!displayed.some(hasWordTime) ? <div className="word-track-empty">{timed ? '将下方文字拖入轨道，或跟随音频按 Enter 打点' : '先在整行模式确定本行时间'}</div> : null}
        </div>
        <button ref={playheadRef} className="analysis-playhead word-playhead" role="slider" aria-label="逐字播放头" aria-valuemin={0} aria-valuemax={line.durationMs} aria-valuenow={Math.round(timeRef.current)} onPointerDown={scrub} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); seek(timeRef.current + (event.key === 'ArrowLeft' ? -snapMs : snapMs)) } }} />
      </div>
    </div>
    <div ref={unitStripRef} className="word-unit-strip" data-word-editor role="group" aria-label="原文演唱单元">
      {splitLyricWords(line.text).map((item, i, units) => {
        const offset = units.slice(0, i).reduce((sum, unit) => sum + unit.text.length, 0)
        let cursor = 0
        const index = displayed.findIndex(unit => { cursor += unit.text.length; return cursor > offset })
        let endCursor = 0
        const endIndex = displayed.findIndex(unit => { endCursor += unit.text.length; return endCursor >= offset + item.text.length })
        const placed = displayed.slice(index, endIndex + 1).every(hasWordTime)
        return <button key={item.id} className={`word-unit ${placed ? 'is-placed' : ''}`} aria-label={`单元 ${item.text}`} disabled={placed} title={placed ? '已放入轨道，请在上方调整' : '拖入轨道放置'} onPointerDown={event => { if (!placed) place(event, index, endIndex) }} onFocus={() => { if (!placed) selectWord(index) }} onClick={() => { if (!placed) selectWord(index) }}><span>{item.text}</span></button>
      })}
    </div>
    <ContextMenu position={contextMenu} label="逐字操作" onClose={() => setContextMenu(null)}>
      <button role="menuitem" disabled={locked || !timed || words.every(hasWordTime)} onClick={() => { fillAll(); closeContext() }}>全部放入时间线</button><button role="menuitem" onClick={() => { onCopyRhythm(); closeContext() }}>复制逐字节奏</button><button role="menuitem" onClick={() => { onPasteRhythm(); closeContext() }}>粘贴逐字节奏（适配行时长）</button><button role="menuitem" onClick={() => { closeContext(); setMore(true) }}>逐字设置</button>
      <button role="menuitem" disabled={locked || !canPlay} onClick={() => { closeContext(); startRecording(false) }}>开始打点</button>
      <button role="menuitem" disabled={locked || first === last} onClick={() => { saveWords(mergeWords(words, first, last)); setSelection([first, first]); closeContext() }}>合并选中单元</button>
      <button role="menuitem" disabled={locked || !canPlay} onClick={() => { closeContext(); startRecording(true) }}>重录选区</button>
      <button role="menuitem" disabled={locked} onClick={() => { clearSelected(); closeContext() }}>清除选区字点</button>
    </ContextMenu>
  </div>
}
