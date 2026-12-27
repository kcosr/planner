import type { View } from './calendar'
import type { Snapshot } from './records'

export const shortcuts = ['All tasks', 'Unscheduled', 'Starred']
export const builtInViews: View[] = [
  { name: 'Everything', lists: [] },
  { name: 'Focus', lists: [], focus: true },
]

// Cherokee folds to capitals. The server's Unicode table predates the other
// letters here and leaves them alone. Dotless i always stays distinct from I.
const cherokee = /[\u13a0-\u13fd\uab70-\uabbf]/
const unfolded =
  /[ı\u1c89-\u1cbf\u2c2f\ua7b8-\ua7f5\u{10570}-\u{10595}\u{10d50}-\u{10d65}\u{16e40}-\u{16e5f}\u{16ea0}-\u{16eb8}]/u
/** Fold like the shared rules, including multi-letter folds (Straße / STRASSE). */
export function foldText(text: string) {
  // Latin-1 has no combining marks. Only micro sign and sharp s fold
  // differently from lowercase in this range.
  if (!/[^\x00-\xff]|[µß]/.test(text)) return text.toLowerCase()
  // For mixed text, process ASCII runs together instead of allocating
  // a separate array for every character in every note.
  return text
    .replace(/[A-Z]+|[^\x00-\x7f]/gu, (c) => {
      if (c.charCodeAt(0) < 128) return c.toLowerCase()
      if (unfolded.test(c)) return c
      const upper = c.toLowerCase().toUpperCase()
      // One letter at a time, so a final sigma folds like any other.
      return cherokee.test(c) ? upper : Array.from(upper, (u) => u.toLowerCase()).join('')
    })
    .normalize()
}
export const nameKey = (name: string) => foldText(name.trim())
export const tagName = (text: string) => text.trim().replace(/^#/, '').trim()
export const tagKey = (text: string) => nameKey(tagName(text))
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
