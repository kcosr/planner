import { useLayoutEffect, useRef } from 'react'
import { uid } from './calendar'
import type { Attempt } from './records'

export type Sent = {
  attempt: Attempt
  /** Whether the draft on screen is still the one that was sent. */
  current: () => boolean
}

/**
 * Saving the same content again repeats the original request, so a lost reply
 * can't add or change anything twice. Changed content is a new request.
 * Retry in the error notice can confirm a save after the draft was edited or
 * closed, so pass the choices on screen to tell which draft it belongs to.
 */
export function useAttempt(...draft: unknown[]) {
  const last = useRef<{ key: string; attempt: Attempt } | undefined>(undefined)
  const shown = useRef<string | undefined>(undefined)
  const choices = JSON.stringify(draft)
  useLayoutEffect(() => {
    shown.current = choices
    return () => {
      shown.current = undefined
    }
  }, [choices])
  return (...content: unknown[]): Sent => {
    const key = JSON.stringify(content)
    if (last.current?.key !== key) last.current = { key, attempt: { operation: uid(), id: uid() } }
    return { attempt: last.current.attempt, current: () => shown.current === choices }
  }
}
