import type { View } from './calendar'
import type { Snapshot } from './records'

export const shortcuts = ['All tasks', 'Unscheduled', 'Starred']
export const builtInViews: View[] = [
  { name: 'Everything', lists: [] },
  { name: 'Focus', lists: [], focus: true },
]

// Compare like the shared rules, including multi-letter folds (Straße / STRASSE).
// Dotless i stays distinct from I under default Unicode case folding.
export function nameKey(name: string) {
  return Array.from(name.trim(), (c) => (c === 'ı' ? c : c.toLowerCase().toUpperCase()))
    .join('')
    .normalize()
}
const reserved = new Set([...shortcuts, ...builtInViews.map((v) => v.name)].map(nameKey))

export function nameIssue(
  kind: 'lists' | 'views',
  name: string,
  catalog?: Pick<Snapshot, 'lists' | 'views'>,
  except?: string,
) {
  const key = nameKey(name)
  if (reserved.has(key)) return 'Planner reserves this name for a built-in view or shortcut.'
  if (catalog?.[kind].some((row) => row.id !== except && nameKey(row.name) === key))
    return kind === 'lists' ? 'A list already has this name.' : 'A saved view already has this name.'
}
