import { trackPointerDrag } from './pointerDrag'

// Both timelines audition while scrubbing, then restore the prior playback state.
export function beginMediaScrub(event: { pointerId: number; clientX: number }, options: {
  media: HTMLMediaElement | null
  playing: boolean
  position: (clientX: number) => number
  seek: (ms: number, syncState?: boolean) => void
  onPlaying: (playing: boolean) => void
  onFinish: () => void
}) {
  const { media, position, seek, onPlaying, onFinish } = options
  const wasPlaying = media ? !media.paused : options.playing
  const original = media ? media.currentTime * 1000 : position(event.clientX)
  let ended = false
  let last = position(event.clientX)
  seek(last, false)
  if (media) void media.play().then(() => { if (!ended) onPlaying(true) }).catch(() => undefined)
  else onPlaying(true)
  return trackPointerDrag(event.pointerId, move => {
    last = position(move.clientX)
    seek(last, false)
  }, cancelled => {
    ended = true
    seek(cancelled ? original : last)
    if (!wasPlaying) { media?.pause(); onPlaying(false) }
    onFinish()
  })
}
