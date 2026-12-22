// Use the same Unicode whitespace as Rust's str::trim and char::is_whitespace.
// JavaScript trim() also removes U+FEFF, which can be part of a URL path.
export function trimUrl(value: string) {
  const space = /\p{White_Space}/u
  let start = 0,
    end = value.length
  while (start < end && space.test(value[start])) start++
  while (end > start && space.test(value[end - 1])) end--
  return value.slice(start, end)
}

export function webLink(url?: string) {
  if (!url || !/^https?:\/\//i.test(url) || /[\p{White_Space}\p{Cc}]/u.test(url)) return
  try {
    return new URL(url)
  } catch {
    return
  }
}

// Only trim punctuation in prose. A URL can have balanced parentheses of
// its own, as in "Read (https://example.test/Mercury_(planet))."
function inlineLink(value: string) {
  let balance = 0
  for (const c of value) {
    if (c === '(') balance++
    if (c === ')') balance--
  }
  let end = value.length
  while (end) {
    const c = value[end - 1]!
    if (c === ')' && balance < 0) balance++
    else if (!/[.,;:!?'’]/.test(c)) break
    end--
  }
  return value.slice(0, end)
}

function firstLink(text: string) {
  for (const line of text.split('\n')) {
    const whole = trimUrl(line)
    if (webLink(whole)) return whole
    for (const match of line.matchAll(/https?:\/\/[^\p{White_Space}\p{Cc}<>"“”]+/giu)) {
      const url = inlineLink(match[0])
      if (webLink(url)) return url
    }
  }
  return ''
}

function titleWithoutLink(line: string, url: string) {
  if (!url || !line.includes(url)) return line
  const label = line
    .replace(url, '')
    .replace(/\(\s*\)/, '')
    .trim()
  // Keep a title's own final period, question mark or exclamation point.
  return label.replace(/(?:^|\s)[–—.,;:!?-]+$|[–—,;:-]$/, '').trimEnd()
}

// Keep the original wording in notes when a title is shortened or a URL
// occurs inside a sentence. Never load the page to generate a title.
export function sharedFields(subject: string, text: string) {
  const body = trimUrl(text.replace(/\r\n?/g, '\n'))
  const heading = trimUrl(subject.replace(/[\r\n]+/g, ' '))
  const url = firstLink(body) || firstLink(heading)
  const lines = body.split('\n')
  const first = lines.map(trimUrl).find((line) => line && !webLink(line))
  const source = heading && !webLink(heading) ? heading : first
  const label = titleWithoutLink(source ?? '', url) || webLink(url)?.hostname || body
  const characters = Array.from(label)
  const title = characters.length > 100 ? characters.slice(0, 99).join('').trimEnd() + '…' : label
  if (url) {
    const at = lines.findIndex((line) => trimUrl(line) === url)
    if (at !== -1) lines.splice(at, 1)
  }
  if (trimUrl(lines[0] ?? '') === title) lines.shift()
  if (heading && heading !== url && heading !== title && !body.includes(heading)) lines.unshift(heading)
  return { title, url, notes: trimUrl(lines.join('\n')) }
}

// Mirrors src/links.rs. Parsing ignores spelling differences such as
// letter case in the host. A different path, query or fragment is another page.
export function sameLink(a?: string, b?: string) {
  const left = webLink(a)
  return !!left && (a === b || left.href === webLink(b)?.href)
}

type Saved = {
  id: string
  revision?: number
  title: string
  url?: string
  notes?: string
  event: boolean
  done: boolean
}

/** Tasks already holding this link. Open tasks come first. Revisions order the
 * rest only roughly, since a phone gives every change in one sync the same one. */
export function linkMatches<T extends Saved>(items: T[], url?: string): T[] {
  if (!webLink(url)) return []
  return items
    .filter((i) => !i.event && !!i.url && sameLink(url, i.url))
    .sort(
      (a, b) => Number(a.done) - Number(b.done) || (b.revision ?? 0) - (a.revision ?? 0) || (a.id < b.id ? -1 : 1),
    )
}

const lines = (value: string) => '\n' + value.trim().replace(/\r\n?/g, '\n') + '\n'

// Offer only what the saved task lacks. A title taken from the website name
// says nothing new, and a repeated share should not repeat the same text.
export function noteFromShare(
  draft: { title: string; url?: string; notes?: string },
  task: { title: string; notes?: string },
) {
  const saved = lines(task.notes ?? '')
  const notes = trimUrl(draft.notes ?? '')
  const title = trimUrl(draft.title)
  const start = title.replace(/…$/, '')
  // A short subject can be part of an unrelated word in the body.
  // Match the whole line, allowing for an inline link or a shortened title.
  const included = notes.split(/\r?\n/).some((line) => {
    const label = titleWithoutLink(trimUrl(line), draft.url ?? '')
    return label === title || (title !== start && label.startsWith(start))
  })
  const known = !start || title === webLink(draft.url)?.hostname || title === trimUrl(task.title) || included
  return [known ? '' : title, notes].filter((text) => text && !saved.includes(lines(text))).join('\n\n')
}

/** Move an unfinished note into a draft. Repeat nothing the draft already says. */
export function joinNote(notes: string, text: string) {
  if (!notes.trim() || lines(text).includes(lines(notes))) return text
  return lines(notes).includes(lines(text)) ? notes : notes.trimEnd() + '\n\n' + text
}
