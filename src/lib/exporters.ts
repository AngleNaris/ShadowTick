import type { ExportValidation, LyricLine } from '../types'
import { formatAssTime, formatLrcTime, formatSrtTime } from './time'
import { wordTimingStatus } from './wordTiming'

const effectiveEnd = (lines: LyricLine[], index: number) => {
  const line = lines[index]
  if (line.endMs > line.startMs) return line.endMs
  const nextStart = lines[index + 1]?.startMs
  return nextStart && nextStart > line.startMs ? nextStart : line.startMs + 2600
}

export const validateLines = (lines: LyricLine[]): ExportValidation => {
  const errors: string[] = []
  const warnings: string[] = []
  lines.forEach((line, index) => {
    if (!Number.isFinite(line.startMs) || line.startMs < 0) {
      errors.push(`第 ${index + 1} 行的开始时间无效`)
    }
    if (!Number.isFinite(line.endMs) || line.endMs <= line.startMs) {
      errors.push(`第 ${index + 1} 行的结束时间早于开始时间`)
    }
    if (!line.text.trim()) warnings.push(`第 ${index + 1} 行没有歌词文本`)
  })
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].startMs < lines[index - 1].startMs) {
      warnings.push(`第 ${index + 1} 行时间早于上一行，导出时会保持当前顺序`)
    }
  }
  return { errors, warnings }
}

export const buildLrc = (lines: LyricLine[], offsetMs: number) => {
  const header = offsetMs ? `[offset:${Math.round(offsetMs)}]\n` : ''
  return (
    header +
    lines
      .map((line) => `${formatLrcTime(line.startMs)}${line.text}`)
      .join('\n')
  )
}

export const buildSrt = (lines: LyricLine[], offsetMs: number) =>
  lines
    .map((line, index) => {
      const start = Math.max(0, line.startMs + offsetMs)
      const end = Math.max(start + 100, effectiveEnd(lines, index) + offsetMs)
      return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${line.text || ' '}`
    })
    .join('\n\n')

const escapeAssText = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\r?\n/g, '\\N')

const buildKaraokeText = (line: LyricLine, offsetMs: number) => {
  if (!['complete', 'review'].includes(wordTimingStatus(line))) return escapeAssText(line.text)
  const origin = line.startMs + offsetMs
  let cursor = Math.max(0, Math.round(origin / 10))
  return line.words!.map(word => {
    const start = Math.max(cursor, Math.round((origin + word.startMs!) / 10))
    const end = Math.max(start, Math.round((origin + word.endMs!) / 10))
    const gap = start > cursor ? `{\\k${start - cursor}}` : ''
    cursor = end
    return `${gap}{\\kf${end - start}}${escapeAssText(word.text)}`
  }).join('')
}

export const buildAss = (lines: LyricLine[], offsetMs: number, allowIncompleteFallback = false) => {
  if (!allowIncompleteFallback && lines.some(line => ['partial', 'invalid'].includes(wordTimingStatus(line)))) {
    throw new Error('逐字时间未完成或无效，请先修正或明确选择整行回退。')
  }
  const events = lines
    .map((line, index) => {
      const start = Math.max(0, Math.round((line.startMs + offsetMs) / 10) * 10)
      const end = Math.max(start + 10, Math.round((effectiveEnd(lines, index) + offsetMs) / 10) * 10)
      return `Dialogue: 0,${formatAssTime(start)},${formatAssTime(end)},Karaoke,,0,0,0,,${buildKaraokeText(
        line,
        offsetMs,
      )}`
    })
    .join('\n')

  return `[Script Info]
; ShadowTick karaoke export
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Karaoke,Segoe UI,58,&H00FFFFFF,&H007BDFF2,&H00101014,&H80101014,0,0,0,0,100,100,0,0,1,3,1,2,90,90,70,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events}`
}

export const downloadText = (filename: string, content: string) => {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
