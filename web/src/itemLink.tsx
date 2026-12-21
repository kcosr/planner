import type { ReactNode } from 'react'
import { Link2 } from 'lucide-react'
import type { Item } from './calendar'

// Use the same Unicode whitespace as Rust's str::trim and char::is_whitespace.
// JavaScript trim() also removes U+FEFF, which can be part of a URL path.
export function trimUrl(value: string) {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
}

export function webLink(url?: string) {
  if (!url || !/^https?:\/\//i.test(url) || /[\p{White_Space}\p{Cc}]/u.test(url)) return
  try {
    return new URL(url)
  } catch {
    return
  }
}

export function ItemLink({ item }: { item: Item }) {
  const link = webLink(item.url)
  if (!link) return null
  return (
    <a
      className="itemLink"
      href={link.href}
      target={window.PlannerAndroid ? '_self' : '_blank'}
      rel="noopener noreferrer"
      aria-label={'Open link for ' + (item.title.trim() || 'this item')}
      title={item.url}
      draggable={false}
    >
      <Link2 aria-hidden="true" />
    </a>
  )
}

export function LinkedTitle({ item, children }: { item: Item; children: ReactNode }) {
  if (!item.url) return children
  return (
    <span className="linkedTitle">
      {children}
      <ItemLink item={item} />
    </span>
  )
}
