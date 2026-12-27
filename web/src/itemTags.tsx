import { useLayoutEffect, useRef, type RefObject } from 'react'
import { ChevronUp, Plus, X } from 'lucide-react'
import { tagKey, tagName } from './catalogNames'

type Props = {
  tags: string[]
  labels: Map<string, { name: string }>
  change: (tags: string[]) => void
  search: string | null
  find: (text: string | null) => void
  opener: RefObject<HTMLButtonElement | null>
  stale?: string
}

// A label picked from the catalog is always one tag, even if its name contains
// commas. Keep comma-separated entry for typing or pasting several names.
function additions(text: string, labels: Props['labels'], selected: Set<string>) {
  const values = labels.has(tagKey(text)) ? [text] : text.split(',')
  const result = new Map<string, string>()
  for (const value of values) {
    if (!value.trim()) continue
    const key = tagKey(value)
    const name = tagName(value)
    if (!key || name.startsWith('#')) return
    if (!result.has(key)) result.set(key, labels.get(key)?.name ?? name)
  }
  if (result.size) return [...result].filter(([key]) => !selected.has(key)).map(([, name]) => name)
}

export function ItemTags({ tags, labels, change, search, find, opener, stale }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const open = search !== null
  const selected = new Set(tags.map(tagKey))
  const needle = tagKey(search ?? '')
  // Keep the catalog in place between taps. Selecting a tag changes its
  // button, not the order or width of the choices around it.
  const choices = open
    ? [
        ...tags.filter((t) => !labels.has(tagKey(t))),
        ...[...labels.values()].map((t) => t.name).sort((a, b) => a.localeCompare(b)),
      ].filter((t) => tagKey(t).includes(needle))
    : tags
  const add = additions(search ?? '', labels, selected)
  const exact = labels.has(needle)
  const touch = !!window.PlannerAndroid || window.matchMedia('(pointer: coarse)').matches

  useLayoutEffect(() => {
    if (!open) return
    // Keep the keyboard down when browsing by touch.
    if (!touch) input.current?.focus({ preventScroll: true })
    input.current?.closest('.itemTags')?.scrollIntoView({ block: 'nearest' })
  }, [open, touch])

  function choose(names?: string[]) {
    if (!names) return
    if (names.length) change([...tags, ...names])
    find('')
    if (search && !touch) input.current?.focus({ preventScroll: true })
  }

  function remove(key: string) {
    change(tags.filter((t) => tagKey(t) !== key))
    if (!open || !labels.has(key)) opener.current?.focus({ preventScroll: true })
    if (open) find('')
  }

  return (
    <div className="stack compact itemTags" role="group" aria-label="Tags">
      <div className="row">
        <h3 className="grow">Tags{open && tags.length > 0 && <small> · {tags.length} selected</small>}</h3>
        <button
          type="button"
          className="addRule"
          aria-expanded={open}
          ref={opener}
          onClick={() => find(open ? null : '')}
        >
          {open ? (
            <>
              <ChevronUp /> Hide choices
            </>
          ) : (
            <>
              <Plus /> Add tag
            </>
          )}
        </button>
      </div>
      {stale && <small role="alert">A selected tag changed elsewhere. Remove #{stale} and choose it again.</small>}
      {open && (
        <input
          ref={input}
          type="search"
          aria-label="Find or create a tag"
          placeholder="Find or create a tag"
          autoComplete="off"
          autoCapitalize="none"
          enterKeyHint="enter"
          value={search}
          onChange={(e) => find(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            if (!e.repeat) choose(add)
          }}
        />
      )}
      {(open || tags.length > 0) && (
        <div className="row wrap viewChoices">
          {!!add?.length && !exact && (
            <button
              type="button"
              className="border newTag"
              onClick={() => {
                if (touch) opener.current?.focus({ preventScroll: true })
                choose(add)
              }}
            >
              <Plus />
              {search?.includes(',') ? 'Add ' + add.map((name) => '#' + name).join(', ') : 'Create #' + add[0]}
            </button>
          )}
          {choices.map((tag) => {
            const key = tagKey(tag)
            const active = selected.has(key)
            return (
              <button
                type="button"
                key={key}
                className={active ? 'border ruleTag' : 'border'}
                aria-label={open ? '#' + tag : 'Remove #' + tag}
                aria-pressed={open ? active : undefined}
                onClick={() => (active ? remove(key) : choose([tag]))}
              >
                #{tag}
                {active ? <X /> : <Plus />}
              </button>
            )
          })}
          {open && !choices.length && !search.trim() && <small>Type a new tag name.</small>}
        </div>
      )}
      {open && (
        <small aria-live="polite">
          {!search.trim()
            ? 'Choose a tag or press Enter. Separate multiple names with commas.'
            : !add
              ? 'Enter a tag name or clear the search to save.'
              : !add.length
                ? 'Already selected. Press Enter to clear the search.'
                : 'Choose a tag, press Enter or clear the search to save.'}
        </small>
      )}
    </div>
  )
}
