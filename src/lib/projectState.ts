import type { LyricLine } from '../types'

export function exportIssue(lines: LyricLine[], timed: ReadonlySet<string>, conflicts: ReadonlySet<string>, duration?: number) {
  if (!lines.length) return '请先导入歌词'
  const index = lines.findIndex(line => !timed.has(line.id) || conflicts.has(line.id) ||
    (duration !== undefined && line.endMs > duration))
  if (index < 0) return ''
  const line = lines[index]
  const reason = !timed.has(line.id) ? '还未打轴' : conflicts.has(line.id) ? '与其他行重叠' : '超出媒体时长'
  return `第 ${index + 1} 行${reason}，请在精确编辑中修正`
}

export function checkedLines(value: unknown): LyricLine[] {
  const ids = new Set<string>()
  if (!Array.isArray(value) || value.some(line => {
    if (typeof line?.id !== 'string' || !line.id || ids.has(line.id) || typeof line.text !== 'string' ||
        !Number.isFinite(line.startMs) || !Number.isFinite(line.endMs)) return true
    ids.add(line.id)
    return false
  })) throw new Error('工程歌词或时间码无效')
  return value
}

// Keep only the latest unsaved revision. The first edit sets the deadline even during playback.
export function createSaveQueue<T>(write: (value: T) => Promise<void>, onError: () => void, delay = 700) {
  let pending: { value: T } | undefined
  let writing: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = async (): Promise<void> => {
    clearTimeout(timer)
    timer = undefined
    if (writing) await writing
    while (pending) {
      const next = pending
      if (!writing) {
        writing = write(next.value).then(() => {
          if (pending === next) pending = undefined
        }).finally(() => { writing = undefined })
      }
      await writing
    }
  }
  return {
    schedule(value: T) {
      pending = { value }
      timer ??= setTimeout(() => { void flush().catch(onError) }, delay)
    },
    flush,
    get dirty() { return !!pending },
    discard() { clearTimeout(timer); timer = undefined; pending = undefined },
  }
}

export function analysisNeedsStreaming(bytes: number, seconds: number) {
  return bytes > 96 * 1024 ** 2 || !Number.isFinite(seconds) || seconds <= 0 || seconds > 600
}

export function isWorkspaceKeyTarget(target: EventTarget | null) {
  return !(target instanceof Element && target.closest(
    'dialog, button, select, a, input, textarea, [contenteditable="true"], [role="button"]:not(.timing-line), [role="switch"], [role="dialog"], [role="menu"], [role="separator"]',
  ))
}
