import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  CalendarDays,
  ChevronRight,
  Circle,
  CircleCheck,
  Clock3,
  Folder,
  Hash,
  ListTodo,
  Search,
  Sun,
  Users,
} from 'lucide-react'
import { Dialog } from './app/ui'
import { foldText, nameKey } from './catalogNames'
import { usePreferences } from './preferences'
import { useAlarms, useLibrary } from './store'
import {
  iso,
  occurrences,
  planOrder,
  fromISO,
  upcoming,
  upcomingPlans,
  allPlans,
  dateLabel,
  isMissed,
  isRoutine,
  name,
  overdue,
  range,
  today,
  type Item,
  type Plan,
} from './calendar'
import { doneOn, recurring, repeatSummary, skipTo } from './deadlines'
import { isKept, keepAction, useKeptLists } from './keepOnList'
import { tabs, tagNames, todaysEntry, type Destination, type Organize } from './organizer'
import { dayBlockReason } from './reschedule'
import { excludesTag, matches, viewLists, viewSummary } from './viewRules'

type Hit = {
  text: string
  kind: string
  hint: string
  icon: ReactNode
  action: () => void
  keywords?: string
  excluded?: boolean
}
const pageSize = 50
const kinds = ['Go to', 'Commands', 'Views', 'Lists', 'Tags', 'Tasks', 'Calendar', 'Reminders']
function indexHit(hit: Hit) {
  const label = nameKey(hit.text)
  return { hit, label, words: [label, foldText([hit.hint, hit.kind, hit.keywords].join(' '))].join(' ') }
}
function filterWeight({ label, words }: ReturnType<typeof indexHit>, terms: string[]) {
  if (
    !terms.every((t) =>
      t === 'scheduled' || t === 'unscheduled' ? words.split(/\s+/).includes(t) : words.includes(t),
    )
  )
    return 0
  const phrase = terms.join(' ')
  return !phrase
    ? 1
    : label === phrase
      ? 5
      : label.startsWith(phrase)
        ? 4
        : label.includes(phrase)
          ? 3
          : terms.every((t) => label.includes(t))
            ? 2
            : 1
}
function when(d: number) {
  return d === today ? 'Today' : d === today + 1 ? 'Tomorrow' : dateLabel(d)
}
function taskPlan(x: Item, kept: boolean) {
  const next = upcomingPlans(x)
    .filter((p) => !p.finished && (!p.routine || p.day >= today))
    .sort((a, b) => a.day - b.day)[0]
  return !x.plans.length
    ? kept
      ? 'Kept on list'
      : 'Unscheduled'
    : next
      ? when(next.day) + (next.start === null ? ' · Day list' : ' · ' + range(next.start, next.minutes, next.day))
      : x.plans.every((p) => p.finished)
        ? 'Finished'
        : 'No upcoming plan'
}
function highlight(text: string, q: string[]) {
  const parts = q.flatMap((t) => (t ? [t.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')] : []))
  if (!parts.length) return text
  return text
    .split(new RegExp('(' + parts.join('|') + ')', 'gi'))
    .map((part, k) => (k % 2 ? <mark key={k}>{part}</mark> : part))
}
type Popup = 'settings' | 'reminders' | 'access' | 'appearance' | 'shortcuts' | 'fields'
export function Finder({
  o,
  selection,
  checkSuggestion,
  several,
  undo,
  go,
  goToday,
  close,
  create,
  popup,
  showDate,
}: {
  o: Organize
  selection: { id: string; placement?: string; selectable: boolean; planningDay?: number } | null
  checkSuggestion: (i: Item, day: number) => void
  /** Add several tasks to the list or date on screen. */
  several?: () => void
  undo?: () => void
  go: (v: Destination) => void
  goToday: () => void
  close: () => void
  create: () => void
  popup: (v: Popup) => void
  showDate: (day: number) => void
}) {
  const [q, query] = useState('')
  const [cursor, hover] = useState(0)
  const [kind, select] = useState('All')
  const { lists } = useLibrary().catalog
  const excluded = useMemo(() => new Set(lists.filter((l) => l.exclude_from_search).map((l) => l.name)), [lists])
  const [includeExcluded, setIncludeExcluded] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const alarms = useAlarms()
  const keptLists = useKeptLists()
  const { device, settings } = usePreferences()
  const showKeys = device === 'desktop'
  const typed = q.trim()
  const date =
    typed.toLowerCase() === 'tomorrow'
      ? today + 1
      : typed.toLowerCase() === 'yesterday'
        ? today - 1
        : /^\d{4}-\d{2}-\d{2}$/.test(typed)
          ? fromISO(typed)
          : NaN
  const dateText = Number.isFinite(date) ? typed : ''
  // Keep the complete index, including notes and calendar projections, stable
  // across keystrokes, filter switches and keyboard navigation.
  const index = useMemo(() => {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: settings.zone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    const commands: [Popup, string][] = [
      ['settings', 'Settings'],
      ['reminders', 'Reminders and notifications'],
      ['access', 'Devices and agents'],
      ['appearance', 'Appearance and themes'],
      ['shortcuts', 'Keyboard shortcuts'],
      ['fields', 'Customize task editor'],
    ]
    // Keep navigation and focused-row commands available for every list.
    const byId = new Map(o.items.map((i) => [i.id, i]))
    const included = new Set(viewLists(o.active, o.lists))
    const counts = new Map<string, number>()
    for (const i of o.items)
      if (!i.event && !i.done && matches(i, o.active)) counts.set(i.list, (counts.get(i.list) ?? 0) + 1)
    const keywords = (i: Item, placement?: Plan) =>
      [
        i.list,
        i.notes,
        ...i.checklist.map((s) => s.title),
        i.url,
        ...i.tags.map((t) => '#' + t),
        doneOn(i, placement) ? 'done completed' : 'open',
        recurring(i) ? 'repeating ' + repeatSummary(i) : '',
        i.focus ? 'starred' : '',
        isKept(i, keptLists) ? 'kept on list' : '',
        overdue(i) ? 'overdue' : '',
        i.due !== null ? 'due ' + name(i.due) + ' ' + iso(i.due) : '',
      ].join(' ')
    const contextual: Hit[] = []
    function command(text: string, hint: string, action: () => void) {
      contextual.push({ text, hint, action, kind: 'Commands', icon: <ChevronRight /> })
    }
    if (selection) {
      const i = byId.get(selection.id)
      const [planId, at] = selection.placement?.split('@') ?? []
      const raw = i?.plans.find((p) => p.id === planId)
      const p = raw && at ? occurrences(raw, Number(at), Number(at))[0] : raw
      // A sync can detach the selected date while Search is open. Its
      // commands must never fall back to acting on the whole task.
      if (i && (!selection.placement || p?.id === selection.placement)) {
        command(i.event ? 'Edit appointment' : 'Edit task', i.title, () => o.open(i, p))
        if (!i.event) {
          const date = selection.planningDay
          const planningDay = date === undefined ? undefined : Math.max(date, today)
          command('Task actions', i.title, () => o.more(i, { placement: p, planningDay }))
          command(i.checklist.length ? 'Checklist' : 'Add checklist', i.title, () => o.checklist(i))
          command('Move to list', i.title, () => o.more(i, { moveOnly: true }))
          command('Duplicate task', i.title, () => o.duplicate(i))
          if (selection.selectable) command('Select tasks', i.title, () => o.select(i))
          const keep = keepAction(i, keptLists)
          if (keep) command(keep.label, i.title, () => o.save(keep.next, keep.message))
          const done = doneOn(i, p)
          if (date !== undefined) command('Complete task', i.title, () => checkSuggestion(i, date))
          else if (p && isRoutine(p) && !i.done && (p.finished || !done))
            command(done ? 'Reopen Day entry' : 'Complete Day entry', i.title + ' · ' + when(p.day), () =>
              o.complete(i, p),
            )
          else command(done ? 'Reopen task' : 'Complete task', i.title, () => o.complete(i, p))
          if (skipTo(i) !== undefined) command('Skip missed dates', i.title, () => o.skip(i))
          if (i.completions.length) command('Completion history', i.title, () => o.history(i))
          if (!i.done) {
            command('Schedule', i.title, () => o.schedule(i, p, planningDay))
            if (planningDay !== undefined) {
              if (!dayBlockReason({ i, p }, planningDay))
                command((p ? 'Move to ' : 'Add to ') + when(planningDay), i.title, () =>
                  o.offer([{ i, p }], planningDay),
                )
              command('Reschedule…', i.title, () => {
                close()
                o.reschedule({ i, p, planningDay })
              })
            } else {
              const entry = todaysEntry(i)
              if (!entry) command('Add to Today', i.title, () => o.today(i))
              else command('Remove from Today', i.title, () => o.remove(i, entry))
              const candidate =
                p ??
                upcomingPlans(i)
                  .filter((x) => !x.finished && !isRoutine(x))
                  .sort(planOrder)[0]
              if (candidate && !isRoutine(candidate)) command('Defer', i.title, () => o.open(i, candidate))
            }
          }
          if (p && p.start !== null) {
            command('Unschedule', i.title, () =>
              planningDay === undefined ? o.remove(i, p) : o.removeFromRow(i, p),
            )
            command(p.finished ? 'Reopen session' : 'Finish session', i.title, () => o.finish(i, p))
          }
        }
      }
    }
    if (undo) command('Undo', 'Last change', undo)
    const hits: Hit[] = [
      ...contextual,
      ...(Number.isFinite(date)
        ? [
            {
              text: 'Open ' + dateText,
              kind: 'Go to',
              hint: name(date),
              icon: <CalendarDays />,
              action: () => showDate(date),
            },
          ]
        : []),
      ...tabs.map((dest, k) => ({
        text: dest,
        kind: 'Go to',
        hint: ['Browse tasks', 'Day list and agenda', 'Time grid'][k]!,
        icon: [<ListTodo />, <Sun />, <CalendarDays />][k],
        action: () => go(dest),
      })),
      { text: 'Today', kind: 'Go to', hint: 'Day · ' + name(today), icon: <Sun />, action: goToday },
      ...o.views.map((v) => ({
        text: v.name,
        kind: 'Views',
        hint: viewSummary(v),
        icon: <ListTodo />,
        action: () => o.chooseView(v),
      })),
      ...['Unscheduled', 'All tasks'].map((text) => ({
        text,
        kind: 'Views',
        hint: o.active.name,
        icon: <ListTodo />,
        action: () => o.browse(text),
      })),
      ...o.lists.map((l) => ({
        text: l,
        kind: 'Lists',
        hint: included.has(l) ? (counts.get(l) ?? 0) + ' open tasks' : 'Open in Everything',
        icon: <Folder />,
        action: () => o.browse(l),
      })),
      ...tagNames(o.items).map((t) => ({
        text: '#' + t,
        kind: 'Tags',
        hint: excludesTag(o.active, t) ? 'Open in Everything' : 'Filter in ' + o.active.name,
        icon: <Hash />,
        action: () => o.browse('All tasks', t),
      })),
      ...o.items
        .filter((i) => !i.event)
        .map((i) => ({
          text: i.title,
          kind: 'Tasks',
          excluded: excluded.has(i.list),
          hint:
            i.list +
            ' · ' +
            (i.done ? 'Completed' : taskPlan(i, isKept(i, keptLists))) +
            (i.tags.length ? ' · ' + i.tags.map((t) => '#' + t).join(' ') : ''),
          keywords: keywords(i) + (i.plans.length ? ' scheduled' : ' unscheduled'),
          icon: i.done ? <CircleCheck /> : <Circle />,
          action: () => (matches(i, o.active) ? o.browse(i.list, '', i.id) : o.open(i)),
        })),
      ...allPlans(o.items)
        .map(({ i, p }) => ({
          i,
          p: Number.isFinite(date) ? (occurrences(p, date, date)[0] ?? upcoming(p, i)) : upcoming(p, i),
        }))
        .map(({ i, p }) => ({
          text: i.title,
          kind: 'Calendar',
          excluded: excluded.has(i.list),
          hint: [
            i.list,
            when(p.day),
            p.start === null ? 'Day list' : range(p.start, p.minutes, p.day),
            p.repeat,
            isRoutine(p) && doneOn(i, p) && 'Completed',
          ]
            .filter(Boolean)
            .join(' · '),
          keywords:
            keywords(i, p) +
            ' ' +
            name(p.day) +
            ' ' +
            iso(p.day) +
            ' ' +
            ' ' +
            (i.event ? 'appointment meeting' : p.start === null ? 'day list' : 'time block session') +
            (isMissed(i, p) ? ' missed' : ''),
          icon: i.event ? <Users /> : p.start === null ? <Sun /> : <Clock3 />,
          action: () => (matches(i, o.active, p.day) ? o.calendar(i, p) : o.open(i, p)),
        })),
      ...(alarms?.alarms ?? []).flatMap((a) => {
        const i = byId.get(a.item_id)
        return i
          ? [
              {
                text: i.title,
                kind: 'Reminders',
                excluded: excluded.has(i.list),
                hint: a.body + ' · ' + format.format(a.at),
                keywords: keywords(i),
                icon: <Clock3 />,
                action: () => o.open(i),
              },
            ]
          : []
      }),
      ...commands.map(([key, text]) => ({
        text,
        kind: 'Commands',
        hint: 'Open',
        icon: <ChevronRight />,
        action: () => popup(key),
      })),
      {
        text: 'New task',
        kind: 'Commands',
        hint: showKeys ? 'N' : 'Create a task',
        icon: <ListTodo />,
        action: create,
      },
      ...(several
        ? [
            {
              text: 'Add several tasks',
              kind: 'Commands',
              hint: 'One task per line',
              icon: <ListTodo />,
              action: several,
            },
          ]
        : []),
      { text: 'New list', kind: 'Commands', hint: 'Create a list', icon: <Folder />, action: () => o.newList() },
      {
        text: 'Save a view',
        kind: 'Commands',
        hint: 'Create a view',
        icon: <ListTodo />,
        action: () => o.openView(),
      },
    ]
    return hits.map(indexHit)
  }, [
    o,
    selection,
    checkSuggestion,
    settings.zone,
    alarms,
    keptLists,
    excluded,
    showKeys,
    date,
    dateText,
    showDate,
    create,
    several,
    undo,
    go,
    goToday,
    popup,
  ])
  const terms = useMemo(() => nameKey(q).split(/\s+/), [q])
  const rows = useMemo(() => {
    const groups = new Map(kinds.map((k) => [k, [] as { hit: Hit; score: number }[]]))
    for (const entry of index) {
      if (entry.hit.excluded && !includeExcluded) continue
      if (kind !== 'All' && kind !== entry.hit.kind) continue
      const score = filterWeight(entry, terms)
      if (score) groups.get(entry.hit.kind)!.push({ hit: entry.hit, score })
    }
    return [...groups.values()]
      .filter((hits) => hits.length)
      .map((hits) => hits.sort((a, b) => b.score - a.score))
      .sort((a, b) => b[0]!.score - a[0]!.score)
      .flatMap((hits) => hits.map(({ hit }) => ({ hit, count: hits.length })))
  }, [index, kind, terms, includeExcluded])
  // Home, End and the arrows address the full set. Mount one page at a time.
  const active = Math.max(0, Math.min(cursor, rows.length - 1))
  const first = active - (active % pageSize)
  const last = Math.min(first + pageSize, rows.length)
  const sections = new Map<string, { count: number; hits: { hit: Hit; n: number }[] }>()
  for (let n = first; n < last; n++) {
    const { hit, count } = rows[n]!
    if (!sections.has(hit.kind)) sections.set(hit.kind, { count, hits: [] })
    sections.get(hit.kind)!.hits.push({ hit, n })
  }
  function openPage(index: number) {
    input.current?.focus()
    hover(index)
  }
  useEffect(() => {
    input.current?.focus()
  }, [])
  useEffect(() => {
    document.getElementById('result' + active)?.scrollIntoView({ block: 'nearest' })
  }, [active, kind, q, includeExcluded])
  return (
    <Dialog title="Search everywhere" close={close} dismissOnBackdrop>
      <div className="stack finder">
        <label className="filter">
          <Search />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-label="Search everywhere"
            aria-controls="searchHits"
            aria-activedescendant={rows.length ? 'result' + active : undefined}
            value={q}
            placeholder="Tasks, events, #tags, dates and commands"
            onChange={(e) => {
              query(e.target.value)
              hover(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                rows[active]?.hit.action()
              }
              if (rows.length && ['Home', 'End'].includes(e.key)) {
                e.preventDefault()
                hover(e.key === 'Home' ? 0 : rows.length - 1)
              }
              if (rows.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                hover((active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
              }
            }}
          />
        </label>
        <div className="row wrap searchKinds">
          {['All', 'Tasks', 'Lists', 'Calendar', 'Tags', 'Views', 'Reminders', 'Commands'].map((k) => (
            <button
              key={k}
              aria-pressed={k === kind}
              onClick={() => {
                select(k)
                hover(0)
                input.current?.focus()
              }}
            >
              {k}
            </button>
          ))}
        </div>
        {excluded.size > 0 && (
          <label className="check">
            <input
              type="checkbox"
              checked={includeExcluded}
              onChange={(e) => {
                setIncludeExcluded(e.target.checked)
                openPage(0)
              }}
            />
            Include excluded lists
          </label>
        )}
        <div id="searchHits" role="listbox" className="hits">
          {[...sections].map(([k, { count, hits }]) => (
            <section key={k} aria-label={k} role="group">
              <div className="sectionLabel">
                <b>{k}</b>
                <span>{count}</span>
              </div>
              {hits.map(({ hit, n }) => (
                <button
                  tabIndex={-1}
                  id={'result' + n}
                  key={n}
                  role="option"
                  aria-selected={n === active}
                  aria-posinset={n + 1}
                  aria-setsize={rows.length}
                  onPointerMove={(e) => {
                    if (e.pointerType === 'mouse') hover(n)
                  }}
                  onClick={hit.action}
                >
                  {hit.icon}
                  <span className="grow">
                    {highlight(hit.text, terms)}
                    <small>{highlight(hit.hint, terms)}</small>
                  </span>
                  <ChevronRight />
                </button>
              ))}
            </section>
          ))}
          {!rows.length && <p className="quietState muted">No matches. Try a title, list, date or tag.</p>}
        </div>
        {rows.length > pageSize && (
          <div className="row" aria-label="Search pages" role="group">
            <button disabled={!first} onClick={() => openPage(first - pageSize)}>
              Previous
            </button>
            <small role="status" className="grow">
              {first + 1}–{last} of {rows.length}
            </small>
            <button disabled={last >= rows.length} onClick={() => openPage(last)}>
              Next
            </button>
          </div>
        )}
        {showKeys && (
          <small className="keyHints">
            <kbd>↑</kbd> <kbd>↓</kbd> Navigate <kbd>Enter</kbd> Open <kbd>Esc</kbd> Close
          </small>
        )}
      </div>
    </Dialog>
  )
}
