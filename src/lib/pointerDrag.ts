// Coalesce pointer input without dropping the final release position.
export function trackPointerDrag(
  pointerId: number,
  move: (event: PointerEvent) => void,
  finish: (cancelled: boolean) => void,
) {
  let frame = 0
  let stopped = false
  let pending: PointerEvent | undefined
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return
    pending = event
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0
      if (pending) move(pending)
      pending = undefined
    })
  }
  const stop = (cancelled: boolean, event?: PointerEvent) => {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('keydown', onKey)
    if (!cancelled && event) move(event)
    finish(cancelled)
  }
  const onUp = (event: PointerEvent) => {
    if (event.pointerId === pointerId) stop(false, event)
  }
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId === pointerId) cancel()
  }
  const cancel = () => stop(true)
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') cancel()
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  window.addEventListener('blur', cancel)
  window.addEventListener('keydown', onKey)
  return cancel
}
