import { calendarScale } from './calendarScale'
import { calendarHour, observeCalendarHour } from './themes/tokens'
import { useRows } from './rows'
import { useLongPress } from './longPress'
import './schedulePlanning.css'
import { progress } from './checklist'
import { ItemLink } from './itemLink'
import { CheckTask, rowDone } from './taskCheck'
import { flushSync } from 'react-dom'
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  AlarmClock,
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Flag,
  GripVertical,
  Ellipsis,
  ChevronsDownUp,
  ChevronsUpDown,
  Plus,
  Repeat,
  Timer,
  Users,
} from 'lucide-react'
import { calendarPanes, usePreferences } from './preferences'
import { IconButton } from './app/ui'
import {
  at,
  alertTimes,
  blockTimes,
  firstDate,
  isMissed,
  isRoutine,
  lastDate,
  monday,
  name,
  now,
  overdue,
  planOrder,
  range,
  sequence,
  sessionMinutes,
  time,
  today,
  weekday,
  type Entry,
  type Item,
  type Plan,
} from './calendar'
import { doneOn, nextDue } from './deadlines'
import { dueLabel } from './planning'
import { isKept, useKeptLists } from './keepOnList'
import { Origin } from './listMarker'

export function Month({
  selected,
  go,
  month,
  step,
}: {
  selected: number
  go: (d: number) => void
  month: number
  step: (n: number) => void
}) {
  const start = month - at(month).getUTCDate() + 1,
    first = monday(start)
  const weeks = at(first + 35).getUTCMonth() === at(month).getUTCMonth() ? 6 : 5
  return (
    <div className="mini">
      <div className="row">
        <b className="grow">{name(month, { month: 'long', year: 'numeric' })}</b>
        <IconButton label="Previous month" disabled={start === firstDate} onClick={() => step(-1)}>
          <ChevronLeft />
        </IconButton>
        <IconButton label="Next month" disabled={start + 31 > lastDate} onClick={() => step(1)}>
          <ChevronRight />
        </IconButton>
      </div>
      <div className="monthGrid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((s, index) => (
          <span key={index}>{s}</span>
        ))}
        {sequence(weeks * 7, first).map((d) => (
          <button
            key={d}
            className={
              (monday(selected) === monday(d) ? 'same ' : '') +
              (d === selected ? 'selected ' : '') +
              (d === today ? 'today ' : '') +
              (at(d).getUTCMonth() !== at(month).getUTCMonth() ? 'other' : '')
            }
            aria-label={name(d)}
            disabled={d < firstDate || d > lastDate}
            aria-current={d === today ? 'date' : undefined}
            aria-pressed={d === selected}
            onClick={() => go(d)}
          >
            <span>{at(d).getUTCDate()}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

type Interact = {
  more: (i: Item, p?: Plan, anchor?: HTMLElement) => void
  schedule: (i: Item, p?: Plan) => void
  shift: (i: Item, p: Plan, delta: number) => void
  preview: (i: Item, p: Plan | undefined, d: number, t: number | null) => string
  pickList: (i: Item) => void
  today: (i: Item) => void
  edit: (i: Item, p?: Plan) => void
  busy: boolean
  checkSession: (i: Item, p: Plan) => void
  complete: (i: Item, p?: Plan) => void
  move: (i: Item, p: Plan | undefined, day: number, start: number | null, before?: string) => void
  add: (d: number, t: number | null) => void
}
type Block = { i: Item; p: Plan }

export function calendarRows(blocks: Block[], day: number) {
  return blocks
    .filter(({ i, p }) => p.day === day && p.start === null && !doneOn(i, p))
    .sort((a, b) => planOrder(a.p, b.p))
}

function calendarContext(actions: Interact, i: Item, p?: Plan) {
  return (e: ReactMouseEvent<HTMLElement>) => {
    const target = e.target as Element
    if (target.closest('.itemLink')) return
    e.preventDefault()
    // A long press on Android can dispatch contextmenu before a drag starts.
    if (target.closest('.handleGrip') || document.body.classList.contains('moving')) return
    actions.more(i, p, e.currentTarget)
  }
}

// Crossing the boundary between panes must not move a slot under the pointer.
// Start scrolling only after a short hold at the same edge of the same pane.
function edgeScroller(axis: 'scrollTop' | 'scrollLeft') {
  let previous: HTMLElement | null = null
  let step = 0
  let since = 0
  return (pane: HTMLElement | null, delta: number, now: number) => {
    if (pane !== previous || delta !== step) {
      previous = pane
      step = delta
      since = now
    }
    if (!pane || !delta || now - since < 180) return false
    const before = pane[axis]
    pane[axis] += delta
    return pane[axis] !== before
  }
}
// A suggested task has no source slot on the selected day. Dropping a
// missed session onto the date puts it in the untimed list. A time cell is
// the only target that should book hours for a suggestion.
export function dragPlanning(
  e: ReactPointerEvent<HTMLElement>,
  { i, p }: Entry,
  drop: (day: number, start: number | null, before?: string) => void,
  preview?: (day: number, start: number | null) => string,
) {
  if (!e.currentTarget.matches('.handleGrip')) return
  drag(
    e,
    i,
    p,
    {
      move: (_, __, day, start, before) => drop(day, start, before),
      preview: (_, __, day, start) => preview?.(day, start) ?? '',
    },
    true,
  )
}

// A drag can start outside Schedule. Read the live target scale after
// expanding folded hours, including when the pointer changes columns.
const scales = new WeakMap<HTMLElement, ReturnType<typeof calendarScale>>()

function drag(
  e: ReactPointerEvent<HTMLElement>,
  i: Item,
  p: Plan | undefined,
  actions: Pick<Interact, 'move' | 'preview'>,
  planning = false,
) {
  if (
    e.button !== 0 ||
    !e.isPrimary ||
    (e.target instanceof Element && e.target.closest('.checkTask, .itemLink, .calendarMore'))
  )
    return
  if (e.pointerType === 'touch' && !(e.target as HTMLElement).closest('.handleGrip')) return
  const el = e.currentTarget,
    x = e.clientX,
    y = e.clientY,
    activeDay = p?.day,
    minutes = sessionMinutes(i, p),
    catalog = el.closest<HTMLElement>('.scroll.catalog')
  let target: HTMLElement | null = null,
    insert: HTMLElement | undefined,
    ghost: HTMLElement | undefined,
    day: number,
    start: number | null,
    before: string | undefined
  let animation = 0
  let lastKey = '',
    hint = ''
  let overEvent: PointerEvent | undefined
  const vertical = edgeScroller('scrollTop')
  const horizontal = edgeScroller('scrollLeft')
  function pan(timestamp: number) {
    if (!overEvent) return
    if (!el.isConnected) return cancel()
    const timed = document.querySelector<HTMLElement>('.timeViewport:not([hidden])')
    const surface = catalog ?? timed ?? document.querySelector<HTMLElement>('.listViewport')
    if (surface) {
      const r = surface.getBoundingClientRect(),
        y = overEvent.clientY
      const delta = y > r.top && y < r.top + 27 ? -6 : y >= r.bottom - 33 && y < r.bottom ? 6 : 0
      const x = overEvent.clientX
      const across =
        surface.scrollWidth <= r.width
          ? 0
          : x > r.left && x < r.left + 42
            ? -6
            : x > r.right - 30 && x < r.right
              ? 6
              : 0
      const inside = document.elementFromPoint(x, y)?.closest<HTMLElement>('.dayItems')
      let scroll = delta
      if (inside) {
        const edge = inside.getBoundingClientRect()
        scroll = y < edge.top + 18 ? -4 : y > edge.bottom - 18 ? 4 : 0
      }
      const movedY = vertical(inside ?? catalog ?? timed, scroll, timestamp)
      const movedX = horizontal(surface, across, timestamp)
      if (movedY || movedX) over(overEvent)
    }
    animation = requestAnimationFrame(pan)
  }
  function clearTarget() {
    target?.classList.remove('dragTarget')
    if (insert) delete insert.dataset.insert
    insert = undefined
  }
  function over(ev: PointerEvent) {
    if (ev.pointerId !== e.pointerId) return
    if (!ghost && Math.hypot(ev.clientX - x, ev.clientY - y) < 6) return
    overEvent = ev
    if (!ghost) {
      flushSync(() => window.dispatchEvent(new Event('planner:drag')))
      animation = requestAnimationFrame(pan)
      ghost = document.createElement('div')
      ghost.className = 'dragGhost'
      ghost.textContent = i.title
      document.body.append(ghost)
      el.classList.add('dragging')
      document.body.classList.add('moving')
    }
    ghost.style.left = Math.min(innerWidth - 185, Math.max(2, ev.clientX + 12)) + 'px'
    ghost.style.top = Math.max(2, ev.clientY - 45) + 'px'
    clearTarget()
    const atPoint = document.elementsFromPoint(ev.clientX, ev.clientY)
    target =
      (atPoint.find((node) => node instanceof HTMLElement && node.hasAttribute('data-drop')) as HTMLElement) ||
      null
    if (!target) return
    day = Number(target.dataset.day)
    const kind = target.dataset.drop
    if (i.event && kind === 'list') {
      target = null
      return
    }
    before = undefined
    if (kind === 'list') {
      const row = atPoint.find(
        (node): node is HTMLElement => node instanceof HTMLElement && node.hasAttribute('data-before'),
      )
      before = row?.dataset.before
      if (planning && row?.matches('.agendaTask.checked')) {
        // Day groups completed rows below open tasks, regardless of stored
        // order. An open task can only drop at the end of the open group.
        insert = target.querySelector<HTMLElement>('.agendaTask.checked') ?? row
        insert.dataset.insert = 'before'
        before = undefined
      } else if (planning && row) {
        const bounds = row.getBoundingClientRect()
        const after = ev.clientY > bounds.top + bounds.height / 2
        insert = row
        insert.dataset.insert = after ? 'after' : 'before'
        if (after) {
          const next = row.nextElementSibling
          before = next?.matches('.agendaTask.checked')
            ? undefined
            : (next?.getAttribute('data-before') ?? undefined)
        }
      }
    }
    if (kind === 'time') {
      const rect = target.getBoundingClientRect()
      const scale = scales.get(target)!
      // The grid and the pointer can round a boundary to different pixels.
      const at = scale.minuteAt(((ev.clientY - rect.top + 0.5) * scale.height) / rect.height)
      const minute = Math.max(0, Math.min(1440 - minutes, Math.floor(at / 15) * 15))
      start = minute
      const y = scale.y(minute)
      target.style.setProperty('--dest-y', (y / scale.height) * 100 + '%')
      target.style.setProperty('--dest-h', ((scale.y(minute + minutes) - y) / scale.height) * 100 + '%')
      target.dataset.caption = time(minute)
    } else start = !planning && kind === 'date' ? (p?.start ?? null) : null
    const key = day + '/' + start
    if (key !== lastKey) {
      lastKey = key
      hint = actions.preview(i, p, day, start)
    }
    ghost.textContent =
      weekday(day) + ' · ' + (start == null ? 'Day list' : time(start)) + (hint ? '\n' + hint : '')
    ghost.style.top = Math.max(2, ev.clientY - ghost.offsetHeight - 10) + 'px'
    target.classList.add('dragTarget')
  }
  function cancel() {
    stop(new KeyboardEvent('keydown', { key: 'Escape' }))
  }
  function stop(ev: PointerEvent | KeyboardEvent) {
    if ('key' in ev && ev.key !== 'Escape') return
    if ('pointerId' in ev && ev.pointerId !== e.pointerId) return
    window.removeEventListener('pointermove', over)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
    window.removeEventListener('keydown', stop)
    window.removeEventListener('blur', cancel)
    if (!ghost) return
    cancelAnimationFrame(animation)
    ghost.remove()
    el.classList.remove('dragging')
    document.body.classList.remove('moving')
    clearTarget()
    window.dispatchEvent(new Event('planner:drop'))
    if (ev.type !== 'pointerup' || !el.isConnected) return
    // Only swallow the synthetic click from this drag. A new tap or keyboard
    // action belongs to a separate gesture, even within the same frame.
    const guard = new AbortController()
    const once = { capture: true, once: true, signal: guard.signal }
    window.addEventListener('pointerdown', () => guard.abort(), once)
    window.addEventListener(
      'click',
      (click) => {
        if (!click.detail) return
        click.preventDefault()
        click.stopPropagation()
      },
      once,
    )
    setTimeout(() => guard.abort(), 100)
    if (
      target?.isConnected &&
      ev.type === 'pointerup' &&
      (planning || activeDay !== day || start !== p?.start || (target.dataset.drop === 'list' && before !== p?.id))
    ) {
      const drop = () => {
        if (el.isConnected) actions.move(i, p, day, start, before)
      }
      if (e.pointerType === 'touch') requestAnimationFrame(drop)
      else drop()
    }
  }
  window.addEventListener('pointermove', over)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
  window.addEventListener('keydown', stop)
  window.addEventListener('blur', cancel)
}

// Both Calendar lists lose the current row on completion. Keep the keyboard
// at that position unless focus has already moved somewhere else.
function useTaskRows(items: Item[], actions: Interact, fallback: (list: HTMLElement) => HTMLElement | null) {
  const rows = useRows('.task', '.taskName')
  const pending = useRef<{ id: string; index: number } | null>(null)
  function removing(action: Interact['complete']) {
    return (item: Item, placement?: Plan) => {
      if (rows.ref.current?.contains(document.activeElement)) {
        pending.current = { id: item.id, index: items.indexOf(item) }
      }
      action(item, placement)
    }
  }
  useLayoutEffect(() => {
    const list = rows.ref.current
    const target = pending.current
    if (!list || !target) return
    const focused = document.activeElement
    if (list.contains(focused) && focused?.closest<HTMLElement>('.task')?.dataset.owner === target.id) return
    pending.current = null
    if (focused !== document.body || items.some((i) => i.id === target.id)) return
    const remaining = list.querySelectorAll<HTMLButtonElement>('.taskName')
    const next = remaining[Math.min(target.index, remaining.length - 1)] ?? fallback(list)
    next?.focus()
  })
  return { rows, commands: { ...actions, complete: removing(actions.complete), today: removing(actions.today) } }
}

const batchSize = 10
export function Backlog({
  tasks,
  actions,
  open,
  toggle,
  add,
}: {
  tasks: Item[]
  actions: Interact
  open: boolean
  toggle: () => void
  add: () => void
}) {
  const keptLists = useKeptLists()
  const unplanned = useMemo(() => tasks.filter((i) => !i.event && !i.done && !i.plans.length), [tasks])
  const items = useMemo(() => unplanned.filter((i) => !isKept(i, keptLists)), [unplanned, keptLists])
  const [limit, setLimit] = useState(batchSize)
  const heading = useRef<HTMLButtonElement>(null)
  const previous = useRef<number | null>(null)
  const { rows, commands } = useTaskRows(items, actions, () => heading.current)
  useLayoutEffect(() => {
    const list = rows.ref.current!
    const pane = list.parentElement!
    if (!open) {
      if (previous.current !== null) pane.scrollTop = previous.current
      previous.current = null
      return
    }
    // A restored preference or a new filter should leave the browser in place.
    if (limit === batchSize && previous.current === null) return
    // Reveal the first new row even when the lists above it fill the sidebar.
    const first = list.querySelectorAll<HTMLElement>('.task')[limit - batchSize] ?? list
    if (limit > batchSize) first.querySelector<HTMLButtonElement>('.taskName')?.focus({ preventScroll: true })
    pane.scrollTop = first.offsetTop - heading.current!.parentElement!.offsetHeight
  }, [open, limit, rows.ref])
  return (
    <>
      <div className="backlogHeader">
        <button
          ref={heading}
          className="backlogToggle"
          aria-expanded={open}
          aria-controls="unscheduled"
          onClick={() => {
            if (!open) previous.current = rows.ref.current!.parentElement!.scrollTop
            setLimit(batchSize)
            toggle()
          }}
        >
          {open ? <ChevronDown /> : <ChevronRight />}
          <span className="clip">Unscheduled</span>
          <span className="count">{items.length}</span>
        </button>
        <IconButton label="Add unscheduled task" onClick={add}>
          <Plus />
        </IconButton>
      </div>
      <div className="backlog" id="unscheduled" {...rows} hidden={!open}>
        {open && items.slice(0, limit).map((i) => <Task key={i.id} i={i} actions={commands} />)}
        {open && !items.length && (
          <small>No unscheduled tasks{unplanned.length > 0 && ' · ' + unplanned.length + ' kept on lists'}</small>
        )}
        {open && items.length > batchSize && (
          <div className="backlogMore">
            {limit < items.length && (
              <button onClick={() => setLimit(limit + batchSize)}>
                Show more <ChevronDown />
              </button>
            )}
            <span aria-live="polite">
              {Math.min(limit, items.length)} of {items.length}
            </span>
          </div>
        )}
      </div>
    </>
  )
}

function calendarDue(i: Item, p?: Plan) {
  if (i.done || i.due === null) return
  if (overdue(i)) return dueLabel(i.due)
  if (p && nextDue(i, p.day) === p.day) return dueLabel(p.day)
}

function Task({ i, p, actions, full = false }: { i: Item; p?: Plan; actions: Interact; full?: boolean }) {
  const late = overdue(i)
  const due = calendarDue(i, p)
  const routine = p && isRoutine(p)
  const { settings } = usePreferences()
  return (
    <div
      className={'task ' + (late ? 'late ' : '') + (full ? 'full' : '')}
      onContextMenu={calendarContext(actions, i, p)}
      data-before={p?.id}
      data-owner={i.id}
      data-placement={p?.id}
      onPointerDown={(e) => drag(e, i, p, actions)}
    >
      <button
        className="checkTask"
        aria-label={'Complete ' + i.title}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.repeat) e.preventDefault()
        }}
        onClick={() => actions.complete(i, p)}
      >
        <Circle />
      </button>
      <ItemLink item={i} />
      <button
        className="taskName"
        onKeyDown={(e) => {
          if (e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
          if (e.altKey) {
            if (p && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault()
              if (!e.repeat) actions.shift(i, p, e.key === 'ArrowUp' ? -1 : 1)
            }
            return
          }
          const key = e.key.toLowerCase()
          if (!settings.singleKeys && key.length === 1 && key !== ' ') return
          if (
            key === ' ' ||
            ['s', '.', 'd', 't', 'm', 'contextmenu'].includes(key) ||
            (e.shiftKey && key === 'f10')
          ) {
            e.preventDefault()
            if (e.repeat) return
            if (key === ' ') actions.complete(i, p)
            else if (key === 't') actions.today(i)
            else if (key === 'm') actions.pickList(i)
            else if (key === 'd' && p) actions.edit(i, p)
            else if (key === 's' && !i.done) actions.schedule(i, p)
            else actions.more(i, p)
          }
        }}
        onClick={() => actions.edit(i, p)}
        title={i.title + ' · ' + i.list + (late ? ' · Overdue' : '')}
      >
        <span className="clip">{i.title}</span>
        {due && (
          <span className="dueFlag" role="img" title={due} aria-label={due}>
            <Flag />
            {full && due}
          </span>
        )}
        {routine || i.dueRepeat ? (
          <Repeat role="img" aria-label={routine ? 'Repeating Day entry' : 'Repeating deadline'} />
        ) : p?.alert && !due ? (
          <Bell />
        ) : null}
        {full && i.checklist.length > 0 && <span className="stepCount">{progress(i.checklist)}</span>}
        {full && !due && <Origin list={i.list} />}
      </button>
      <span className="handleGrip" title="Drag to a date or time">
        <GripVertical />
      </span>
      {p && (
        <IconButton
          className="icon calendarMore"
          label={'Actions for ' + i.title}
          aria-haspopup="menu"
          onClick={(e) => actions.more(i, p, e.currentTarget)}
        >
          <Ellipsis />
        </IconButton>
      )}
    </div>
  )
}

function positioned(block: Block) {
  const { p } = block
  const { start, end } = blockTimes(p.day, p.start!, p.minutes)
  // A repeated hour has a single lane on the grid. Keep the interval
  // visible even when the real end clock reads earlier than the start.
  return { ...block, start, end: end > start ? end : start + p.minutes }
}

function layout(blocks: ReturnType<typeof positioned>[]) {
  const placed: (ReturnType<typeof positioned> & { lane: number; n: number })[] = []
  let group: typeof placed = [],
    end = 0
  for (const b of blocks.sort((a, b) => a.start - b.start)) {
    if (b.start >= end) {
      group = []
      end = 0
    }
    let lane = 0
    while (group.some((x) => x.lane === lane && x.end > b.start)) lane++
    const val = { ...b, lane, n: 1 }
    group.push(val)
    placed.push(val)
    const columns = Math.max(...group.map((x) => x.lane)) + 1
    group.forEach((x) => (x.n = columns))
    end = Math.max(end, b.end)
  }
  return placed
}

function TimeBlock({
  i,
  p,
  lane,
  n,
  start,
  end,
  position,
  actions,
  full,
}: {
  i: Item
  p: Plan
  lane: number
  n: number
  start: number
  end: number
  position: (t: number) => number
  actions: Interact
  full: boolean
}) {
  const press = useLongPress()
  const missed = isMissed(i, p)
  const due = calendarDue(i, p)
  const dueId = useId()
  const { settings } = usePreferences()
  const timed = i.plans.filter((x) => x.start !== null).sort((a, b) => a.day - b.day || a.start! - b.start!)
  const summary = p.minutes < 60,
    small = p.minutes < 40
  const ended = rowDone(i, p)
  const scale = full ? 'full' : ''
  const bounds = {
    top: position(start) + 2,
    height: position(end) - position(start) - 4,
    left: 'calc(' + (lane / n) * 100 + '% + 4px)',
    width: 'calc(' + 100 / n + '% - 8px)',
  }
  const block = (
    <button
      data-owner={i.id}
      data-placement={p.id}
      data-block={p.id}
      data-minute={start}
      data-end={end}
      data-lane={lane}
      tabIndex={-1}
      aria-label={i.title + ', ' + range(p.start!, p.minutes, p.day)}
      aria-describedby={due ? dueId : undefined}
      title={i.title + ' · ' + range(p.start!, p.minutes, p.day) + ' · ' + i.list + (due ? ' · ' + due : '')}
      className={[
        'blockItem',
        n > 1 ? 'overlapping' : '',
        scale,
        i.event ? 'meeting' : 'session',
        summary ? 'short' : '',
        small ? 'tiny' : '',
        missed ? 'missed' : '',
        ended ? 'finished' : '',
      ].join(' ')}
      onContextMenu={(e) => {
        // Android may also send a native menu event for this same hold.
        if (press.held.current || press.pressing.current) e.preventDefault()
        else calendarContext(actions, i, p)(e)
      }}
      onPointerDown={(e) => {
        const anchor = e.currentTarget
        const grip = (e.target as Element).closest('.handleGrip')
        press.start(e, grip ? undefined : () => actions.more(i, p, anchor))
        drag(e, i, p, actions)
      }}
      onClick={(e) => {
        if (!press.held.current || !e.detail) actions.edit(i, p)
      }}
    >
      <span className="eventTitle">
        {ended ? <Check /> : missed ? <AlarmClock /> : i.event ? <Users /> : <Timer />}
        <span className="clip">{i.title}</span>
        {due && p.minutes < 75 && <Flag className={overdue(i) ? 'lateFlag' : ''} />}
        {p.repeat ? (
          <Repeat className="ring" />
        ) : p.carry || (p.alert && alertTimes(p, i, settings.defaults).length > 0) ? (
          <Bell className="ring" />
        ) : null}
        {small && full && n === 1 && <span className="blockDuration">{p.minutes}m</span>}
      </span>
      {!small && (
        <span className="eventTime clip">
          {missed ? 'Missed · ' : ''}
          {n > 1 && !full ? time(start) : range(p.start!, p.minutes, p.day)}
        </span>
      )}
      {!summary && full && (
        <span className="eventSource">
          <Origin list={i.list} />
          {!i.event && (
            <>
              {' '}
              ·{' '}
              {p.repeat
                ? 'Repeats ' + p.repeat
                : timed.length > 1
                  ? 'Session ' + (timed.findIndex((x) => x.id === p.id) + 1) + ' of ' + timed.length
                  : 'Work session'}
              {i.checklist.length > 0 && ' · ' + progress(i.checklist)}
            </>
          )}
        </span>
      )}
      {i.due !== null && p.minutes >= 75 && (
        <span className="eventDue">
          <Flag />
          {due ?? 'Due ' + weekday(i.due)}
        </span>
      )}
      <span className="handleGrip" title="Drag to another day or time">
        <GripVertical />
      </span>
    </button>
  )
  return (
    <div className="linkedBlock" style={bounds}>
      {block}
      {due && (
        <span id={dueId} hidden>
          {due}
        </span>
      )}
      {!i.event && <CheckTask block i={i} p={p} busy={actions.busy} check={() => actions.checkSession(i, p)} />}
      <ItemLink item={i} />
      <IconButton
        className="icon calendarMore"
        tabIndex={-1}
        aria-haspopup="menu"
        label={'Actions for ' + i.title + ' · ' + time(p.start!)}
        onClick={(e) => actions.more(i, p, e.currentTarget)}
        onContextMenu={calendarContext(actions, i, p)}
      >
        <Ellipsis />
      </IconButton>
    </div>
  )
}

// Only the active block and its controls participate in Tab navigation.
function slotButton(target: Element) {
  return (
    target.closest<HTMLButtonElement>('button[data-minute]') ??
    target.closest('.linkedBlock')?.querySelector<HTMLButtonElement>('button[data-minute]')
  )
}

function markSlot(button: HTMLButtonElement, active: boolean) {
  button.tabIndex = active ? 0 : -1
  if (button.dataset.block) {
    for (const control of button.parentElement!.querySelectorAll<HTMLElement>(
      '.itemLink, .calendarMore, .sessionCheck',
    ))
      control.tabIndex = button.tabIndex
  }
}

function DayItems({
  day,
  entries,
  full,
  actions,
}: {
  day: number
  entries: Block[]
  full: boolean
  actions: Interact
}) {
  const { rows, commands } = useTaskRows(
    entries.map(({ i }) => i),
    actions,
    (list) => list.parentElement!.querySelector<HTMLButtonElement>('button'),
  )
  return (
    <div {...rows} className="dayItems" data-remember-scroll={'day-' + day}>
      {entries.map(({ i, p }) => (
        <Task key={p.id} i={i} p={p} full={full} actions={commands} />
      ))}
      {full && entries.length === 0 && (
        <button className="muted" onClick={() => actions.add(day, null)}>
          <Plus /> Add a task
        </button>
      )}
    </div>
  )
}
type CalendarPane = (typeof calendarPanes)[number]
export function Schedule({
  pane,
  setPane,
  days,
  active,
  blocks,
  actions,
  select,
  moveDay,
  anchor,
  mobile,
  planning,
}: {
  pane: CalendarPane
  setPane: (pane: CalendarPane) => void
  days: number[]
  active: number
  blocks: Block[]
  actions: Interact
  select: (d: number) => void
  moveDay: (n: number) => void
  anchor: { d: number; t: number } | null
  mobile: boolean
  planning: { count: (day: number) => number; panel: (day: number) => ReactNode }
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const swipe = useRef<{ x: number; y: number } | null>(null)
  const full = days.length === 1
  const counts = full ? [] : days.map(planning.count)
  const headers = counts.some(Boolean)
  const [planningDay, setPlanningDay] = useState<number | null>(null)
  const panelDay = planningDay !== null && counts[days.indexOf(planningDay)] ? planningDay : null
  const panelId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const focusPanel = useRef(false)
  const gridDay = useRef(active)
  useLayoutEffect(() => {
    // A landscape panel narrows the grid. Align the newly visible area
    // with the date being planned, even when the selected date is elsewhere.
    gridDay.current = panelDay ?? active
    // Paging, switching to one day or planning the last task dismisses
    // the panel. Returning to the week should not reopen an old choice.
    if (panelDay === null) setPlanningDay(null)
    else if (focusPanel.current) panel.current?.focus({ preventScroll: true })
    focusPanel.current = false
  }, [panelDay, active])
  const listOnly = pane === 'Day list'
  const showList = pane !== 'Schedule'
  const {
    settings: { compact, singleKeys },
    patch,
  } = usePreferences()
  const compress = (compact: boolean) => patch({ compact })
  const [dragging, setDrag] = useState(false)
  const expandAt = useRef<number | null>(null)
  const tight = compact && (!dragging || listOnly)
  useLayoutEffect(() => {
    // Planner handles grip drags and horizontal date swipes. If Chromium
    // also flings, the next tap can be consumed stopping that fling.
    const el = surface.current!
    function move(e: TouchEvent) {
      if (!e.cancelable || e.touches.length !== 1) return
      if ((e.target as Element).closest('.handleGrip')) return e.preventDefault()
      const s = swipe.current
      if (!s) return
      const t = e.touches[0]!
      if (Math.abs(t.clientX - s.x) > Math.abs(t.clientY - s.y)) e.preventDefault()
    }
    el.addEventListener('touchmove', move, { passive: false })
    return () => el.removeEventListener('touchmove', move)
  }, [])
  const activeBlocks = blocks.filter(({ p }) => days.includes(p.day) && p.start !== null).map(positioned)
  const hour = useSyncExternalStore(observeCalendarHour, calendarHour)
  const clock = days.includes(today) ? now : undefined
  const scale = calendarScale(activeBlocks, hour, tight, clock)
  const { slots: segments, y: position } = scale
  const labels = scale.labels(full)
  useLayoutEffect(() => {
    const start = () => {
      if (tight && !listOnly && viewport.current) {
        // Keep the first visible time when revealing folded hours for a drag.
        const minute = scale.minuteAt(viewport.current.scrollTop)
        expandAt.current = segments.find((s) => s.gap && s.start <= minute && minute < s.end)?.end ?? minute
      }
      setDrag(true)
    }
    const stop = () => setDrag(false)
    window.addEventListener('planner:drag', start)
    window.addEventListener('planner:drop', stop)
    return () => {
      window.removeEventListener('planner:drag', start)
      window.removeEventListener('planner:drop', stop)
    }
  }, [tight, scale, listOnly])
  function openTime(minute: number) {
    expandAt.current = minute
    compress(false)
  }

  // Date and scale changes can arrive with the grid hidden. Defer positioning
  // until it has a height, and keep the scroll position on a simple pane toggle.
  const previousScale = useRef<typeof scale | null>(null)
  const needsPosition = useRef(true)
  useLayoutEffect(() => {
    needsPosition.current = true
  }, [days.length, anchor, active, mobile, tight])
  useLayoutEffect(() => {
    if (listOnly) return
    const rect = viewport.current!
    const previous = previousScale.current
    previousScale.current = scale
    if (!needsPosition.current && previous) {
      // A sync or theme change may resize just part of the day.
      const top = position(previous.minuteAt(rect.scrollTop))
      if (Math.abs(top - rect.scrollTop) > 0.5) rect.scrollTop = top
      return
    }
    needsPosition.current = false
    const origin = expandAt.current
    if (origin !== null) rect.scrollTop = position(origin) - (dragging ? 0 : 0.2 * hour)
    else if (anchor) rect.scrollTop = position(anchor.t) - (tight ? 1 : 1.2) * hour
    else rect.scrollTop = tight ? 0 : position(7.66 * 60)
    expandAt.current = null
  })
  useLayoutEffect(() => {
    const rect = listOnly ? top.current! : viewport.current!,
      grid = rect.querySelector<HTMLElement>('.calendarGrid')!
    let width = 0
    function alignDate() {
      if (width === rect.clientWidth) return
      width = rect.clientWidth
      const gutter = grid.querySelector<HTMLElement>('.gutter')!.offsetWidth
      rect.scrollLeft = full
        ? 0
        : (Math.max(0, days.indexOf(gridDay.current)) * (grid.offsetWidth - gutter)) / days.length
      if (!listOnly) top.current!.scrollLeft = rect.scrollLeft
    }
    alignDate()
    const resize = new ResizeObserver(alignDate)
    resize.observe(rect)
    return () => resize.disconnect()
  }, [days.length, active, mobile, listOnly])
  const currentKey = useRef('')
  const positionKey = (b: HTMLElement) =>
    b.dataset.block ?? (b.closest<HTMLElement>('.column')?.dataset.day ?? 'gap') + '-' + b.dataset.minute
  useLayoutEffect(() => {
    if (listOnly) return
    const group = viewport.current!
    const slots = [...group.querySelectorAll<HTMLButtonElement>('button[data-minute]')]
    const stops = slots.filter((b) => b.getAttribute('aria-hidden') !== 'true')
    const entry =
      stops.find((b) => positionKey(b) === currentKey.current) ??
      stops.find(
        (b) =>
          Number(b.closest<HTMLElement>('.column')?.dataset.day) === active &&
          b.dataset.block &&
          Number(b.dataset.minute) >= 480,
      ) ??
      stops.find(
        (b) => b.dataset.minute === '540' && Number(b.closest<HTMLElement>('.column')?.dataset.day) === active,
      ) ??
      stops.find((b) => b.dataset.minute === '540') ??
      stops[0]
    slots.forEach((b) => markSlot(b, b === entry))
  })
  const daily = (d: number) => calendarRows(blocks, d)
  const vars = { '--days': days.length } as CSSProperties
  const hoursLabel = dragging && compact ? 'All hours open' : compact ? 'Show all hours' : 'Hide empty hours'
  const scrollKey = [active, days.length, mobile, pane, tight].join('-')
  return (
    <>
      <div className="planTools">
        <div className="segment" role="group" aria-label="Calendar display">
          {calendarPanes.map((option) => (
            <button key={option} aria-pressed={pane === option} onClick={() => setPane(option)}>
              {option}
            </button>
          ))}
        </div>
        {showList && <span className="count">{days.reduce((n, d) => n + daily(d).length, 0)} open</span>}
        {full && showList && (
          <IconButton label="Add Day list task" onClick={() => actions.add(active, null)}>
            <Plus />
          </IconButton>
        )}
        <span className="grow" />
        {!listOnly && (
          <button
            className="freeToggle"
            aria-label={hoursLabel}
            aria-pressed={compact}
            onClick={() => compress(!compact)}
            title={hoursLabel + '. Dragging reveals all time slots.'}
          >
            {compact ? <ChevronsUpDown /> : <ChevronsDownUp />}
            <span>{hoursLabel}</span>
          </button>
        )}
      </div>
      <div
        style={vars}
        ref={surface}
        data-pane={pane}
        className={'schedule ' + (full ? 'oneDay' : 'manyDays') + (days.length === 7 ? ' seven' : '')}
        onTouchStart={(e) => {
          const t = e.touches[0]!
          swipe.current =
            full && e.touches.length === 1 && !(e.target as HTMLElement).closest('.handleGrip')
              ? { x: t.clientX, y: t.clientY }
              : null
        }}
        onTouchEnd={(e) => {
          const t = e.changedTouches[0]!,
            s = swipe.current
          swipe.current = null
          if (s && Math.abs(s.x - t.clientX) > 65 && Math.abs(s.y - t.clientY) < 42)
            moveDay(s.x > t.clientX ? 1 : -1)
        }}
      >
        {panelDay !== null && (
          <div
            ref={panel}
            key={panelDay}
            role="region"
            id={panelId}
            aria-label={'Planning for ' + name(panelDay)}
            className="weekPlanning"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.defaultPrevented || document.body.classList.contains('moving')) return
              e.stopPropagation()
              setPlanningDay(null)
              top.current?.querySelector<HTMLButtonElement>('.weekPlanToggle[aria-expanded="true"]')?.focus()
            }}
          >
            {planning.panel(panelDay)}
          </div>
        )}
        <div
          className="listViewport"
          data-remember-scroll={'header-' + scrollKey}
          hidden={full && !showList}
          ref={top}
          onScroll={(e) => {
            if (
              !listOnly &&
              viewport.current &&
              Math.abs(viewport.current.scrollLeft - e.currentTarget.scrollLeft) > 1
            )
              viewport.current.scrollLeft = e.currentTarget.scrollLeft
          }}
        >
          <div className="calendarTop calendarGrid">
            {!full && (
              <>
                <span className="gutter rulerTop" />
                {days.map((d, index) => (
                  <div key={d} className={headers ? 'weekPlanHead' : 'weekHead'}>
                    <button
                      aria-label={'Open ' + name(d)}
                      data-day={d}
                      data-drop="date"
                      onClick={() => select(d)}
                      className={'dayHead ' + (d === today ? 'today ' : '') + (active === d ? 'selected' : '')}
                    >
                      <span>{weekday(d)}</span>
                      <strong>{at(d).getUTCDate()}</strong>
                    </button>
                    {counts[index] > 0 && (
                      <button
                        className="weekPlanToggle"
                        aria-expanded={panelDay === d}
                        aria-controls={panelDay === d ? panelId : undefined}
                        aria-label={
                          counts[index] + (counts[index] === 1 ? ' task' : ' tasks') + ' to plan for ' + name(d)
                        }
                        onClick={(e) => {
                          focusPanel.current = e.detail === 0
                          setPlanningDay(panelDay === d ? null : d)
                        }}
                      >
                        <Flag />
                        {counts[index]}
                        <ChevronDown />
                      </button>
                    )}
                  </div>
                ))}
              </>
            )}
            {showList && <div className="gutter dayLabel" />}
            {showList &&
              days.map((d) => (
                <div
                  key={'tasks' + d}
                  data-day={d}
                  data-drop="list"
                  className={'dayTasks ' + (d === today ? 'today' : '')}
                >
                  <DayItems day={d} entries={daily(d)} full={full} actions={actions} />
                  {!full && (
                    <button
                      className="addDaily"
                      aria-label={'Add Day list task on ' + weekday(d)}
                      onClick={() => actions.add(d, null)}
                    >
                      <Plus /> <span>Add task</span>
                    </button>
                  )}
                </div>
              ))}
          </div>
        </div>
        <div
          className="timeViewport"
          data-remember-scroll={'time-' + scrollKey}
          hidden={listOnly}
          tabIndex={-1}
          ref={viewport}
          onFocus={(e) => {
            const b = slotButton(e.target)
            if (!b) return
            currentKey.current = positionKey(b)
            for (const el of e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-minute]'))
              markSlot(el, el === b)
          }}
          onKeyDown={(e) => {
            const target = e.target as HTMLElement
            const navigating = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)
            if (!navigating && target.closest('.itemLink, .calendarMore, .sessionCheck')) return
            const b = slotButton(target)
            if (!b || e.ctrlKey || e.metaKey) return
            const time = Number(b.dataset.minute),
              date = Number(b.closest<HTMLElement>('.column')?.dataset.day ?? active)
            if (e.nativeEvent.isComposing || e.altKey) return
            if (e.key === 'a' && singleKeys && !b.classList.contains('gapReveal')) {
              e.preventDefault()
              actions.add(date, time)
              return
            }
            if (
              b.dataset.block &&
              ((singleKeys && ['s', 'd', '.', 't', 'm'].includes(e.key)) ||
                e.key === 'ContextMenu' ||
                (e.shiftKey && e.key === 'F10'))
            ) {
              e.preventDefault()
              const block = activeBlocks.find((x) => x.p.id === b.dataset.block)
              if (block && !e.repeat) {
                if (!block.i.event && e.key === 'm') actions.pickList(block.i)
                else if (!block.i.event && e.key === 't') actions.today(block.i)
                else if (e.key === '.' || e.key === 'ContextMenu' || e.key === 'F10')
                  actions.more(block.i, block.p, b)
                else actions.edit(block.i, block.p)
              }
              return
            }
            if (e.key === ' ' && b.dataset.block) {
              e.preventDefault()
              const x = activeBlocks.find((x) => x.p.id === b.dataset.block)
              if (x && !x.i.event && !e.repeat) actions.checkSession(x.i, x.p)
              return
            }
            if (!navigating) return
            e.preventDefault()
            const diff = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
            const to = date + diff
            if (!days.includes(to)) return
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-minute]:not([aria-hidden="true"])'),
            ).filter(
              (x) =>
                x.classList.contains('gapReveal') || Number(x.closest<HTMLElement>('.column')?.dataset.day) === to,
            )
            const sortKey = (x: HTMLElement) => Number(x.dataset.minute) * 100 + Number(x.dataset.lane ?? 99)
            buttons.sort((x, y) => sortKey(x) - sortKey(y))
            const index = buttons.indexOf(b)
            const next = diff
              ? (buttons.find((x) => Number(x.dataset.minute) <= time && Number(x.dataset.end) > time) ??
                buttons.find((x) => Number(x.dataset.minute) >= time))
              : e.key === 'Home'
                ? buttons[0]
                : e.key === 'End'
                  ? buttons.at(-1)
                  : buttons[index + (e.key === 'ArrowDown' ? 1 : -1)]
            if (next) {
              next.focus({ preventScroll: true })
              next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
          }}
          onScroll={(e) => {
            if (!listOnly && top.current && Math.abs(top.current.scrollLeft - e.currentTarget.scrollLeft) > 1)
              top.current.scrollLeft = e.currentTarget.scrollLeft
          }}
        >
          <div className="timeGrid calendarGrid" style={{ height: scale.height }}>
            <div className="gutter hourLabels">
              {labels.map((minute) => (
                <span key={minute} className={minute % 60 ? 'minor' : undefined} style={{ top: position(minute) }}>
                  {time(minute, minute % 60 === 0)}
                </span>
              ))}
              {clock !== undefined && <b style={{ top: position(clock) }}>{time(clock)}</b>}
            </div>
            {days.map((d) => (
              <div
                key={d}
                className={'column ' + (d === today ? 'today ' : '') + (d - monday(d) > 4 ? 'weekend' : '')}
                ref={(el) => {
                  if (el) scales.set(el, scale)
                }}
                data-drop="time"
                data-day={d}
              >
                {segments.map(
                  ({ start, end, gap }) =>
                    !gap && (
                      <button
                        type="button"
                        className={'emptySlot' + (start % 60 ? ' half' : '')}
                        style={{ top: position(start), height: position(end) - position(start) }}
                        aria-hidden={
                          activeBlocks.some((b) => b.p.day === d && b.start <= start && b.end > start) || undefined
                        }
                        tabIndex={-1}
                        key={start}
                        data-minute={start}
                        onClick={() => actions.add(d, start)}
                        aria-label={'Add on ' + weekday(d) + ' at ' + time(start)}
                      >
                        <Plus />
                        {time(start)}
                      </button>
                    ),
                )}
                {layout(activeBlocks.filter(({ p }) => p.day === d)).map((value) => (
                  <TimeBlock position={position} key={value.p.id} {...value} actions={actions} full={full} />
                ))}
                {d === today && <span className="nowLine" style={{ top: position(now) }} />}
              </div>
            ))}
            {segments.map(
              ({ start, end, gap }) =>
                gap && (
                  <button
                    key={start}
                    className="gapReveal"
                    tabIndex={-1}
                    data-minute={start}
                    style={{ top: position(start) }}
                    onClick={() => {
                      openTime(start)
                      requestAnimationFrame(() =>
                        viewport.current
                          ?.querySelector<HTMLElement>(
                            '.column[data-day="' + active + '"] .emptySlot[data-minute="' + start + '"]',
                          )
                          ?.focus(),
                      )
                    }}
                  >
                    <span>
                      <ChevronsUpDown />
                      {time(start)} – {time(end)}
                    </span>
                  </button>
                ),
            )}
          </div>
        </div>
      </div>
    </>
  )
}
