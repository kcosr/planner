import { useMemo, useRef } from 'react'
import type { Item, View } from './calendar'
import { matches, viewClock } from './viewRules'

/** Items in the active view, following midnight and the end of a session. */
export function useMatching(items: Item[], view: View) {
  const last = useRef<{ items: Item[]; view: View; rows: Item[] } | undefined>(undefined)
  return useMemo(() => {
    const rows = items.filter((i) => matches(i, view))
    const prior = last.current
    // Most minutes change nothing. Returning the same array keeps a drag alive.
    const unchanged =
      prior?.items === items &&
      prior.view === view &&
      prior.rows.length === rows.length &&
      rows.every((i, n) => i === prior.rows[n])
    if (!unchanged) last.current = { items, view, rows }
    return last.current!.rows
  }, [items, view, viewClock(view)])
}
