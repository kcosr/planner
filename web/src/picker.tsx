import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Globe2, Search, X } from 'lucide-react'
import { Dialog, IconButton } from './app/ui'
import { nameKey, tagName } from './catalogNames'
import { ListDot } from './listMarker'
import { computePosition, filterPaletteItems, paletteHighlight } from './workbench'
import './picker.css'

const pageSize = 50
const fields = {
  list: { prompt: 'Choose a list', search: 'Find a list', plural: 'lists' },
  task: { prompt: 'Choose a task…', search: 'Search tasks or lists', plural: 'open tasks' },
  tag: { prompt: 'Choose a tag', search: 'Find a tag', plural: 'tags' },
  zone: { prompt: 'Choose a time zone', search: 'Search city or region', plural: 'time zones' },
}

type Kind = keyof typeof fields
type Option = { id: string; label: string; list?: string; excluded?: boolean }
type Field = {
  value?: string
  onChange: (id: string) => void
  disabled?: boolean
  compact?: boolean
  className?: string
  ref?: Ref<HTMLButtonElement>
}
type Props = Field & {
  label: string
  caption?: string
  excludedMessage?: string
  kind: Kind
  options: readonly Option[]
}

export function ListPicker({
  lists,
  label = 'List',
  ...props
}: Field & { lists: readonly { id: string; name: string }[]; label?: string }) {
  return (
    <Picker {...props} label={label} kind="list" options={lists.map(({ id, name }) => ({ id, label: name }))} />
  )
}

function text(kind: Kind, option: Option) {
  if (kind === 'tag') return '#' + option.label
  return option.list ? option.label + ' · ' + option.list : option.label
}

type Opening = { trigger: HTMLButtonElement; seed: string }

export function Picker({ ref, compact, className, caption, disabled, ...props }: Props) {
  const { label, kind, options, value } = props
  const id = useId()
  const [opening, open] = useState<Opening>()
  const current = options.find((o) => o.id === value && !o.excluded)
  const available = options.some((o) => !o.excluded)
  const title = current
    ? text(kind, current)
    : available
      ? fields[kind].prompt
      : 'No available ' + fields[kind].plural
  const locked = disabled || !available
  useEffect(() => {
    if (locked) open(undefined)
  }, [locked])
  function show(trigger: HTMLButtonElement, seed = '') {
    // Some browsers don't focus a clicked button. Dialog restores this focus.
    trigger.focus({ preventScroll: true })
    open({ trigger, seed })
  }
  const button = (
    <button
      type="button"
      className="pickerTrigger"
      id={id}
      ref={ref}
      title={title}
      value={current?.id ?? ''}
      aria-label={label + ' · ' + title}
      aria-describedby={caption ? id + '-caption' : undefined}
      aria-expanded={!!opening && !locked}
      aria-haspopup="dialog"
      disabled={locked}
      onClick={(e) => show(e.currentTarget)}
      onKeyDown={(e) => {
        // A held selection key can reach the trigger again when focus returns.
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
        if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return
        const arrow = e.key === 'ArrowDown' || e.key === 'ArrowUp'
        if (arrow || (e.key.length === 1 && e.key !== ' ')) {
          e.preventDefault()
          show(e.currentTarget, arrow ? '' : e.key)
        }
      }}
    >
      {current && kind === 'list' && <ListDot list={current.label} />}
      <span className={'grow clip' + (current ? '' : ' muted')}>{title}</span>
      <ChevronDown />
    </button>
  )
  return (
    <>
      {compact ? (
        button
      ) : (
        <div className={'pickerField ' + (className ?? '')}>
          <label id={id + '-caption'} htmlFor={id}>
            {caption ?? label}
          </label>
          {button}
        </div>
      )}
      {/* Keep Back on the last open dialog, outside the calling form and label. */}
      {opening &&
        !locked &&
        createPortal(<Choices {...props} {...opening} close={() => open(undefined)} />, document.body)}
    </>
  )
}

// Pick a side from the available space, independent of the filtered row count.
function position(dialog: HTMLDialogElement, trigger: HTMLButtonElement) {
  const view = window.visualViewport
  function place() {
    const rect = trigger.getBoundingClientRect()
    const height = view?.scale === 1 ? view.height : innerHeight
    const offset = view?.scale === 1 ? view.offsetTop : 0
    const above = rect.top - offset - 15
    const below = height + offset - rect.bottom - 15
    const room = Math.max(above, below)
    const sheet = innerWidth <= 620 || room < 220 || rect.top < offset || rect.bottom > offset + height
    dialog.toggleAttribute('data-short', height < 260)
    dialog.toggleAttribute('data-sheet', sheet)
    dialog.style.width = (sheet ? innerWidth : Math.min(innerWidth - 16, Math.max(rect.width, 336))) + 'px'
    dialog.style.maxHeight = (sheet ? height - 12 : Math.min(room, 404)) + 'px'
    const size = { width: dialog.offsetWidth, height: dialog.offsetHeight }
    const point = sheet
      ? { left: 0, top: height - size.height }
      : computePosition(
          { left: rect.left, right: rect.right, top: rect.top - offset, bottom: rect.bottom - offset },
          size,
          below >= 404 || below >= above ? 'bottom-start' : 'top-start',
          { width: innerWidth, height },
        )
    dialog.style.left = point.left + 'px'
    dialog.style.top = offset + point.top + 'px'
  }
  place()
  const observer = new ResizeObserver(place)
  observer.observe(dialog)
  observer.observe(trigger)
  window.addEventListener('resize', place)
  view?.addEventListener('resize', place)
  view?.addEventListener('scroll', place)
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', place)
    view?.removeEventListener('resize', place)
    view?.removeEventListener('scroll', place)
  }
}

function normalize(kind: Kind, value: string) {
  return kind === 'tag' ? tagName(value) : kind === 'zone' ? value.replaceAll('_', ' ') : value
}

function highlight(label: string, query: string) {
  if (!query) return label
  return paletteHighlight(label, query).map((part, i) =>
    part.match ? <mark key={i}>{part.text}</mark> : part.text,
  )
}

function Choices({
  kind,
  options,
  excludedMessage,
  label,
  value,
  onChange,
  trigger,
  seed,
  close,
}: Props & Opening & { close: () => void }) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState(seed)
  const [cursor, move] = useState<string>()
  const terms = normalize(kind, query).trim()
  const keys = useMemo(
    () =>
      options.map((option) => ({
        option,
        label: nameKey(normalize(kind, option.label)),
        keywords: option.list ? [nameKey(option.list)] : undefined,
      })),
    [kind, options],
  )
  const matches = useMemo(() => (terms ? filterPaletteItems(keys, nameKey(terms)) : keys), [keys, terms])
  const rows = useMemo(() => matches.filter(({ option }) => !option.excluded), [matches])
  const preferred = cursor ?? (terms ? undefined : value)
  const index = Math.max(
    0,
    rows.findIndex(({ option }) => option.id === preferred),
  )
  // Like Finder, navigate the whole result set but only mount one page.
  const start = index - (index % pageSize)
  const end = Math.min(start + pageSize, rows.length)
  const paged = rows.length > pageSize
  const count = paged
    ? start + 1 + '–' + end + ' of ' + rows.length
    : rows.length + (rows.length === 1 ? ' result' : ' results')
  const empty = matches.length ? excludedMessage : 'No matching ' + fields[kind].plural + '.'
  const active = rows[index]?.option
  const activeId = active && id + '-' + index
  const browse = !seed && (!!window.PlannerAndroid || matchMedia('(pointer: coarse)').matches)

  useEffect(() => {
    const dialog = input.current!.closest('dialog')!
    const cleanup = position(dialog, trigger)
    const target = browse ? list.current! : input.current!
    target.focus({ preventScroll: true })
    return cleanup
  }, [trigger, browse])
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, query])

  function pageTo(index: number) {
    move(rows[index].option.id)
    const target = browse ? list.current! : input.current!
    target.focus({ preventScroll: true })
  }
  function search(next: string) {
    setQuery(next)
    move(undefined)
  }
  function choose(option: Option) {
    close()
    // Re-selecting even an implicit default must preserve draft and retry identity.
    if (!trigger.disabled && option.id !== value) onChange(option.id)
  }
  function key(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.shiftKey && e.currentTarget === input.current) return
    if (e.key === 'Enter' || (e.currentTarget === list.current && e.key === ' ')) {
      e.preventDefault()
      if (!e.repeat && active) choose(active)
    } else if (active && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? rows.length - 1
            : (index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
      move(rows[next].option.id)
    } else if (e.currentTarget === list.current && e.key.length === 1) {
      e.preventDefault()
      input.current!.focus()
      search(query + e.key)
    }
  }

  return (
    <Dialog title={label} picker close={close} dismissOnBackdrop>
      <div className="filter pickerSearch">
        <Search />
        <input
          ref={input}
          role="combobox"
          aria-label={fields[kind].search}
          aria-controls={id}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          inputMode="search"
          placeholder={fields[kind].search}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={key}
        />
        {query && (
          <IconButton
            label="Clear search"
            onClick={() => {
              search('')
              input.current!.focus()
            }}
          >
            <X />
          </IconButton>
        )}
      </div>
      <div
        ref={(node) => {
          list.current = node
          if (node) node.autofocus = browse
        }}
        role="listbox"
        id={id}
        aria-label={label}
        aria-activedescendant={activeId}
        tabIndex={-1}
        onKeyDown={key}
        className="pickerOptions"
      >
        {rows.slice(start, end).map(({ option }, i) => (
          <div
            id={id + '-' + (start + i)}
            key={option.id}
            role="option"
            aria-posinset={start + i + 1}
            aria-setsize={rows.length}
            aria-label={text(kind, option)}
            aria-selected={option.id === value}
            className={active === option ? 'active' : ''}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(option)}
          >
            {kind === 'list' && <ListDot list={option.label} />}
            {kind === 'zone' && <Globe2 />}
            <span className="grow">
              {kind === 'tag' && '#'}
              {highlight(option.label, terms)}
              {option.list && (
                <small>
                  <ListDot list={option.list} />
                  <span className="grow">{highlight(option.list, terms)}</span>
                </small>
              )}
            </span>
            {option.id === value && <Check />}
          </div>
        ))}
      </div>
      <div className="pickerStatus">
        {paged && (
          <button type="button" disabled={!start} onClick={() => pageTo(start - pageSize)}>
            Previous
          </button>
        )}
        <span role="status">{rows.length ? count : empty}</span>
        {paged ? (
          <button type="button" disabled={end === rows.length} onClick={() => pageTo(end)}>
            Next
          </button>
        ) : (
          rows.length > 0 && (
            <span aria-hidden="true">
              <kbd>↑↓</kbd> Move <kbd>Enter</kbd> Choose <kbd>Esc</kbd> Close
            </span>
          )
        )}
      </div>
    </Dialog>
  )
}
