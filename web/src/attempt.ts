import { useLayoutEffect, useRef } from 'react'
import { uid } from './calendar'
import type { Attempt } from './records'

export type Sent = {
  attempt: Attempt
  /** Whether the draft on screen is still the one that was sent. */
  current: () => boolean
}

/** A save that a form can repeat, and what it sent. */
export type SentEntry = Attempt & {
  content: string
  /** Retry in the error notice, only while the outcome is unknown. */
  retry?: () => void
  /** Whether its task has shown up in the plan. */
  arrived?: boolean
  /** Its draft or its task is gone, so a late reply must not change anything on screen. */
  ended?: boolean
}

/**
 * The request for a form that stays open, where the same content can be added
 * twice on purpose. Pass the last one only while its outcome is unknown.
 */
export function entryAttempt(unconfirmed: SentEntry | undefined, ...sending: unknown[]): SentEntry {
  const content = JSON.stringify(sending)
  return unconfirmed?.content === content ? unconfirmed : { content, operation: uid(), id: uid() }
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
