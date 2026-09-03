import type { ExportValidation, LyricLine } from '../types'
import { formatAssTime, formatLrcTime, formatSrtTime } from './time'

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
  text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}')

const buildKaraokeText = (text: string, durationMs: number) => {
  const characters = Array.from(text)
  if (!characters.length) return ''
  const totalCentiseconds = Math.max(1, Math.round(durationMs / 10))
  const base = Math.floor(totalCentiseconds / characters.length)
  let remainder = totalCentiseconds - base * characters.length
  return characters
    .map((character) => {
      const centiseconds = base + (remainder > 0 ? 1 : 0)
      remainder -= remainder > 0 ? 1 : 0
      return `{\\k${centiseconds}}${escapeAssText(character)}`
    })
    .join('')
}

export const buildAss = (lines: LyricLine[], offsetMs: number) => {
  const events = lines
    .map((line, index) => {
      const start = Math.max(0, line.startMs + offsetMs)
      const end = Math.max(start + 100, effectiveEnd(lines, index) + offsetMs)
      const duration = end - start
      return `Dialogue: 0,${formatAssTime(start)},${formatAssTime(end)},Karaoke,,0,0,0,,${buildKaraokeText(
        line.text,
        duration,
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
