import { useEffect, useRef, useState } from 'react'
import { Activity, Sparkles } from 'lucide-react'
import { AiActionButton, ContextMenu } from './Ui'
import { hasDesktopAi } from '../lib/desktopAi'
import { mergeAiWordDraft, splitLyricWords, wordTimingStatus } from '../lib/wordTiming'
import type { LyricLine, LyricWord } from '../types'

const stopping = Symbol()
type Candidate = { base: LyricLine; media: string; versions: LyricWord[][]; index: number; preview: boolean }
interface Options {
  lines: LyricLine[]; selected?: LyricLine; mediaKey: string; mediaPath: string; durationMs: number
  timedIds: Set<string>; busy: boolean; active: boolean; onSelect: (id: string) => void
  onChange: (id: string, words: LyricWord[]) => void
  onChangeBatch: (updates: Array<{ id: string; words: LyricWord[] }>) => void
  onNotice: (message: string) => void; onMediaPath: (path: string) => void; onRequireModels: () => void
}

export function useWordAiDraft(options: Options) {
  const { selected, onNotice } = options
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState('')
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const requestRef = useRef<string | null>(null)
  const batchRef = useRef<symbol | null>(null)
  const progressRef = useRef('')
  const latestRef = useRef(options)
  latestRef.current = options
  const report = (message: string) => { setStatus(message); onNotice(message) }
  useEffect(() => {
    setRunning(false); setCandidates([]); setStatus('')
    return () => {
      batchRef.current = null
      const id = requestRef.current; requestRef.current = null
      if (id) void window.shadowtickDesktop?.cancelAlignment(id).catch(() => {})
    }
  }, [options.mediaKey])
  useEffect(() => { if (!options.active) setMenu(null) }, [options.active])
  useEffect(() => { setStatus(''); setMenu(null) }, [selected?.id])
  useEffect(() => window.shadowtickDesktop?.onAiProgress(event => {
    if (event.requestId === requestRef.current) {
      const message = `${progressRef.current} · ${event.progress}% · ${event.message}`
      setStatus(message); onNotice(message)
    }
  }), [onNotice])
  const isStale = (c: Candidate) => c.media !== options.mediaKey || JSON.stringify(options.lines.find(line => line.id === c.base.id)) !== JSON.stringify(c.base)
  const candidate = candidates.find(c => c.base.id === selected?.id)
  const stale = !!candidate && isStale(candidate)
  const showing = !!candidate && !stale && candidate.preview
  const words = candidate?.versions[candidate.index]
  const usable = (c: Candidate) => !isStale(c) && ['complete', 'review'].includes(wordTimingStatus({ ...c.base, words: c.versions[c.index] }))
  const eligible = options.lines.filter(line => options.timedIds.has(line.id) && line.text.trim() && line.startMs >= 0 && line.endMs > line.startMs && line.endMs <= options.durationMs && line.endMs - line.startMs <= 120000)
  const run = async (targets: LyricLine[], replace = true) => {
    setMenu(null)
    if (batchRef.current || options.busy) return
    if (!hasDesktopAi()) { report('AI 逐字需要桌面端，请在桌面应用中使用'); return }
    if (!options.mediaKey) { report('请先载入媒体后再生成 AI 逐字草稿'); return }
    if (!targets.length) { report('没有可处理的歌词行，请先在整行模式确定行时间'); return }
    const bridge = window.shadowtickDesktop!
    const queue = structuredClone(targets), media = options.mediaKey, token = Symbol()
    const autoApply = queue.length > 1
    batchRef.current = token; setRunning(true)
    let successes = 0
    const failures: string[] = []
    const received = new Set<string>()
    let unsubscribe: (() => void) | undefined
    const receive = (row: { id: string; words: LyricWord[] }) => {
      if (batchRef.current !== token || latestRef.current.mediaKey !== media || received.has(row.id)) return
      received.add(row.id)
      const base = queue.find(line => line.id === row.id)
      if (!base) { failures.push('模型返回未知行'); return }
      const current = latestRef.current.lines.find(line => line.id === base.id)
      if (JSON.stringify(current) !== JSON.stringify(base)) { failures.push(`「${base.text}」：内容已改变，未应用`); return }
      try {
        const words = mergeAiWordDraft(base, row.words, replace)
        if (autoApply) {
          latestRef.current.onChangeBatch([{ id: base.id, words }])
          setCandidates(previous => previous.filter(c => c.base.id !== base.id))
        } else setCandidates(previous => [...previous.filter(c => c.base.id !== base.id), { base, media, versions: [words], index: 0, preview: true }])
        successes++
      } catch (error) {
        failures.push(`「${base.text}」：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    report(autoApply ? `准备生成 ${queue.length} 行 AI 逐字结果；每行完成后立即应用` : '准备生成本行 AI 草稿；应用前不会改变原字点')
    try {
      let path = options.mediaPath
      if (!path) {
        path = await bridge.selectMediaFile()
        if (batchRef.current !== token) return
        if (!path) { report('未关联媒体，未生成草稿'); return }
        options.onMediaPath(path)
      }
      const id = crypto.randomUUID()
      requestRef.current = id
      progressRef.current = `AI 逐字 ${queue.length} 行`
      unsubscribe = bridge.onAiProgress(event => {
        if (event.requestId === id && event.wordResult) receive(event.wordResult)
      })
      const result = await bridge.alignLyrics({ requestId: id, mode: 'word', mediaPath: path, durationMs: options.durationMs,
        lines: queue.map(base => { const units = base.words ?? splitLyricWords(base.text); return { id: base.id, text: base.text, startMs: base.startMs, endMs: base.endMs, units: units.map(({ id, text }) => ({ id, text })) } }) })
      if (batchRef.current !== token) return
      for (const row of result.results ?? (queue.length === 1 ? [{ id: queue[0].id, words: result.words ?? [] }] : [])) receive(row)
      for (const failure of result.failures ?? []) {
        if (!received.has(failure.id)) { received.add(failure.id); failures.push(`${failure.id}：${failure.error}`) }
      }
      for (const base of queue) if (!received.has(base.id)) failures.push(`「${base.text}」：没有返回结果`)
      const summary = autoApply
        ? `AI 逐字 ${successes}/${queue.length} 行已生成并逐行应用${failures.length ? `；失败 ${failures.length} 行 · ${failures[0]}` : ''}`
        : successes ? 'AI 草稿已生成，尚未应用；请确认后应用' : `AI 逐字失败 · ${failures[0] || '没有返回有效字点'}`
      if (batchRef.current === token) report(result.warnings?.length ? `${summary} · ${result.warnings[0]}` : summary)
    } catch (error) {
      if (batchRef.current === token) report(`AI 逐字失败 · ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      unsubscribe?.()
      if (batchRef.current === token) { batchRef.current = null; requestRef.current = null; setRunning(false) }
    }
  }
  const cancel = async () => {
    const id = requestRef.current
    if (!batchRef.current || batchRef.current === stopping) return
    batchRef.current = stopping
    requestRef.current = null
    report('正在停止生成')
    try {
      if (id) await window.shadowtickDesktop?.cancelAlignment(id)
      if (batchRef.current === stopping) report('已停止生成，已完成的批量结果保留')
    } catch (error) {
      if (batchRef.current === stopping) report(`取消推理失败 · ${String(error)}`)
    } finally {
      if (batchRef.current === stopping) { batchRef.current = null; setRunning(false) }
    }
  }
  const update = (change: (c: Candidate) => Candidate) => setCandidates(previous => previous.map(c => c.base.id === selected?.id ? change(c) : c))
  const onChange = (id: string, words: LyricWord[]) => {
    if (showing && id === candidate?.base.id) update(c => ({ ...c, versions: [...c.versions.slice(0, c.index + 1), words], index: c.index + 1 }))
    else options.onChange(id, words)
  }
  const apply = (all: boolean) => {
    const accepted = candidates.filter(c => (all || c === candidate) && usable(c))
    if (!accepted.length) { report('没有可应用的草稿；请检查内容变更或未完成字点'); return }
    options.onChangeBatch(accepted.map(c => ({ id: c.base.id, words: c.versions[c.index] })))
    setCandidates(previous => previous.filter(c => !accepted.includes(c)))
    setMenu(null)
    report(`已应用 ${accepted.length} 行 AI 草稿；请试听确认，可一次撤销${all && accepted.length < candidates.length ? '；过期或无效草稿未应用' : ''}`)
  }
  const currentTargets = selected && eligible.includes(selected) ? [selected] : []
  const canApply = candidates.some(usable)
  const progress = status.match(/AI 逐字 (\d+\/\d+)/)?.[1]
  const label = batchRef.current === stopping ? '正在停止' : running ? `生成中${progress ? ` ${progress}` : ''}`
    : candidate && !stale ? '重新生成'
    : stale ? '重新生成' : /失败|没有可处理|没有可应用|需要桌面端|请先|未关联/.test(status) ? '重试 AI'
    : status.startsWith('已应用') ? '已应用' : status.startsWith('已停止') ? '已取消'
    : status.startsWith('已放弃') ? '已放弃' : 'AI 对齐'
  const openMenu = (target: HTMLButtonElement) => {
    const rect = target.getBoundingClientRect()
    setMenu({ x: rect.left, y: rect.bottom })
  }
  const controls = <>
    <AiActionButton compact running={running} disabled={options.busy} aria-label={label}
      title={`${status || label}；${running ? '点击取消；' : ''}右键或 Shift+F10 打开批量与草稿操作`} aria-haspopup="menu" aria-expanded={!!menu}
      onContextMenu={event => { event.preventDefault(); openMenu(event.currentTarget) }}
      onKeyDown={event => { if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') { event.preventDefault(); openMenu(event.currentTarget) } }}
      onClick={() => running ? cancel() : void run(currentTargets)}>
      {running ? <Activity size={16} /> : <Sparkles size={16} />}<span className="transport-ai-copy" role="status" aria-live="polite">{label}</span>
    </AiActionButton>
    <ContextMenu position={menu} label="AI 逐字操作" onClose={() => setMenu(null)}>
      {running ? <button role="menuitem" onClick={() => { cancel(); setMenu(null) }}>取消生成</button> : <>
        <button role="menuitem" onClick={() => void run(currentTargets)}>生成本行</button>
        <button role="menuitem" onClick={() => void run(eligible)}>生成全部已定时行</button>
        <button role="menuitem" onClick={() => void run(eligible.filter(line => wordTimingStatus(line) !== 'complete'))}>生成未完成行</button>
        {candidate && !stale && <button role="menuitem" onClick={() => apply(false)}>应用本行草稿</button>}
        {canApply && <button role="menuitem" onClick={() => apply(true)}>应用全部有效草稿</button>}
        {candidate && !stale && <button role="menuitem" onClick={() => { update(c => ({ ...c, preview: !showing })); setMenu(null) }}>{showing ? '查看原结果' : '查看 AI 草稿'}</button>}
        {candidates.length > 0 && <button role="menuitem" onClick={() => { setCandidates([]); setMenu(null); report('已放弃草稿，原字点保留') }}>放弃草稿</button>}
      </>}
    </ContextMenu>
  </>
  return { controls, showing, status: stale && !running && !status.startsWith('已停止') ? 'AI 草稿基于旧内容，请重新生成；原字点保留' : status,
    line: showing ? { ...selected!, words } : selected, onChange,
    undo: () => update(c => ({ ...c, index: Math.max(0, c.index - 1) })),
    redo: () => update(c => ({ ...c, index: Math.min(c.versions.length - 1, c.index + 1) })),
  }
}
