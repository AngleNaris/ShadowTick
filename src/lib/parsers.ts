import type { LyricLine } from '../types'
import { parseTimecode } from './time'

export type LyricsTextFormat = 'plain' | 'lrc' | 'srt' | 'ass'

const makeId = () =>
  `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

const makeLine = (
  text: string,
  startMs: number,
  endMs: number,
  source: LyricLine['source'],
): LyricLine => ({
  id: makeId(),
  text,
  startMs,
  endMs,
  source,
})

export const sampleLines = (): LyricLine[] => [
  makeLine('霓虹在夜里切开一道缝', 0, 4200, 'imported'),
  makeLine('我把沉默调成蓝色的噪声', 4800, 9000, 'imported'),
  makeLine('下一拍，时间会替我回答', 9800, 14000, 'imported'),
  makeLine('Shadow on the skyline', 15000, 18800, 'imported'),
  makeLine('我们在回声里交换名字', 19800, 24600, 'imported'),
  makeLine('按下回车，让这一刻落地', 25800, 30600, 'imported'),
  makeLine('每个字都要踩准它的光', 31800, 36600, 'imported'),
  makeLine('直到最后一秒仍然滚动', 37800, 43000, 'imported'),
]

export const parsePlainLyrics = (text: string, startMs = 0): LyricLine[] => {
  const rows = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  return rows.map((line, index) =>
    makeLine(line, startMs + index * 3000, startMs + index * 3000 + 2600, 'imported'),
  )
}

export const parseLrc = (text: string): LyricLine[] => {
  const lines: LyricLine[] = []
  const timePattern = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g

  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const matches = [...rawLine.matchAll(timePattern)]
    if (!matches.length) continue
    const textValue = rawLine.replace(timePattern, '').trim()
    for (const match of matches) {
      const minutes = Number(match[1])
      const seconds = Number(match[2])
      const fraction = Number((match[3] ?? '0').padEnd(3, '0').slice(0, 3))
      const startMs = minutes * 60_000 + seconds * 1000 + fraction
      lines.push(makeLine(textValue, startMs, startMs + 2600, 'imported'))
    }
  }

  lines.sort((a, b) => a.startMs - b.startMs)
  let nextStart: number | undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    if (i < lines.length - 1 && lines[i + 1].startMs > lines[i].startMs) nextStart = lines[i + 1].startMs
    lines[i].endMs = nextStart ?? lines[i].startMs + 2600
  }
  return lines
}

export const parseSrt = (text: string): LyricLine[] => {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/)
  const lines: LyricLine[] = []
  for (const block of blocks) {
    const parts = block.split('\n').map((part) => part.trim())
    const timeIndex = parts.findIndex((part) => part.includes('-->'))
    if (timeIndex < 0) continue
    const [start, end] = parts[timeIndex].split('-->').map((part) => part.trim())
    const startMs = parseTimecode(start.replace(',', '.')) ?? 0
    const endMs = parseTimecode(end.replace(',', '.')) ?? startMs + 2600
    const textValue = parts.slice(timeIndex + 1).join(' ').trim()
    lines.push(makeLine(textValue, startMs, endMs, 'imported'))
  }
  return lines.sort((a, b) => a.startMs - b.startMs)
}

export const parseAss = (text: string): LyricLine[] => {
  const lines: LyricLine[] = []
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    if (!rawLine.startsWith('Dialogue:')) continue
    const payload = rawLine.slice('Dialogue:'.length).trim()
    const fields = payload.split(',')
    if (fields.length < 10) continue
    const startMs = parseTimecode(fields[1].trim()) ?? 0
    const endMs = parseTimecode(fields[2].trim()) ?? startMs + 2600
    const textValue = fields.slice(9).join(',').replace(/\{[^}]*\}/g, '').trim()
    lines.push(makeLine(textValue, startMs, endMs, 'imported'))
  }
  return lines.sort((a, b) => a.startMs - b.startMs)
}

export const detectLyricsTextFormat = (text: string): LyricsTextFormat => {
  if (/^\s*Dialogue\s*:/im.test(text)) return 'ass'
  if (/-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/m.test(text)) return 'srt'
  if (/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/m.test(text)) return 'lrc'
  return 'plain'
}

export const parseLyricsText = (
  text: string,
  format = detectLyricsTextFormat(text),
): LyricLine[] => {
  if (format === 'lrc') return parseLrc(text)
  if (format === 'srt') return parseSrt(text)
  if (format === 'ass') return parseAss(text)
  return parsePlainLyrics(text)
}

export const parseImportedFile = (filename: string, text: string): LyricLine[] => {
  const extension = filename.split('.').pop()?.toLowerCase()
  if (extension === 'lrc') return parseLyricsText(text, 'lrc')
  if (extension === 'srt') return parseLyricsText(text, 'srt')
  if (extension === 'ass' || extension === 'ssa') return parseLyricsText(text, 'ass')
  return parseLyricsText(text)
}

// Old LRC projects stored the placeholder duration instead of the next timestamp.
// Only repair the untouched timing signature; preserve explicit edits and word timing.
export const restoreLrcTiming = (lines: LyricLine[], originalText: string): LyricLine[] => {
  if (!lines.length || detectLyricsTextFormat(originalText) !== 'lrc') return lines
  const original = parseLrc(originalText)
  if (original.length !== lines.length || !lines.every((line, index) =>
    line.source === 'imported' && line.text === original[index].text &&
    line.startMs === original[index].startMs && line.endMs === line.startMs + 2600 &&
    !line.words?.some(word => word.endMs !== null && word.endMs > original[index].endMs - line.startMs),
  )) return lines
  return lines.map((line, index) => ({ ...line, endMs: original[index].endMs }))
}
