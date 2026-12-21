import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from 'react'

// Tab visits the active row and its controls. Arrows travel the collection
// without changing state or trapping the user in every row's action buttons.
export function useRows(row: string, label: string) {
  const ref = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLElement | null>(null)
  function mark(group: HTMLElement, entry: HTMLElement | null) {
    for (const line of group.querySelectorAll<HTMLElement>(row)) {
      for (const b of line.querySelectorAll<HTMLElement>('button, a[href]')) b.tabIndex = line === entry ? 0 : -1
    }
    active.current = entry
  }
  useLayoutEffect(() => {
    const group = ref.current
    if (group)
      mark(group, active.current && group.contains(active.current) ? active.current : group.querySelector(row))
  })
  return {
    ref,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      const line = (e.target as HTMLElement).closest<HTMLElement>(row)
      if (line) mark(e.currentTarget, line)
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return
      const current = (e.target as HTMLElement).closest<HTMLElement>(row)
      if (!current || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(row))
      const to =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? rows.length - 1
            : rows.indexOf(current) + (e.key === 'ArrowDown' ? 1 : -1)
      e.preventDefault()
      rows[to]?.querySelector<HTMLButtonElement>(label)?.focus()
    },
  }
}
