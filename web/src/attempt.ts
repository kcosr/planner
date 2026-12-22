import { useRef } from 'react'
import { uid } from './calendar'
import type { Attempt } from './records'

/**
 * Saving the same content again repeats the original request, so a lost reply
 * can't add or change anything twice. Changed content is a new request.
 */
export function useAttempt() {
  const last = useRef<{ key: string; attempt: Attempt } | undefined>(undefined)
  return (...content: unknown[]): Attempt => {
    const key = JSON.stringify(content)
    if (last.current?.key !== key) last.current = { key, attempt: { operation: uid(), id: uid() } }
    return last.current.attempt
  }
}
