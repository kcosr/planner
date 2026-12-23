// A temporary order for browsing Lists. It never writes task positions, so
// manual order is intact when the user returns to it. The order matches the
// sort and descending options of list_tasks.
import { at as dateAt, today, type Item } from './calendar.ts'
import { foldText } from './catalogNames.ts'
import { compareIds } from './records.ts'

export type SortKey = 'due' | 'title' | 'starred' | 'created'
export type Sort = { by: SortKey; descending: boolean }

/** Each choice starts in its most useful direction. */
export const sorts: { by: SortKey; label: string; descending: boolean; directions: [string, string] }[] = [
  { by: 'due', label: 'Due date', descending: false, directions: ['Earliest first', 'Latest first'] },
  { by: 'title', label: 'Title', descending: false, directions: ['A to Z', 'Z to A'] },
  { by: 'starred', label: 'Starred', descending: false, directions: ['Starred first', 'Starred last'] },
  { by: 'created', label: 'Created', descending: true, directions: ['Oldest first', 'Newest first'] },
]
export const sortInfo = (sort: Sort) => sorts.find((s) => s.by === sort.by)!
export const directionLabel = (sort: Sort) => sortInfo(sort).directions[Number(sort.descending)]

const dates = new Map<string, Intl.DateTimeFormat>()
/** The capture date in the owner's zone, with the year once it is not this one. */
export function createdLabel(at: number | null, zone: string) {
  if (at === null) return 'Created date unknown'
  if (!dates.has(zone))
    dates.set(
      zone,
      new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'short', day: 'numeric' }),
    )
  const parts = dates.get(zone)!.formatToParts(at)
  const get = (type: string) => parts.find((p) => p.type === type)!.value
  const year = Number(get('year'))
  return (
    'Created ' + get('month') + ' ' + get('day') + (year === dateAt(today).getUTCFullYear() ? '' : ', ' + year)
  )
}

/** The server compares titles by code point. UTF-16 order differs past U+FFFF. */
function compareText(a: string, b: string) {
  for (let n = 0; n < a.length && n < b.length; n++)
    if (a.charCodeAt(n) !== b.charCodeAt(n)) return a.codePointAt(n)! - b.codePointAt(n)!
  return a.length - b.length
}

/** Rows arrive in manual order and sorting is stable, so ties keep it. */
export function sortTasks(rows: Item[], sort?: Sort) {
  if (!sort) return rows
  const sign = sort.descending ? -1 : 1
  if (sort.by === 'title') {
    const keys = new Map(rows.map((i) => [i.id, foldText(i.title)]))
    return rows
      .slice()
      .sort((a, b) => sign * (compareText(keys.get(a.id)!, keys.get(b.id)!) || compareIds(a.id, b.id)))
  }
  const value = (i: Item) => (sort.by === 'due' ? i.due : sort.by === 'created' ? i.createdAt : Number(!i.focus))
  return rows.slice().sort((a, b) => {
    const x = value(a),
      y = value(b)
    // An unknown date has no place in either direction, so it always comes last.
    if (x === null || y === null) return Number(x === null) - Number(y === null)
    return sign * (x - y)
  })
}
