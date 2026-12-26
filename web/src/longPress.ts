import { useEffect, useRef, type PointerEvent } from 'react'

// Hold long enough to tell a selection from a tap, and stop on any scroll.
const hold = 450
const slop = 10

export function useLongPress() {
  const pressing = useRef<(() => void) | undefined>(undefined)
  const held = useRef(false)
  useEffect(() => () => pressing.current?.(), [])

  function start(e: PointerEvent<HTMLElement>, action?: () => void) {
    pressing.current?.()
    held.current = false
    if (!action || !e.isPrimary || e.button !== 0 || e.pointerType === 'mouse') return
    const { clientX: x, clientY: y } = e
    const listeners = new AbortController()
    const { signal } = listeners
    const stop = () => {
      clearTimeout(timer)
      listeners.abort()
      pressing.current = undefined
    }
    const timer = window.setTimeout(() => {
      stop()
      held.current = true
      action()
    }, hold)
    window.addEventListener(
      'pointermove',
      (m) => {
        if (Math.hypot(m.clientX - x, m.clientY - y) > slop) stop()
      },
      { signal },
    )
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'scroll', 'blur'])
      window.addEventListener(type, stop, { signal, capture: true })
    pressing.current = stop
  }
  return { start, held, pressing }
}
