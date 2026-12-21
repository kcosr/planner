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

// A link shared on its own line can include punctuation that belongs to the
// address. Strip sentence punctuation only from links embedded in prose.
function firstLink(text: string) {
  for (const line of text.split('\n')) {
    const whole = trimUrl(line)
    if (webLink(whole)) return whole
    for (const match of line.matchAll(/https?:\/\/[^\p{White_Space}\p{Cc}<>"“”]+/giu)) {
      let url = match[0].replace(/[.,;:!?'’]+$/, '')
      if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1)
      if (webLink(url)) return url
    }
  }
  return ''
}

// Keep the original wording in notes when a title is shortened or a URL
// occurs inside a sentence. Never load the page to generate a title.
export function sharedFields(subject: string, text: string) {
  const body = trimUrl(text.replace(/\r\n?/g, '\n'))
  const heading = trimUrl(subject.replace(/[\r\n]+/g, ' '))
  const url = firstLink(body) || firstLink(heading)
  const lines = body.split('\n')
  const first = lines.map(trimUrl).find((line) => line && line !== url)
  const source = (heading && heading !== url ? heading : first) ?? ''
  const label =
    (url
      ? source
          .replace(url, '')
          .replace(/\(\s*\)/, '')
          .trim()
      : source) ||
    webLink(url)?.hostname ||
    body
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
