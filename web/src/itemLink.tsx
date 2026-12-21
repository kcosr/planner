import type { ReactNode } from 'react'
import { Link2 } from 'lucide-react'
import type { Item } from './calendar'

export function webLink(value?: string) {
  const url = value?.trim()
  if (!url || !/^https?:\/\//i.test(url) || /[\s\p{Cc}]/u.test(url)) return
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
