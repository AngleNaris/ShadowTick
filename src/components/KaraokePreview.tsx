import { memo, useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { LyricLine } from '../types'
import { clamp } from '../lib/time'

// Paint only the playing line at display cadence, without React updates per frame.
export const KaraokePreview = memo(function KaraokePreview({ line, timeMs, playing, rate, mediaRef }: {
  line: LyricLine
  timeMs: number
  playing: boolean
  rate: number
  mediaRef: RefObject<HTMLMediaElement | null>
}) {
  const fills = useRef<(HTMLSpanElement | null)[]>([])
  const clock = useRef({ timeMs, at: performance.now() })
  const paint = useCallback((time: number) => {
    line.words!.forEach((word, index) => {
      const node = fills.current[index]
      if (!node) return
      const progress = clamp((time - line.startMs - word.startMs!) / (word.endMs! - word.startMs!), 0, 1)
      const clip = `inset(0px ${100 - progress * 100}% 0px 0px)`
      if (node.style.clipPath !== clip) node.style.clipPath = clip
    })
  }, [line])
  useLayoutEffect(() => {
    clock.current = { timeMs, at: performance.now() }
    if (!playing) paint(timeMs)
  }, [timeMs, playing, paint])
  useEffect(() => {
    let frame = 0
    if (playing) {
      const tick = () => {
        const media = mediaRef.current
        paint(media?.currentSrc ? media.currentTime * 1000 : clock.current.timeMs + (performance.now() - clock.current.at) * rate)
        frame = requestAnimationFrame(tick)
      }
      tick()
    }
    return () => cancelAnimationFrame(frame)
  }, [paint, playing, rate, mediaRef])
  return <>{line.words!.map((word, index) => <span key={word.id} className="word-sung"><span>{word.text}</span><span ref={node => { fills.current[index] = node }} aria-hidden="true" className="word-sung-fill">{word.text}</span></span>)}</>
})
