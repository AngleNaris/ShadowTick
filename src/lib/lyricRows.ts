import type { LyricLine } from '../types'

export function duplicateLyricLine(lines: LyricLine[], id: string, copyId: string) {
  const index = lines.findIndex((line) => line.id === id)
  if (index < 0) return lines
  const next = [...lines]
  next.splice(index + 1, 0, { ...lines[index], id: copyId,
    ...(lines[index].words ? { words: lines[index].words.map((word, i) => ({ ...word, id: `${copyId}-${i}` })) } : {}),
  })
  return next
}

export function moveLyricLine(lines: LyricLine[], id: string, targetId: string, after: boolean) {
  if (id === targetId || !lines.some((line) => line.id === targetId)) return lines
  const line = lines.find((item) => item.id === id)
  if (!line) return lines
  const next = lines.filter((item) => item.id !== id)
  next.splice(next.findIndex((item) => item.id === targetId) + Number(after), 0, line)
  return next.every((item, index) => item === lines[index]) ? lines : next
}
