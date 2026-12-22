import { useRef } from 'react'
import { uid } from './calendar'

/**
 * New tasks have no revision to protect them from a second submission. Saving
 * the same content again repeats the original request, so a lost reply can't
 * add everything twice. Changed content starts over with new identifiers.
 */
export function useAttempt() {
  const last = useRef<{ key: string; operation: string; ids: string[] } | undefined>(undefined)
  return (...content: unknown[]) => {
    const key = JSON.stringify(content)
    if (last.current?.key !== key) last.current = { key, operation: uid(), ids: [] }
    const { operation, ids } = last.current
    let next = 0
    return { operation, newId: () => (ids[next++] ??= uid()) }
  }
}
export type Attempt = ReturnType<ReturnType<typeof useAttempt>>
