import { useRows } from './rows'
import { useStore } from './store'
import { useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CalendarMinus,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock3,
  Ellipsis,
  Flag,
  FolderInput,
  GripVertical,
  Hash,
  Inbox,
  Layers,
  NotebookPen,
  Repeat,
  ListTodo,
  Pencil,
  Plus,
  Search,
  Star,
  Sun,
  Timer,
  Users,
  X,
} from 'lucide-react'
import { Dialog, IconButton } from './app/ui'
import {
  at,
  nextMonth,
  plansFor,
  planOrder,
  upcoming,
  matches,
  initialTags,
  viewLists,
  viewSummary,
  type View,
  clock,
  dateLabel,
  firstDate,
  freeTime,
  fromISO,
  iso,
  isMissed,
  item,
  lastDate,
  name,
  now,
  overdue,
  plan,
  range,
  sourceColor,
  time,
  today,
  type Item,
  type Plan,
} from './calendar'
import { Origin, Overlap, RepeatRule } from './editor'
import { Month } from './schedule'
import { Timing, usePreferences } from './preferences'
import { markInsertion, startTaskDrag } from './taskDrag'
import { ChooseTag } from './views'
import './organizer.css'

export type Destination = 'Lists' | 'Day' | 'Calendar'
export const shortcuts = ['All tasks', 'Unscheduled', 'Starred']
export const todaysEntry = (i: Item) => i.plans.find((p) => p.day === today && p.start === null)
export const tagNames = (items: Item[]) => [...new Set(items.flatMap((x) => x.tags))].sort()
export const listMatch = (i: Item, list: string) =>
  !i.event &&
  (list === i.list ||
    list === 'All tasks' ||
    (list === 'Starred' && i.focus) ||
    (list === 'Unscheduled' && !i.plans.length))
export const tabs: Destination[] = ['Lists', 'Day', 'Calendar']
export type Organize = {
  listState: { current: { key: string; query: string; status: string; top: number; task: string } }
  views: View[]
  items: Item[]
  lists: string[]
  selected: string
  tag: string
  highlight: string
  browse: (list: string, tag?: string, id?: string) => void
  newList: (list?: string) => void
  open: (i: Item, p?: Plan) => void
  complete: (i: Item) => void
  capture: (i: Item) => Promise<boolean>
  deleteTask: (i: Item) => void
  openView: (v?: View) => void
  defer: (i: Item, p: Plan | undefined, week: boolean) => void
  save: (i: Item, message: string, show?: Plan) => void
  today: (i: Item) => void
  schedule: (i: Item) => void
  remove: (i: Item, p: Plan) => void
  calendar: (i?: Item, p?: Plan) => void
  order: (rows: Item[], source: Item, target: Item) => void
  move: (i: Item, list: string) => void
  more: (i: Item, rows: Item[], moveOnly?: boolean) => void
  shift: (i: Item, p: Plan, delta: number) => void
  finish: (i: Item, p: Plan) => void
  sidebar: () => void
}
export function Destinations({
  selected,
  choose,
}: {
  selected: Destination
  choose: (dest: Destination) => void
}) {
  return (
    <nav className="destinations" aria-label="Main">
      {tabs.map((d) => (
        <button key={d} aria-current={selected === d ? 'page' : undefined} onClick={() => choose(d)}>
          {d === 'Lists' ? <ListTodo /> : d === 'Day' ? <Sun /> : <CalendarDays />}
          {d}
        </button>
      ))}
    </nav>
  )
}
export function Browser({ o }: { o: Organize }) {
  const [q, set] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const rows = [...ref.current!.querySelectorAll<HTMLButtonElement>('.sourceRow')]
    const focus =
      rows.find((el) => el === document.activeElement) ??
      rows.find((el) => el.getAttribute('aria-current') === 'page') ??
      rows[0]
    rows.forEach((el) => (el.tabIndex = el === focus ? 0 : -1))
  })
  const lists = o.lists.filter((l) => l.toLowerCase().includes(q.toLowerCase()))
  const tags = tagNames(o.items.filter((i) => !i.event))
  function row(l: string, icon: ReactNode, src = false) {
    const count = o.items.filter((x) => listMatch(x, l) && !x.done).length
    return (
      <button
        key={l}
        className="sourceRow"
        aria-label={l}
        aria-current={o.selected === l && !o.tag ? 'page' : undefined}
        onClick={() => o.browse(l)}
        title={l + ' · ' + count + ' open tasks'}
        onDragOver={(e) => {
          if (src && e.dataTransfer.types.includes('application/x-planner-task')) {
            e.preventDefault()
            e.currentTarget.classList.add('dropList')
          }
        }}
        onDragLeave={(e) => e.currentTarget.classList.remove('dropList')}
        onDrop={(e) => {
          e.currentTarget.classList.remove('dropList')
          const i = o.items.find((x) => x.id === e.dataTransfer.getData('application/x-planner-task'))
          if (i && src) {
            e.preventDefault()
            o.move(i, l)
          }
        }}
      >
        {icon}
        <span className="grow clip">{l}</span>
        <span className="count">{count}</span>
      </button>
    )
  }
  return (
    <div
      className="browserPane"
      ref={ref}
      onKeyDown={(e) => {
        const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.sourceRow')
        if (!b || e.altKey || e.ctrlKey || e.metaKey) return
        const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.sourceRow')]
        const key = e.key
        const index = rows.indexOf(b)
        const target =
          key === 'Home'
            ? 0
            : key === 'End'
              ? rows.length - 1
              : key === 'ArrowUp'
                ? index - 1
                : key === 'ArrowDown'
                  ? index + 1
                  : null
        if (target == null) return
        e.preventDefault()
        const row = rows[target]
        if (!row) return
        rows.forEach((el) => (el.tabIndex = el === row ? 0 : -1))
        row.focus()
      }}
    >
      <div className="quick overview">{shortcuts.map((s, n) => row(s, [<Layers />, <Inbox />, <Star />][n]))}</div>
      <div className="quick">
        <div className="sectionLabel">
          <b>My lists</b>
          <IconButton label="New list" onClick={() => o.newList()}>
            <Plus />
          </IconButton>
        </div>
        <label className="filter">
          <Search />
          <input
            aria-label="Find a list"
            placeholder="Find a list"
            value={q}
            onChange={(e) => set(e.target.value)}
          />
          {q && (
            <IconButton label="Clear list filter" onClick={() => set('')}>
              <X />
            </IconButton>
          )}
        </label>
        {lists.map((l) => row(l, <i className={'dot ' + sourceColor(l)} />, true))}
        {!lists.length && <small>No matching lists</small>}
        <button className="subtle" onClick={() => o.newList()}>
          <Plus />
          Create list
        </button>
      </div>
      <div className="quick contextShelf">
        <div className="sectionLabel">
          <b>Saved views</b>
          <IconButton label="Save a view" onClick={() => o.openView()}>
            <Plus />
          </IconButton>
        </div>
        {o.views
          .filter((x) => !o.lists.includes(x.name) && !['Everything', 'Focus'].includes(x.name))
          .map((x) => (
            <button
              key={x.name}
              className="sourceRow"
              aria-current={o.selected === x.name ? 'page' : undefined}
              title={viewSummary(x)}
              onClick={() => o.browse(x.name)}
            >
              <Layers />
              <span className="grow clip">{x.name}</span>
              <span className="count">{o.items.filter((i) => !i.event && !i.done && matches(i, x)).length}</span>
            </button>
          ))}
      </div>
      <div className="quick tagShelf">
        <div className="sectionLabel">
          <b>Tags</b>
        </div>
        {tags.map((t) => (
          <button key={t} aria-current={o.tag === t ? 'page' : undefined} onClick={() => o.browse('All tasks', t)}>
            <Hash />
            <span className="grow clip">{t}</span>
            <span className="count">
              {o.items.filter((i) => !i.event && !i.done && i.tags.includes(t)).length}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
function CheckTask({ o, i }: { o: Organize; i: Item }) {
  return (
    <IconButton
      label={(i.done ? 'Reopen ' : 'Complete ') + i.title}
      className="icon doTask"
      onClick={() => o.complete(i)}
    >
      {i.done ? <CheckCircle2 /> : <Circle />}
    </IconButton>
  )
}
function RowAction({
  action,
  task,
  icon,
  onClick,
}: {
  action: string
  task: Item
  icon: ReactNode
  onClick: () => void
}) {
  return (
    <IconButton label={action + ' · ' + task.title} onClick={onClick}>
      {icon}
      <span>{action}</span>
    </IconButton>
  )
}
function Source({ o, i }: { o: Organize; i: Item }) {
  return (
    <button
      className="sourceLink"
      title={'Find in ' + i.list}
      aria-label={'Show ' + i.title + ' in ' + i.list}
      onClick={() => o.browse(i.list, '', i.id)}
    >
      <Origin list={i.list} />
    </button>
  )
}
function Placements({ o, i }: { o: Organize; i: Item }) {
  const entries = i.plans.map(upcoming).sort((x, y) => x.day - y.day || (x.start ?? -1) - (y.start ?? -1))
  return (
    <div className="placements">
      {!entries.length && <span className="idle">Unscheduled</span>}
      {entries.map((p) => {
        const daily = p.start === null
        const date = p.day === today ? 'Today' : dateLabel(p.day)
        const text = daily ? date : date + ' · ' + time(p.start!)
        return (
          <span
            key={p.id}
            className={'placement ' + (daily ? 'dayBadge' : 'timedBadge') + (p.finished ? ' wasDone' : '')}
          >
            <button title={'Show ' + name(p.day) + ' on calendar'} onClick={() => o.calendar(i, p)}>
              {daily ? <Sun /> : p.repeat ? <Repeat /> : <Clock3 />}
              {text}
            </button>
            <IconButton
              label={
                (daily ? (p.day === today ? 'Remove from Today' : 'Remove from ' + date) : 'Unschedule ' + text) +
                ' · ' +
                i.title
              }
              onClick={() => o.remove(i, p)}
            >
              <X />
            </IconButton>
          </span>
        )
      })}
    </div>
  )
}
function ListItem({ i, o, rows }: { i: Item; o: Organize; rows: Item[] }) {
  const nowEntry = todaysEntry(i)
  const ref = useRef<HTMLDivElement>(null)
  const active = i.id === o.highlight
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <div
      ref={ref}
      className={'library-row listTask' + (i.done ? ' checked' : '') + (active ? ' linked' : '')}
      data-task={i.id}
      data-source={i.list}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-planner-task')) {
          e.preventDefault()
          const source = e.currentTarget.parentElement?.querySelector('[data-native-drag]')
          if (source) markInsertion(source, e.currentTarget)
        }
      }}
      onDragLeave={(e) => e.currentTarget.removeAttribute('data-insert')}
      onDrop={(e) => {
        e.preventDefault()
        e.currentTarget.removeAttribute('data-insert')
        const x = rows.find((x) => x.id === e.dataTransfer.getData('application/x-planner-task'))
        if (x && x !== i && o.lists.includes(o.selected)) o.order(rows, x, i)
      }}
    >
      <div className="taskInfo">
        <span
          className="reorder"
          title="Drag to reorder or move to another list"
          draggable={o.lists.includes(o.selected)}
          onDragStart={(e) => {
            ref.current!.dataset.nativeDrag = ''
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('application/x-planner-task', i.id)
            e.dataTransfer.setDragImage(ref.current!, 16, 24)
          }}
          onDragEnd={() => ref.current?.removeAttribute('data-native-drag')}
        >
          <GripVertical />
        </span>
        <CheckTask o={o} i={i} />
      </div>
      <div className="taskBody">
        <div className="taskSummary">
          <button className="listTitle" onClick={() => o.open(i)}>
            {i.title}
            {i.focus && <Star className="star" fill="currentColor" />}
          </button>
          <div className="itemMeta">
            {i.notes && (
              <button className="noteIcon" aria-label={'Notes for ' + i.title} onClick={() => o.open(i)}>
                <NotebookPen />
              </button>
            )}
            {o.selected !== i.list && <Source o={o} i={i} />}
            {i.tags.map((t) => (
              <button
                key={t}
                className="tagLink"
                title={'Filter all lists by #' + t}
                onClick={() => o.browse('All tasks', t)}
              >
                #{t}
              </button>
            ))}
            {i.due !== null && (
              <span className={'dueText' + (overdue(i) ? ' overdue' : '')}>
                <Flag />
                Due {dateLabel(i.due)}
              </span>
            )}
          </div>
        </div>
        <Placements o={o} i={i} />
      </div>
      <div className="rowTools">
        {!i.done && !nowEntry && (
          <RowAction action="Add to Today" task={i} icon={<Sun />} onClick={() => o.today(i)} />
        )}
        {!i.done && (
          <RowAction action="Schedule" task={i} icon={<CalendarClock />} onClick={() => o.schedule(i)} />
        )}
        <IconButton label={'Actions for ' + i.title} onClick={() => o.more(i, rows)}>
          <Ellipsis />
        </IconButton>
      </div>
    </div>
  )
}
export function TaskLists({ o }: { o: Organize }) {
  const viewKey = JSON.stringify([o.selected, o.tag])
  const previous = o.listState.current
  const returning = previous.key === viewKey
  const scroll = useRef<HTMLDivElement>(null)
  const [q, search] = useState(returning ? previous.query : '')
  const [status, filter] = useState(returning ? previous.status : 'Open')
  useLayoutEffect(() => {
    const s = o.listState.current
    if (s.key === viewKey) {
      scroll.current!.scrollTop = s.top
      const row = Array.from(scroll.current!.querySelectorAll<HTMLElement>('[data-task]')).find(
        (el) => el.dataset.task === s.task,
      )
      row?.querySelector<HTMLElement>('.listTitle')?.focus({ preventScroll: true })
    } else {
      o.listState.current = { key: viewKey, query: '', status: 'Open', top: 0, task: '' }
    }
  }, [])
  useLayoutEffect(() => {
    o.listState.current.status = status
    o.listState.current.query = q
  }, [q, status])
  const [text, set] = useState('')
  const named = o.lists.includes(o.selected)
  const context = o.views.find((v) => v.name === o.selected)
  const sources = viewLists(context, o.lists)
  const [preferred, assign] = useState('')
  const list = sources.includes(preferred) ? preferred : sources[0]
  const [choosing, choose] = useState(false)
  const { settings } = usePreferences()
  const [submitting, post] = useState(false)
  const rows = o.items.filter(
    (x) =>
      (context ? !x.event && matches(x, context) : listMatch(x, o.selected)) && (!o.tag || x.tags.includes(o.tag)),
  )
  const active = rows.filter((x) => !x.done)
  const filtered = rows.filter(
    (x) =>
      (status === 'All' || (status === 'Done') === x.done) &&
      [x.title, x.notes, x.list, ...x.tags.map((t) => '#' + t)]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase().trim()),
  )
  const region = useRef<HTMLDivElement>(null)
  const cancelDrag = useRef<(() => void) | undefined>(undefined)
  // A live update or a filter change can replace the rows under a finger.
  useLayoutEffect(() => {
    return () => {
      cancelDrag.current?.()
      cancelDrag.current = undefined
    }
  }, [o.items, status, q])
  const roving = useRef('')
  const recover = useRef<number | null>(null)
  useLayoutEffect(() => {
    const all = Array.from(region.current!.querySelectorAll<HTMLButtonElement>('.listTitle'))
    function focusable(n: number) {
      for (const b of region.current!.querySelectorAll('button')) b.tabIndex = -1
      if (all[n]) all[n].tabIndex = 0
    }
    const index = all.findIndex((x) => x.closest<HTMLElement>('[data-task]')?.dataset.task === roving.current)
    const fallback = Math.max(0, Math.min(all.length - 1, recover.current ?? 0))
    focusable(index < 0 ? fallback : index)
    if (recover.current !== null && index < 0) {
      if (all[fallback]) all[fallback].focus()
      else document.querySelector<HTMLElement>('.entryInput input')?.focus()
    }
    if (index < 0 || document.activeElement?.closest('[data-task]')?.getAttribute('data-task') !== roving.current)
      recover.current = null
  })
  const highlighted = o.items.find((i) => i.id === o.highlight)
  useEffect(() => {
    if (highlighted?.done) filter('All')
  }, [o.highlight])
  async function create(choice?: string) {
    if (!text.trim() || submitting || !list) return
    if (!choice && context?.tagsAny && context.tagsAny.length > 1) return choose(true)
    choose(false)
    const x = item(text.trim(), list, [], {
      tags: initialTags(context, choice || o.tag),
      focus: !!context?.focus || o.selected === 'Starred',
    })
    post(true)
    const ok = await o.capture(x)
    post(false)
    if (ok) {
      set((current) => (current === text ? '' : current))
      search('')
      filter('Open')
      scroll.current?.querySelector<HTMLInputElement>('.entryInput input')?.focus()
    }
  }
  return (
    <div
      className="scroll catalog"
      ref={scroll}
      onScroll={(e) => {
        o.listState.current.top = e.currentTarget.scrollTop
      }}
    >
      <div className="pageBody">
        <div className="row catalogHead">
          <div className="grow">
            <h1>
              {o.tag ? (
                <>
                  <Hash />
                  {o.tag}
                </>
              ) : named ? (
                <>
                  <i className={'dot ' + sourceColor(o.selected)} />
                  {o.selected}
                </>
              ) : (
                o.selected
              )}
            </h1>
            <small>
              {o.tag ? 'Across all lists · ' : ''}
              {active.length} open · {active.filter((x) => !x.plans.length).length} unscheduled
            </small>
          </div>
          {o.tag ? (
            <button className="border" onClick={() => o.browse('All tasks')}>
              <X />
              Clear tag
            </button>
          ) : named ? (
            <IconButton label="Rename list" onClick={() => o.newList(o.selected)}>
              <Pencil />
            </IconButton>
          ) : context && !['Everything', 'Focus'].includes(context.name) ? (
            <IconButton label="Edit view" onClick={() => o.openView(context)}>
              <Pencil />
            </IconButton>
          ) : null}
          <button className="border mobileLists" onClick={o.sidebar}>
            Browse <ChevronDown />
          </button>
        </div>
        {choosing && context?.tagsAny && (
          <ChooseTag choices={context.tagsAny} close={() => choose(false)} choose={create} />
        )}
        {!sources.length ? (
          <p>This view excludes every list. Edit the view or create a list to add tasks.</p>
        ) : (
          <form
            className="entryInput"
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <Plus />
            <input
              aria-label="New task"
              value={text}
              onChange={(e) => set(e.target.value)}
              placeholder={named ? 'Add a task to ' + o.selected : 'Add a task'}
            />
            {!named && (
              <select value={list} onChange={(e) => assign(e.target.value)} aria-label="Save in list">
                {sources.map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            )}
            <button type="submit" disabled={!text.trim() || submitting}>
              Add
            </button>
          </form>
        )}
        <div className="row taskFilters">
          <div className="segment">
            {['Open', 'Done', 'All'].map((s) => (
              <button key={s} aria-pressed={s === status} onClick={() => filter(s)}>
                {s}
              </button>
            ))}
          </div>
          <span className="grow" />
          <label className="filter">
            <Search />
            <input
              type="search"
              aria-label="Filter tasks"
              placeholder="Filter tasks"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
        </div>
        <div className="listCols">
          <span />
          <span>Task</span>
          <span>Plan</span>
        </div>
        <div
          className={'entries' + (named ? '' : ' combined')}
          ref={region}
          onPointerDown={(e) => {
            if (!named || !e.isPrimary || e.pointerType === 'mouse' || e.button !== 0) return
            cancelDrag.current?.()
            cancelDrag.current = startTaskDrag(e, filtered, o.order)
          }}
          onClickCapture={(e) => {
            const el = (e.target as HTMLElement).closest<HTMLElement>('[data-task]')
            if (el && (e.target as HTMLElement).closest('.doTask'))
              recover.current = filtered.findIndex((x) => x.id === el.dataset.task)
          }}
          onFocus={(e) => {
            const row = e.target.closest<HTMLElement>('[data-task]')
            if (!row) return
            roving.current = row.dataset.task!
            o.listState.current.task = roving.current
            for (const b of e.currentTarget.querySelectorAll<HTMLButtonElement>('.listTitle'))
              b.tabIndex = row.contains(b) ? 0 : -1
          }}
          onKeyDown={(e) => {
            const key = e.key.toLowerCase()
            const index = filtered.findIndex(
              (x) => x.id === (e.target as HTMLElement).closest<HTMLElement>('[data-task]')?.dataset.task,
            )
            const i = filtered[index]
            if (!i || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
            const arrow = key === 'arrowup' ? -1 : key === 'arrowdown' ? 1 : 0
            if (arrow || key === 'home' || key === 'end') {
              e.preventDefault()
              const next = arrow ? index + arrow : key === 'home' ? 0 : filtered.length - 1
              if (!filtered[next]) return
              if (e.altKey) {
                if (named) o.order(filtered, i, filtered[next])
              } else e.currentTarget.querySelectorAll<HTMLButtonElement>('.listTitle')[next]?.focus()
              return
            }
            if (e.altKey) return
            if (!settings.singleKeys && key.length === 1 && key !== ' ') return
            if (![' ', 's', 't', '.', 'm', 'd', 'contextmenu'].includes(key) && !(e.shiftKey && key === 'f10'))
              return
            if (key === ' ' && !(e.target as HTMLElement).matches('.listTitle')) return
            e.preventDefault()
            if (e.repeat) return
            recover.current = index
            if (key === ' ') o.complete(i)
            else if (key === 's') {
              if (!i.done) o.schedule(i)
            } else if (key === 't') {
              if (!i.done && !todaysEntry(i)) o.today(i)
            } else if (key === 'd' && !i.done) {
              const p = i.plans
                .filter((p) => !p.finished)
                .map(upcoming)
                .sort((a, b) => a.day - b.day)[0]
              if (p) o.open(i, p)
              else o.more(i, filtered)
            } else o.more(i, filtered, key === 'm')
          }}
        >
          {filtered.map((i) => (
            <ListItem key={i.id} i={i} o={o} rows={filtered} />
          ))}
          {!filtered.length && (
            <div className="quietState">
              <ListTodo />
              <h3>{q ? 'No matching tasks' : status === 'Done' ? 'No completed tasks' : 'No tasks here yet'}</h3>
              <small>
                {q ? 'Try a different title, list or tag.' : 'Add a task above, with no date required.'}
              </small>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function DayPicker({ date, choose }: { date: number; choose: (day: number) => void }) {
  const [month, showMonth] = useState<number | null>(null)
  const full = name(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const dateText =
    at(date).getUTCFullYear() === at(today).getUTCFullYear()
      ? name(date)
      : name(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  function select(d: number) {
    showMonth(null)
    choose(d)
  }
  return (
    <>
      <div className="row dayStepper">
        <IconButton label="Previous day" disabled={date === firstDate} onClick={() => choose(date - 1)}>
          <ChevronLeft />
        </IconButton>
        <h1 aria-live="polite">
          <button aria-label={'Choose date · ' + full} aria-haspopup="dialog" onClick={() => showMonth(date)}>
            {dateText} <ChevronDown />
          </button>
        </h1>
        <IconButton label="Next day" disabled={date === lastDate} onClick={() => choose(date + 1)}>
          <ChevronRight />
        </IconButton>
        <button
          className="border"
          aria-label="Jump to today"
          aria-current={date === today ? 'date' : undefined}
          onClick={() => choose(today)}
        >
          Today
        </button>
      </div>
      {month !== null && (
        <Dialog title="Choose date" close={() => showMonth(null)}>
          <div className="stack dayPicker">
            <Month selected={date} month={month} step={(n) => showMonth(nextMonth(month, n))} go={select} />
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                select(fromISO(String(new FormData(e.currentTarget).get('date'))))
              }}
            >
              <input
                key={month}
                className="grow"
                type="date"
                name="date"
                aria-label="Go to date"
                min={iso(firstDate)}
                max={iso(lastDate)}
                defaultValue={iso(month)}
                required
              />
              <button className="primary" type="submit">
                Go
              </button>
            </form>
          </div>
        </Dialog>
      )}
    </>
  )
}

export function DayAgenda({
  o,
  date,
  chooseDay,
  context,
  filter,
  add,
  pick,
  attention,
}: {
  o: Organize
  date: number
  chooseDay: (date: number) => void
  context: string
  filter: (v: string) => void
  add: () => void
  pick: () => void
  attention: ReactNode
}) {
  const entries = useRows('.agendaTask', '.listTitle')
  const agenda = useRows('.agendaRow', '.agendaTitle')
  const {
    settings: { singleKeys },
  } = usePreferences()
  const all = plansFor(o.items, date, date)
  const label = date === today ? 'Today' : name(date)
  const keyFor = (i: Item, p: Plan) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.altKey) {
      if (p.start === null && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        if (!e.repeat) o.shift(i, p, e.key === 'ArrowUp' ? -1 : 1)
      }
      return
    }
    const key = e.key.toLowerCase()
    if (!singleKeys && key.length === 1 && key !== ' ') return
    if (!['s', 'd', 'm', 't', '.', ' ', 'contextmenu'].includes(key) && !(e.shiftKey && key === 'f10')) return
    e.preventDefault()
    if (e.repeat) return
    if (i.event) o.open(i, p)
    else if (key === ' ') p.start === null ? o.complete(i) : o.finish(i, p)
    else if (key === 's' && p.start === null && !i.done) o.schedule(i)
    else if (key === 's' || key === 'd') o.open(i, p)
    else if (key === 't') {
      if (!i.done && !todaysEntry(i)) o.today(i)
    } else o.more(i, [], key === 'm')
  }
  const daily = all
    .filter((x) => x.p.start === null)
    .sort((a, b) => Number(a.i.done) - Number(b.i.done) || planOrder(a.p, b.p))
  const blocks = all.filter((x) => x.p.start !== null).sort((a, b) => planOrder(a.p, b.p))
  return (
    <div className="scroll catalog">
      <div className="pageBody dayPage">
        <div className="row wrap catalogHead">
          <DayPicker date={date} choose={chooseDay} />
          <div className="row wrap dayTools">
            <select
              className="dayScope"
              aria-label="Day view"
              value={context}
              onChange={(e) => filter(e.target.value)}
            >
              {o.views.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name === 'Everything' ? 'All lists' : v.name}
                </option>
              ))}
            </select>
            {attention}
          </div>
        </div>
        <div className="dayLayout">
          <div {...entries}>
            <header className="row groupTitle">
              <ListTodo />
              <h2>Day list</h2>
              <span className="count grow">{daily.filter((x) => !x.i.done).length} open</span>
              <IconButton label={'Add task to ' + label} onClick={add}>
                <Plus />
              </IconButton>
            </header>
            {daily.map(({ i, p }) => (
              <div
                key={p.id}
                data-owner={i.id}
                data-placement={p.id}
                data-day-entry={i.id}
                data-source={i.list}
                className={'agendaTask ' + (i.done ? 'checked' : '')}
              >
                <CheckTask o={o} i={i} />
                <div className="agendaSummary">
                  <button className="listTitle" onKeyDown={keyFor(i, p)} onClick={() => o.open(i, p)}>
                    {i.title}
                  </button>
                  <div className="itemMeta">
                    <Source o={o} i={i} />
                    {p.alert && (
                      <span className="dueText">
                        <Bell />
                        {time(+p.alert.split(':')[0]! * 60 + +p.alert.split(':')[1]!)}
                      </span>
                    )}
                    {i.due !== null && (
                      <span className={'dueText' + (overdue(i) ? ' overdue' : '')}>
                        <Flag />
                        Due {dateLabel(i.due)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="rowTools">
                  {!i.done && (
                    <RowAction action="Schedule" task={i} icon={<CalendarClock />} onClick={() => o.schedule(i)} />
                  )}
                  <RowAction
                    action={'Remove from ' + label}
                    task={i}
                    icon={<X />}
                    onClick={() => o.remove(i, p)}
                  />
                </div>
              </div>
            ))}
            {!daily.length && <p className="muted quietState">Nothing on the Day list yet.</p>}
            <button className="goToList" onClick={pick}>
              <Plus />
              Pick tasks from Lists
            </button>
          </div>
          <div {...agenda}>
            <header className="row groupTitle">
              <Clock3 />
              <h2 className="grow">On the calendar</h2>
              <button onClick={() => o.calendar()}>
                Calendar
                <ArrowRight />
              </button>
            </header>
            {blocks.map(({ i, p }) => (
              <div
                key={p.id}
                data-owner={i.id}
                data-placement={p.id}
                data-appointment={p.id}
                className={'agendaRow ' + (isMissed(i, p) ? 'over' : i.event ? 'appt' : 'work')}
              >
                <button className="agendaTitle" onKeyDown={keyFor(i, p)} onClick={() => o.open(i, p)}>
                  {i.event ? <Users /> : <Timer />}
                  <span className="grow">{i.title}</span>
                </button>
                <div className="itemMeta">
                  <small>
                    {range(p.start!, p.minutes)}
                    {isMissed(i, p) ? ' · Missed' : ''}
                  </small>
                  {i.event ? <Origin list={i.list} /> : <Source o={o} i={i} />}
                  <span className="grow" />
                  {!i.event && <button onClick={() => o.remove(i, p)}>Unschedule</button>}
                  <IconButton label={'Show ' + i.title + ' on calendar'} onClick={() => o.calendar(i, p)}>
                    <ChevronRight />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
export function ListDialog({
  usedIn,
  remove,
  order,
  atStart,
  atEnd,
  previous,
  blocked,
  save,
  close,
}: {
  previous?: string
  usedIn: string[]
  remove?: () => void
  order?: (offset: number) => void
  atStart: boolean
  atEnd: boolean
  blocked: string[]
  save: (v: string) => void
  close: () => void
}) {
  const { busy } = useStore()
  const [value, set] = useState(previous ?? '')
  const has = blocked.some((t) => t.toLowerCase() === value.trim().toLowerCase() && t !== previous)
  return (
    <Dialog title={previous ? 'Rename list' : 'New list'} close={close}>
      <form
        inert={busy}
        aria-busy={busy}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (!has && value.trim()) save(value.trim())
        }}
      >
        <label>
          List name
          <input autoFocus placeholder="Ideas" value={value} onChange={(e) => set(e.target.value)} />
        </label>
        {has && <small>Choose a different name.</small>}
        {previous && (
          <>
            {order && (
              <div className="fields">
                <button
                  className="border"
                  type="button"
                  disabled={atStart || value !== previous}
                  onClick={() => order(-1)}
                >
                  <ArrowUp />
                  Move up
                </button>
                <button
                  className="border"
                  type="button"
                  disabled={atEnd || value !== previous}
                  onClick={() => order(1)}
                >
                  <ArrowDown />
                  Move down
                </button>
              </div>
            )}
            {remove ? (
              <button type="button" className="danger" onClick={remove}>
                Delete list
              </button>
            ) : (
              <small>
                {usedIn.length
                  ? 'Before deleting this list, remove it from these saved views — ' + usedIn.join(', ') + '.'
                  : 'Keep at least one list. To delete a list, move its tasks and events first.'}
              </small>
            )}
          </>
        )}
        <div className="actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!value.trim() || has}>
            {previous ? 'Rename' : 'Create list'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function Scheduler({
  i,
  initialDay,
  items,
  save,
  close,
}: {
  i: Item
  initialDay: number
  items: Item[]
  save: (p: Plan) => void
  close: () => void
}) {
  const { busy } = useStore()
  const [d, day] = useState(initialDay)
  const [duration, length] = useState(30)
  const [t, start] = useState(
    () =>
      freeTime(items, initialDay, 30) ??
      (initialDay === today ? Math.min(1410, Math.ceil((now + 1) / 15) * 15) : 540),
  )
  const { settings } = usePreferences()
  const [entry, setEntry] = useState(() => plan(initialDay, t, 30))
  const slot = { ...entry, day: d, start: t, minutes: duration }
  const invalid = t + duration > 1440 || (slot.until != null && slot.until < d)
  const [notice, warn] = useState('')
  function jump(d: number, n: number) {
    const slot = freeTime(items, d, n)
    if (slot === null) {
      warn('No open time from 9 AM to 5 PM. Choose a time manually.')
      return
    }
    warn('')
    start(slot)
  }
  return (
    <Dialog title="Schedule a work session" close={close}>
      <form
        className="stack scheduler"
        inert={busy}
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault()
          if (!invalid) save(slot)
        }}
      >
        <div className="schedTask">
          <h3>{i.title}</h3>
          <Origin list={i.list} />
        </div>
        <label>
          Date
          <input
            type="date"
            value={iso(d)}
            required
            onChange={(e) => e.target.value && day(fromISO(e.target.value))}
          />
        </label>
        <div className="fields">
          <label>
            Start time
            <input
              type="time"
              required
              value={clock(t)}
              onChange={(e) => e.target.value && start(e.target.valueAsNumber / 60000)}
            />
          </label>
          <label>
            Duration
            <select aria-label="Duration" value={duration} onChange={(e) => length(+e.target.value)}>
              {[15, 30, 45, 60, 90, 120].map((n) => (
                <option key={n} value={n}>
                  {n} minutes
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="row">
          <button type="button" className="border" onClick={() => jump(d, duration)}>
            <Clock3 />
            Find free time
          </button>
          <small>{invalid ? 'Check end time and repeat dates.' : range(t, duration)}</small>
        </div>
        {notice && <small role="status">{notice}</small>}
        <Overlap items={items} i={{ ...i, plans: [...i.plans, slot] }} p={slot} />
        <RepeatRule p={slot} change={(patch) => setEntry({ ...entry, ...patch })} />
        <Timing
          label="Session reminder"
          value={slot.alert}
          inherit={i.timing || settings.defaults}
          change={(alert) => setEntry({ ...entry, alert })}
        />
        {!settings.enabled && <small>Notifications paused. Times are saved.</small>}
        <p className="notice">
          <CalendarCheck />
          <span>
            {slot.repeat ? 'A repeating schedule will be added.' : 'Only a time block will be added.'} The task
            stays in <b>{i.list}</b>
            {i.plans.some((p) => p.start === null && p.day === d)
              ? ' and on the ' + dateLabel(d) + ' Day list'
              : ''}
            .{i.due !== null ? ' Due ' + name(i.due) + '.' : ''}
          </span>
        </p>
        <div className="actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={invalid} className="primary">
            <CalendarPlus />
            Add to Calendar
          </button>
        </div>
      </form>
    </Dialog>
  )
}
export function TaskActions({
  o,
  i,
  rows,
  close,
  moveOnly,
}: {
  o: Organize
  i: Item
  rows: Item[]
  close: () => void
  moveOnly?: boolean
}) {
  const [to, set] = useState(i.list)
  const showKeys = usePreferences().device === 'desktop'
  const k = rows.indexOf(i)
  const selector = useRef<HTMLSelectElement>(null)
  useEffect(() => {
    if (moveOnly) selector.current?.focus()
  }, [moveOnly])
  return (
    <Dialog title="Task actions" close={close}>
      <div className="stack taskActions">
        <div className="schedTask">
          <h3>{i.title}</h3>
          <Origin list={i.list} />
        </div>
        <button className="border" onClick={() => o.open(i)}>
          <Pencil />
          Edit task and tags
        </button>
        {!i.done && (
          <div className="fields">
            {!todaysEntry(i) && (
              <button className="border" onClick={() => o.today(i)}>
                Add to Today {showKeys && <kbd aria-hidden="true">T</kbd>}
              </button>
            )}
            <button className="border" onClick={() => o.schedule(i)}>
              Schedule {showKeys && <kbd aria-hidden="true">S</kbd>}
            </button>
          </div>
        )}
        <div className="row">
          <label className="grow">
            <span>Move to list {showKeys && <kbd aria-hidden="true">M</kbd>}</span>
            <select aria-label="Move to list" ref={selector} value={to} onChange={(e) => set(e.target.value)}>
              {o.lists.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </label>
          <button className="border bottomAlign" disabled={to === i.list} onClick={() => o.move(i, to)}>
            <FolderInput />
            Move
          </button>
        </div>
        {k >= 0 && o.lists.includes(o.selected) && (
          <div className="fields">
            <button disabled={k < 1} className="border" onClick={() => o.order(rows, i, rows[k - 1]!)}>
              <ArrowUp />
              Move up
            </button>
            <button
              disabled={k === rows.length - 1}
              className="border"
              onClick={() => o.order(rows, i, rows[k + 1]!)}
            >
              <ArrowDown />
              Move down
            </button>
          </div>
        )}
        <button className="danger" onClick={() => o.deleteTask(i)}>
          Delete task
        </button>
        {i.plans.length > 0 && (
          <div className="stack compact">
            <b>Placements</b>
            {i.plans.map(upcoming).map((p) => (
              <div className="row wrap" key={p.id}>
                <button className="grow" onClick={() => o.open(i, p)} title="Reschedule or defer">
                  {name(p.day)} · {p.start === null ? 'Day list' : time(p.start)} <Pencil />
                </button>
                <button className="border" onClick={() => o.remove(i, p)}>
                  <CalendarMinus />
                  {p.start === null ? (p.day === today ? 'Remove from Today' : 'Remove from day') : 'Unschedule'}
                </button>
              </div>
            ))}
            <small>Removing a placement keeps the task in {i.list}.</small>
          </div>
        )}
      </div>
    </Dialog>
  )
}
