import type { LyricLine, LyricWord } from '../types'

export const hasWordTime = (word: LyricWord | undefined): boolean => !!word &&
  word.startMs !== null && word.endMs !== null && Number.isFinite(word.startMs) && Number.isFinite(word.endMs) && word.startMs >= 0 && word.endMs > word.startMs

export function splitLyricWords(text: string): LyricWord[] {
  const units: string[] = []
  let prefix = ''
  for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
    if (!part.isWordLike) {
      if (units.length) units[units.length - 1] += part.segment
      else prefix += part.segment
      continue
    }
    const parts = /\p{Script=Han}/u.test(part.segment)
      ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(part.segment), item => item.segment)
      : [part.segment]
    parts[0] = prefix + parts[0]
    prefix = ''
    units.push(...parts)
  }
  if (prefix) units.push(prefix)
  return units.map((text, i) => ({ id: `unit-${i}`, text, startMs: null, endMs: null }))
}

export function reconcileWords(words: LyricWord[] | undefined, text: string) {
  if (!words) return undefined
  if (words.map(word => word.text).join('') === text) return words
  const original = words.map(word => word.text).join('')
  let prefix = 0
  while (prefix < Math.min(original.length, text.length) && original[prefix] === text[prefix]) prefix++
  let suffix = 0
  while (suffix < Math.min(original.length, text.length) - prefix && original[original.length - suffix - 1] === text[text.length - suffix - 1]) suffix++
  const next: LyricWord[] = []
  let cursor = 0
  let oldCursor = 0
  for (const word of words) {
    const oldStart = oldCursor
    oldCursor += word.text.length
    if (!word.text) continue
    // Stable prefix/suffix preserve manual merges; ambiguous changed units remain untimed.
    const stableStart = oldCursor <= prefix ? oldStart : oldStart >= original.length - suffix ? oldStart + text.length - original.length : -1
    const uniqueStart = text.indexOf(word.text)
    const start = stableStart >= 0 ? stableStart : uniqueStart === text.lastIndexOf(word.text) && original.indexOf(word.text) === original.lastIndexOf(word.text) ? uniqueStart : -1
    if (start < cursor) continue
    next.push(...splitLyricWords(text.slice(cursor, start)), { ...word })
    cursor = start + word.text.length
  }
  next.push(...splitLyricWords(text.slice(cursor)))
  // Re-segment unplaced text as a whole: typing Hello must not retain H/e/l/l/o.
  const result: LyricWord[] = []
  let pending = ''
  for (const word of next) {
    if (word.startMs === null && word.endMs === null) pending += word.text
    else {
      result.push(...splitLyricWords(pending), word)
      pending = ''
    }
  }
  result.push(...splitLyricWords(pending))
  return result.map((word, i) => ({ ...word, id: `unit-${i}` }))
}

export function normalizeLineWords(line: LyricLine): LyricLine {
  if (!Array.isArray(line.words)) return { ...line, words: undefined }
  const ids = new Set<string>()
  const words = line.words.filter(word => word && typeof word.text === 'string').map((word, i): LyricWord => {
    let id = typeof word.id === 'string' && word.id ? word.id : `unit-${i}`
    while (ids.has(id)) id += '-restored'
    ids.add(id)
    return {
      id, text: word.text,
      startMs: typeof word.startMs === 'number' && Number.isFinite(word.startMs) ? Math.round(word.startMs) : null,
      endMs: typeof word.endMs === 'number' && Number.isFinite(word.endMs) ? Math.round(word.endMs) : null,
      source: ['manual', 'ai', 'distributed'].includes(word.source ?? '') ? word.source : 'manual',
      review: word.review !== false,
    }
  })
  return { ...line, words: reconcileWords(words, line.text) }
}

export function wordTimingStatus(line: LyricLine): 'none' | 'partial' | 'invalid' | 'review' | 'complete' {
  const words = line.words
  if (!words?.length) return 'none'
  if (words.map(word => word.text).join('') !== line.text) return 'invalid'
  if (words.every(word => word.startMs === null && word.endMs === null)) return 'none'
  const duration = line.endMs - line.startMs
  let previousEnd = 0
  for (const word of words) {
    if ((word.startMs !== null && (!Number.isFinite(word.startMs) || word.startMs < previousEnd || word.startMs < 0 || word.startMs >= duration)) ||
      (word.endMs !== null && (!Number.isFinite(word.endMs) || word.endMs > duration || word.endMs <= (word.startMs ?? 0)))) return 'invalid'
    previousEnd = Math.max(previousEnd, word.endMs ?? word.startMs ?? 0)
  }
  if (!words.every(hasWordTime)) return 'partial'
  return words.some(word => word.review && word.source !== 'manual') ? 'review' : 'complete'
}

export function shiftWords(words: LyricWord[], first: number, last: number, delta: number, duration: number) {
  if (!Number.isFinite(delta)) return words
  const selected = words.slice(first, last + 1)
  if (!selected.length || !selected.every(hasWordTime)) return words
  const min = words.slice(0, first).reduce((end, word) => Math.max(end, word.endMs ?? word.startMs ?? 0), 0) - Math.min(...selected.map(word => word.startMs!))
  const max = words.slice(last + 1).reduce((start, word) => Math.min(start, word.startMs ?? word.endMs ?? duration), duration) - Math.max(...selected.map(word => word.endMs!))
  if (max < min) return words
  const offset = Math.max(min, Math.min(max, Math.round(delta)))
  if (!offset) return words
  return words.map((word, index) => index >= first && index <= last
    ? { ...word, startMs: word.startMs! + offset, endMs: word.endMs! + offset, review: false, source: 'manual' as const } : word)
}

export function resizeWord(words: LyricWord[], index: number, edge: 'start' | 'end' | 'join', value: number, duration: number) {
  const word = words[index]
  if (!Number.isFinite(value) || !word) return words
  if (edge === 'join' && (!hasWordTime(word) || !hasWordTime(words[index + 1]))) return words
  const min = edge === 'start' ? words.slice(0, index).reduce((end, item) => Math.max(end, item.endMs ?? item.startMs ?? 0), 0) : (word.startMs ?? 0) + 1
  const max = edge === 'start' ? Math.min(duration, word.endMs ?? duration) - 1
    : edge === 'join' ? Math.min(duration, words[index + 1].endMs!) - 1 : words.slice(index + 1).reduce((start, item) => Math.min(start, item.startMs ?? item.endMs ?? duration), duration)
  if (max < min) return words
  const boundary = Math.round(Math.max(min, Math.min(max, value)))
  if (boundary === (edge === 'start' ? word.startMs : word.endMs)) return words
  return words.map((item, i) => i === index
    ? { ...item, ...(edge === 'start' ? { startMs: boundary } : { endMs: boundary }), review: false, source: 'manual' as const }
    : edge === 'join' && i === index + 1 ? { ...item, startMs: boundary, review: false, source: 'manual' as const } : item)
}

export function distributeWords(words: LyricWord[], duration: number): LyricWord[] {
  if (duration < words.length || !words.length) return words
  return words.map((word, i) => ({ ...word, startMs: Math.round(duration * i / words.length), endMs: Math.round(duration * (i + 1) / words.length), source: 'distributed', review: true }))
}

export function mergeAiWordDraft(line: LyricLine, returned: LyricWord[], replace = false): LyricWord[] {
  const units = line.words ?? splitLyricWords(line.text)
  if (!Array.isArray(returned) || returned.length !== units.length || returned.some((word, i) =>
    !word || word.id !== units[i].id || word.text !== units[i].text || !hasWordTime(word))) {
    throw new Error('AI 返回的文字单元不匹配，原字点已保留')
  }
  if (wordTimingStatus({ ...line, words: returned }) === 'invalid') throw new Error('AI 字点越界或重叠，未应用')
  const words = units.map((unit, i) => !replace && hasWordTime(unit) ? { ...unit } : { ...returned[i], source: 'ai' as const, review: true })
  if (wordTimingStatus({ ...line, words }) === 'invalid') throw new Error('AI 草稿与已有字点冲突，请先手动调整已有字点')
  return words
}

export function fillWordTimes(words: LyricWord[], duration: number): LyricWord[] {
  if (!Number.isFinite(duration) || duration <= 0) return words
  const next = words.map(word => ({ ...word }))
  for (let i = 0; i < words.length;) {
    if (hasWordTime(words[i])) { i++; continue }
    const first = i
    while (i < words.length && !hasWordTime(words[i])) i++
    const start = first ? words[first - 1].endMs! : 0
    const end = i < words.length ? words[i].startMs! : duration
    if (end - start < i - first) return words
    for (let j = first; j < i; j++) next[j] = { ...next[j],
      startMs: start + Math.round((end - start) * (j - first) / (i - first)),
      endMs: start + Math.round((end - start) * (j - first + 1) / (i - first)), source: 'distributed', review: true }
  }
  return next
}

export function pasteWordRhythm(source: LyricLine, target: LyricLine): LyricWord[] | null {
  if (!['complete', 'review'].includes(wordTimingStatus(source))) return null
  const words = source.text === target.text ? source.words! : target.words ?? splitLyricWords(target.text)
  const duration = target.endMs - target.startMs
  if (words.length !== source.words!.length || duration < words.length) return null
  const scale = duration / (source.endMs - source.startMs)
  const next = words.map((word, i) => ({ ...word, startMs: Math.round(source.words![i].startMs! * scale),
    endMs: Math.round(source.words![i].endMs! * scale), source: 'distributed' as const, review: true }))
  return wordTimingStatus({ ...target, words: next }) === 'review' ? next : null
}

export function placeWords(words: LyricWord[], first: number, last: number, at: number, duration: number) {
  if (!Number.isFinite(at) || !Number.isFinite(duration) || first < 0 || last < first || last >= words.length) return words
  const chosen = words.slice(first, last + 1)
  const min = words.slice(0, first).reduce((end, word) => Math.max(end, word.endMs ?? word.startMs ?? 0), 0)
  const max = words.slice(last + 1).reduce((start, word) => Math.min(start, word.startMs ?? word.endMs ?? duration), duration)
  if (max - min < chosen.length) return words
  if (chosen.every(hasWordTime)) return shiftWords(words, first, last, at - chosen[0].startMs!, duration)
  const length = Math.min(500 * chosen.length, max - min)
  const start = Math.round(Math.max(min, Math.min(max - length, at)))
  return words.map((word, i) => i < first || i > last ? word : {
    ...word, startMs: start + Math.round(length * (i - first) / chosen.length),
    endMs: start + Math.round(length * (i - first + 1) / chosen.length), source: 'manual' as const, review: false,
  })
}

export function mergeWords(words: LyricWord[], first: number, last: number) {
  if (first < 0 || last <= first || last >= words.length) return words
  const chosen = words.slice(first, last + 1)
  const timed = chosen.every(hasWordTime)
  return [...words.slice(0, first), { ...chosen[0], text: chosen.map(word => word.text).join(''),
    startMs: timed ? chosen[0].startMs : null, endMs: timed ? chosen[chosen.length - 1].endMs : null,
    source: 'manual' as const, review: false }, ...words.slice(last + 1)]
}

export function splitWordAt(words: LyricWord[], index: number, offset: number, at?: number) {
  const word = words[index]
  if (!word) return words
  const letters = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word.text), part => part.segment)
  if (!Number.isInteger(offset) || offset <= 0 || offset >= letters.length) return words
  if (hasWordTime(word) && word.endMs! - word.startMs! < 2) return words
  const boundary = hasWordTime(word) ? Math.round(Math.max(word.startMs! + 1, Math.min(word.endMs! - 1,
    Number.isFinite(at) ? at! : word.startMs! + (word.endMs! - word.startMs!) * offset / letters.length))) : null
  return [...words.slice(0, index), { ...word, text: letters.slice(0, offset).join(''), endMs: boundary, review: false, source: 'manual' as const },
    { ...word, id: crypto.randomUUID(), text: letters.slice(offset).join(''), startMs: boundary, review: false, source: 'manual' as const }, ...words.slice(index + 1)]
}
