export const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max)

export const roundTo = (value: number, step: number) =>
  Math.round(value / step) * step

export function timelineWheelDelta(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>, width: number) {
  const x = Number.isFinite(event.deltaX) ? event.deltaX : 0
  const y = Number.isFinite(event.deltaY) ? event.deltaY : 0
  return (Math.abs(x) >= Math.abs(y) ? x : y) * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1)
}

export function magneticSnap(value: number, offsets: number[], boundaries: number[], threshold: number, step: number) {
  let correction = Infinity
  for (const offset of offsets) for (const boundary of boundaries) {
    const distance = boundary - (value + offset)
    if (Math.abs(distance) < Math.abs(correction)) correction = distance
  }
  return Math.abs(correction) <= threshold ? value + correction : roundTo(value, step)
}

export const isValidTimingRange = (
  range: { startMs: number; endMs: number },
  durationMs?: number,
) =>
  Number.isFinite(range.startMs) &&
  Number.isFinite(range.endMs) &&
  range.startMs >= 0 &&
  range.endMs > range.startMs &&
  !(
    durationMs !== undefined &&
    Number.isFinite(durationMs) &&
    durationMs > 0 &&
    range.endMs > durationMs
  )

export const retainValidTimedIds = <T extends {
  id: string
  startMs: number
  endMs: number
}>(
  lines: readonly T[],
  timedIds: ReadonlySet<string>,
  durationMs?: number,
) =>
  new Set(
    lines
      .filter(
        (line) =>
          timedIds.has(line.id) && isValidTimingRange(line, durationMs),
      )
      .map((line) => line.id),
  )

export const findTimingConflictIds = <T extends {
  id: string
  startMs: number
  endMs: number
}>(lines: readonly T[], timedIds: ReadonlySet<string>) => {
  const conflicts = new Set<string>()
  let previous: T | undefined

  lines.forEach((line) => {
    if (!timedIds.has(line.id) || !isValidTimingRange(line)) return
    if (previous && line.startMs < previous.endMs) {
      conflicts.add(line.id)
      return
    }
    previous = line
  })

  return conflicts
}

export const formatClock = (ms: number) => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return `${hours.toString().padStart(2, '0')}:${minutes
    .toString()
    .padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
}

export const formatShortTime = (ms: number) => {
  const safeMs = Math.max(0, Math.round(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const centiseconds = Math.floor((safeMs % 1000) / 10)
  return `${minutes.toString().padStart(2, '0')}:${seconds
    .toString()
    .padStart(2, '0')}.${centiseconds.toString().padStart(2, '0')}`
}

export const formatLrcTime = (ms: number) => {
  const safeMs = Math.max(0, Math.round(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const centiseconds = Math.floor((safeMs % 1000) / 10)
  return `[${minutes.toString().padStart(2, '0')}:${seconds
    .toString()
    .padStart(2, '0')}.${centiseconds.toString().padStart(2, '0')}]`
}

export const formatSrtTime = (ms: number) => {
  const safeMs = Math.max(0, Math.round(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  const milliseconds = safeMs % 1000
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return `${hours.toString().padStart(2, '0')}:${minutes
    .toString()
    .padStart(2, '0')}:${seconds.toString().padStart(2, '0')},${milliseconds
    .toString()
    .padStart(3, '0')}`
}

export const formatAssTime = (ms: number) => {
  const safeMs = Math.max(0, Math.round(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  const centiseconds = Math.floor((safeMs % 1000) / 10)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds
    .toString()
    .padStart(2, '0')}.${centiseconds.toString().padStart(2, '0')}`
}

export const parseTimecode = (value: string) => {
  const raw = value.trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) return Number(raw)

  const normalized = raw.replace(',', '.')
  const colonParts = normalized.split(':')
  if (colonParts.length === 2) {
    const minutes = Number(colonParts[0])
    const seconds = Number(colonParts[1])
    if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
      return Math.max(0, Math.round((minutes * 60 + seconds) * 1000))
    }
  }

  if (colonParts.length === 3) {
    const hours = Number(colonParts[0])
    const minutes = Number(colonParts[1])
    const seconds = Number(colonParts[2])
    if (
      Number.isFinite(hours) &&
      Number.isFinite(minutes) &&
      Number.isFinite(seconds)
    ) {
      return Math.max(
        0,
        Math.round((hours * 3600 + minutes * 60 + seconds) * 1000),
      )
    }
  }

  const seconds = Number(normalized)
  return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : null
}
