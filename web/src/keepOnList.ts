// Tasks kept on their list stay out of Calendar's Unscheduled section and its
// count. They remain in Lists, search and saved views, and can be scheduled.
import { useMemo } from 'react'
import type { Item } from './calendar'
import { useLibrary } from './store'

export function useKeptLists(): ReadonlySet<string> {
  const { lists } = useLibrary().catalog
  return useMemo(() => new Set(lists.filter((l) => l.keep_on_list).map((l) => l.name)), [lists])
}
export const isKept = (i: Item, keptLists: ReadonlySet<string>) =>
  !i.event && (i.keepOnList || keptLists.has(i.list))

/** Only offer the choice where it changes something. A list that keeps every
 * task already covers its own, and planned work is never in Unscheduled. */
export function keepAction(i: Item, keptLists: ReadonlySet<string>) {
  if (i.event || i.done || (!i.keepOnList && (i.plans.length || keptLists.has(i.list)))) return
  const next = { ...i, keepOnList: !i.keepOnList }
  return i.keepOnList
    ? { label: 'Don’t keep on list', next, message: 'No longer kept on list' }
    : { label: 'Keep on list', next, message: 'Kept on list · Not in Unscheduled' }
}
