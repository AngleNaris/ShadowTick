// Keep the existing lyric-order precedence, including imported overlapping lines.
export function playbackLineAt(lines: ReadonlyArray<{ line: { id: string; startMs: number } }>, timeMs: number) {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (timeMs >= lines[index].line.startMs) return lines[index].line.id
  }
  return undefined
}
