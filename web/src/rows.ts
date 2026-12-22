import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type DependencyList } from 'react'

// Tab visits the active row and its controls. Arrows travel the collection
// without changing state or trapping the user in every row's action buttons.
export function useRows(row: string, label: string, changes?: DependencyList) {
  const ref = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLElement | null>(null)
  function stops(line: HTMLElement, enabled: boolean) {
    const tab = enabled ? 0 : -1
    for (const b of line.querySelectorAll<HTMLElement>('button, a[href]')) {
      if (b.tabIndex !== tab || (b.matches(label) && !b.hasAttribute('tabindex'))) b.tabIndex = tab
    }
  }
  useLayoutEffect(() => {
    const group = ref.current
    if (!group) return
    if (!active.current || !group.contains(active.current)) active.current = group.querySelector(row)
    for (const line of group.querySelectorAll<HTMLElement>(row)) stops(line, line === active.current)
  }, changes)
  return {
    ref,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      const line = (e.target as HTMLElement).closest<HTMLElement>(row)
      if (!line || line === active.current) return
      if (active.current) stops(active.current, false)
      stops(line, true)
      active.current = line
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
