import { ChecklistLink } from './checklistField'
import { ItemLink, LinkedTitle } from './itemLink'
import { useRows } from './rows'
import { CheckTask, preventRepeatedEnter, rowDone } from './taskCheck'
import { useFormDraft, useLibrary, useStore, type FormDraft } from './store'
import { nameIssue, nameKey, shortcuts } from './catalogNames'
import { Fragment, useLayoutEffect, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Ellipsis,
  GripVertical,
  Hash,
  Inbox,
  Layers,
  NotebookPen,
  Repeat,
  ListTodo,
  ListFilter,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  Sun,
  Timer,
  Users,
  X,
} from 'lucide-react'
import { Dialog, IconButton } from './app/ui'
import { bundled } from './offline'
import {
  at,
  clockZone,
  dayEntry,
  isRoutine,
  nextMonth,
  plansFor,
  planOrder,
  upcomingPlans,
  type View,
  clockLabel,
  dateLabel,
  firstDate,
  fromISO,
  iso,
  isMissed,
  lastDate,
  name,
  range,
  time,
  today,
  type Item,
  type Plan,
} from './calendar'
import { ListColorPicker, ListDot, Origin } from './listMarker'
import { ListPicker } from './picker'
import { matchesTaskText, type List, type ListEdit, type SaveOutcome } from './records'
import type { SentEntry } from './attempt'
import { doneOn } from './deadlines'
import { instantAt } from './zoneTime'
import { DueDate } from './recurrence'
import { validColor } from './themes/presets'
import { Month } from './schedule'
import { usePreferences, type Field } from './preferences'
import { isKept, useKeptLists } from './keepOnList'
import { createdLabel, sortTasks, type Sort } from './listSort'
import { SortButton, SortStatus } from './sortMenu'
import type { EstimateScope } from './quickEstimates'
import { markInsertion, useTaskDrag } from './taskDrag'
import { taskLines } from './bulk'
import { SelectionBar, SelectMark, useSelectable, type Selection } from './selection'
import type { MenuContext } from './taskMenu'
import { viewSummary } from './viewRules'
import { ChooseTag } from './views'
import './organizer.css'

export type Destination = 'Lists' | 'Day' | 'Calendar'
export const todaysEntry = (i: Item) => dayEntry(i, today)
export const tagNames = (items: Item[]) => [...new Set(items.flatMap((x) => x.tags))].sort()
export const listMatch = (i: Item, list: string) =>
  !i.event && (list === i.list || list === 'All tasks' || (list === 'Unscheduled' && !i.plans.length))
export const tabs: Destination[] = ['Lists', 'Day', 'Calendar']
const statuses = ['Open', 'Done', 'All'] as const
export type TaskFilter = { status: (typeof statuses)[number]; query: string }
export type DayFilter = TaskFilter & { hasTimeSlot?: boolean }
export const openTasks: TaskFilter = { status: 'Open', query: '' }
export type Organize = {
  // The sort belongs to this visit to a list. Manual order stays in the plan.
  listKey: string
  listState: { current: TaskFilter & { key: string; top: number; task: string; sort?: Sort } }
  views: View[]
  active: View
  toggleFocus: () => void
  activeId: string
  custom: boolean
  openCustom: () => void
  hiddenLists: number
  chooseView: (v: View) => void
  items: Item[]
  lists: string[]
  selected: string
  tag: string
  /** The task to show in Lists. Each request is a new object. */
  jump?: { id: string }
  browse: (list: string, tag?: string, id?: string) => void
  newList: (list?: string) => void
  open: (i: Item, p?: Plan, options?: { showPlan?: boolean; field?: Field }) => void
  checklist: (i: Item) => void
  complete: (i: Item, p?: Plan) => void
  checkSession: (i: Item, p: Plan) => void
  history: (i: Item) => void
  skip: (i: Item) => void
  capture: {
    key: string
    entryScope: string
    identity: string
    quickSaves: ReturnType<typeof useQuickSaves>
    view?: View
    lists: List[]
    defaultList?: string
    /** Why the active view would hide a task entered here. */
    hidden?: string
    /** Reuse an unanswered request only for its matching draft. */
    add: (
      title: string,
      list: string,
      selectedList: string | undefined,
      tag: string | undefined,
      field: symbol,
      unconfirmed: SentEntry[],
      settled: (outcome: SaveOutcome) => boolean,
    ) => Promise<unknown>
    pending: { sent: SentEntry; arrived: boolean }[]
    /** Stop offering to repeat an entry. */
    end: (sent: SentEntry) => void
    /** Review several lines, starting with text that replaces the draft in quick entry. */
    several: (text: string, from: { draft: string; list: string }) => void
    /** The latest lines added from that review. */
    added?: { draft?: string }
  }
  selection: Selection
  estimating: boolean
  editEstimates: (scope: EstimateScope, opener: HTMLButtonElement) => void
  group: Pick<Parameters<typeof SelectionBar>[0], 'items' | 'zone' | 'busy' | 'save'>
  /** Start selecting at a task that is on screen. */
  select: (i: Item) => void
  duplicate: (i: Item) => void
  deleteTask: (i: Item) => void
  openView: (v?: View) => void
  reschedule: (entry: { i: Item; p?: Plan; planningDay?: number }) => void
  offer: (entries: { i: Item; p?: Plan }[], day: number) => void
  defer: (i: Item, p: Plan | undefined, week: boolean) => void
  save: (i: Item, message: string, target?: Plan) => void
  today: (i: Item) => void
  schedule: (i: Item, p?: Plan, planningDay?: number) => void
  remove: (i: Item, p: Plan) => void
  removalDisabled: (p: Plan) => boolean
  removeFromRow: (i: Item, p: Plan) => void
  calendar: (i?: Item, p?: Plan) => void
  order: (rows: Item[], source: Item, target: Item) => void
  move: (i: Item, list: string, draft?: FormDraft) => void
  more: (i: Item, context?: MenuContext) => void
  finish: (i: Item, p: Plan) => void
}
export function Destinations({
  selected,
  choose,
}: {
  selected: Destination
  choose: (dest: Destination) => void
}) {
  return (
    <nav className="destinations" aria-label="Main" data-bundled={bundled || undefined}>
      {tabs.map((d) => (
        <button key={d} aria-current={selected === d ? 'page' : undefined} onClick={() => choose(d)}>
          {d === 'Lists' ? <ListTodo /> : d === 'Day' ? <Sun /> : <CalendarDays />}
          {d}
        </button>
      ))}
    </nav>
  )
}
export function Browser({
  o,
  main,
  selectSource,
  keepOpen,
  quickAdd,
  children,
}: {
  o: Organize
  main: Destination
  selectSource: (list?: string) => void
  keepOpen?: () => void
  quickAdd?: (list: string) => void
  children?: ReactNode
}) {
  const [q, set] = useState('')
  const { device } = usePreferences()
  useEffect(() => set(''), [o.activeId])
  const ref = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<{ row: HTMLButtonElement; top: number }>()
  function pick(row: HTMLButtonElement, select: () => void) {
    if (keepOpen) setAnchor({ row, top: row.getBoundingClientRect().top })
    select()
    keepOpen?.()
  }
  // A long list of views can put the current source below the fold on
  // short phones. Reveal it once on opening, without moving focus.
  useLayoutEffect(() => {
    if (ref.current?.closest('#library.overlay'))
      ref.current.querySelector('.sourceRow[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [])
  useLayoutEffect(() => {
    // Compensate for wrapping badges or moving shortcuts once per tap,
    // even when picking the current row leaves navigation unchanged.
    if (!anchor?.row.isConnected) return
    const pane = anchor.row.closest<HTMLElement>('.sidebarScroll')
    if (pane) pane.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top
  }, [anchor])
  useLayoutEffect(() => {
    const rows = [...ref.current!.querySelectorAll<HTMLButtonElement>('.sourceRow')]
    const focus =
      rows.find((el) => el === document.activeElement) ??
      rows.find((el) => el.getAttribute('aria-current') === 'page') ??
      rows.find((el) => el.getAttribute('aria-pressed') === 'true') ??
      rows[0]
    rows.forEach((el) => (el.tabIndex = el === focus ? 0 : -1))
  })
  const query = nameKey(q)
  const lists = query ? o.lists.filter((l) => nameKey(l).includes(query)) : o.lists
  const { counts, tagCounts, tags } = useMemo(() => {
    const counts = new Map<string, number>()
    const tagCounts = new Map<string, number>()
    function increment(key: string) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    for (const i of o.items) {
      if (i.event) continue
      for (const t of i.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + (i.done ? 0 : 1))
      if (i.done) continue
      increment(i.list)
      increment('All tasks')
      if (!i.plans.length) increment('Unscheduled')
    }
    return { counts, tagCounts, tags: [...tagCounts.keys()].sort() }
  }, [o.items])
  function row(l: string, icon: ReactNode, src = false) {
    const count = counts.get(l) ?? 0
    const current = o.selected === l && (src || (main === 'Lists' && !o.tag))
    return (
      <button
        key={l}
        className="sourceRow grow"
        aria-label={l}
        aria-current={current ? 'page' : undefined}
        onClick={(e) => pick(e.currentTarget, () => (src ? selectSource(l) : o.browse(l)))}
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
  const overview = (
    <div key="overview" className="quick overview">
      {main === 'Day' && (
        <div className="sectionLabel">
          <b>Open in Lists</b>
        </div>
      )}
      {shortcuts.map((s, n) => row(s, [<Layers />, <Inbox />][n]))}
    </div>
  )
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
      <button
        type="button"
        className="focusSwitch"
        role="switch"
        aria-label="Focus"
        aria-checked={!!o.active.focus}
        onClick={o.toggleFocus}
      >
        <Star fill={o.active.focus ? 'currentColor' : 'none'} />
        <span className="grow">
          Focus<small>Starred only</small>
        </span>
        <span className="track" aria-hidden="true" />
      </button>
      <section className="quick contextShelf" aria-label="Views">
        <div className="sectionLabel">
          <b>Views</b>
          <IconButton label="Save a view" onClick={() => o.openView()}>
            <Plus />
          </IconButton>
        </div>
        {o.views.map((v) => (
          <Fragment key={v.id ?? v.name}>
            <div className="sideItem">
              <button
                className="sourceRow grow"
                aria-pressed={o.activeId === (v.id ?? v.name)}
                title={viewSummary(v)}
                onClick={(e) => pick(e.currentTarget, () => o.chooseView(v))}
              >
                {v.id ? <ListFilter /> : <Layers />}
                <span className="grow clip">{v.name}</span>
              </button>
              {v.id && (
                <IconButton label={'Edit ' + v.name + ' view'} onClick={() => o.openView(v)}>
                  <Pencil />
                </IconButton>
              )}
            </div>
            {!v.id && (
              <div className="sideItem">
                <button
                  className="sourceRow grow"
                  aria-haspopup="dialog"
                  aria-pressed={o.custom}
                  onClick={o.openCustom}
                >
                  <SlidersHorizontal />
                  <span className="grow clip">Custom filter…</span>
                </button>
              </div>
            )}
          </Fragment>
        ))}
      </section>
      {device === 'desktop' && children}
      {main === 'Lists' && overview}
      <section className="quick" aria-label="My lists">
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
        {main !== 'Lists' && !q && o.lists.length > 0 && (
          <button
            className="sourceRow"
            aria-current={shortcuts.includes(o.selected) ? 'page' : undefined}
            onClick={(e) => pick(e.currentTarget, () => selectSource())}
          >
            <Layers />
            All lists
          </button>
        )}
        {lists.map((l) => (
          <div key={l} className="sideItem">
            {row(l, <ListDot list={l} />, true)}
            {quickAdd && (
              <IconButton label={'Quick add to ' + l} onClick={() => quickAdd(l)}>
                <Plus />
              </IconButton>
            )}
          </div>
        ))}
        {!lists.length && <small>No matching lists</small>}
        {o.hiddenLists > 0 && (
          <button className="subtle" aria-haspopup="dialog" onClick={o.openCustom}>
            <SlidersHorizontal />
            {o.hiddenLists} {o.hiddenLists === 1 ? 'list' : 'lists'} hidden
          </button>
        )}
        <button className="subtle" onClick={() => o.newList()}>
          <Plus />
          Create list
        </button>
      </section>
      {device === 'phone' && children}
      {main === 'Day' && overview}
      {main !== 'Calendar' && tags.length > 0 && (
        <div className="quick tagShelf">
          <div className="sectionLabel">
            <b>{main === 'Day' ? 'Tags in Lists' : 'Tags'}</b>
          </div>
          {tags.map((t) => (
            <button
              key={t}
              aria-current={main === 'Lists' && o.tag === t ? 'page' : undefined}
              onClick={(e) => pick(e.currentTarget, () => o.browse('All tasks', t))}
            >
              <Hash />
              <span className="grow clip">{t}</span>
              <span className="count">{tagCounts.get(t)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
export function RowTitle({
  o,
  i,
  placement,
  onKeyDown,
  selected,
  planning,
}: {
  o: Organize
  i: Item
  planning?: boolean
  placement?: Plan
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>
  /** Set only while choosing several tasks. */
  selected?: boolean
}) {
  const timed = !planning && placement?.start != null
  return (
    <button
      className={timed ? 'agendaTitle' : 'listTitle'}
      role={selected === undefined ? undefined : 'checkbox'}
      aria-checked={selected}
      aria-description={i.focus ? 'Starred' : undefined}
      onKeyDownCapture={preventRepeatedEnter}
      onKeyDown={onKeyDown}
      onClick={() => o.open(i, placement, { showPlan: planning ? !!placement : timed })}
    >
      {i.event && <Users />}
      {i.title}
      {i.focus && <Star className="star" fill="currentColor" aria-hidden="true" />}
    </button>
  )
}
function RowAction({
  busy,
  action,
  task,
  icon,
  onClick,
}: {
  busy: boolean
  action: string
  task: Item
  icon: ReactNode
  onClick: () => void
}) {
  return (
    <IconButton disabled={busy} label={action + ' · ' + task.title} onClick={onClick}>
      {icon}
      <span>{action}</span>
    </IconButton>
  )
}
export function Source({ o, i }: { o: Organize; i: Item }) {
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
export function Estimate({ i }: { i: Item }) {
  if (i.estimateMinutes === undefined) return null
  return (
    <span className="estimate" title="Estimated effort">
      Est. {i.estimateMinutes} min
    </span>
  )
}
export function TaskTags({ o, i }: { o: Organize; i: Item }) {
  const { device } = usePreferences()
  const [expanded, expand] = useState(false)
  const more = device === 'phone' ? i.tags.length - 2 : 0
  const tags = more > 0 && !expanded ? i.tags.slice(0, 2) : i.tags
  return (
    <>
      {tags.map((t) => (
        <button
          key={t}
          className="tagLink"
          title={'Filter all lists by #' + t}
          onClick={() => o.browse('All tasks', t)}
        >
          #{t}
        </button>
      ))}
      {more > 0 && (
        <button
          className="tagMore"
          aria-expanded={expanded}
          aria-label={expanded ? 'Show fewer tags' : 'Show ' + more + ' more ' + (more === 1 ? 'tag' : 'tags')}
          onClick={() => expand(!expanded)}
        >
          {expanded ? 'Show fewer' : '+' + more}
        </button>
      )}
    </>
  )
}
function MoreActions({ o, i, placement }: { o: Organize; i: Item; placement?: Plan }) {
  return (
    <IconButton
      label={'Actions for ' + i.title + (placement?.start != null ? ' · ' + time(placement.start) : '')}
      aria-haspopup="menu"
      onClick={(e) => o.more(i, { placement, anchor: e.currentTarget, orderFrom: placement ? 'Day' : 'Lists' })}
    >
      <Ellipsis />
    </IconButton>
  )
}
function Placements({ o, i, kept }: { o: Organize; i: Item; kept: boolean }) {
  const entries = upcomingPlans(i)
    .filter((p) => !p.routine || p.day >= today)
    .sort((x, y) => x.day - y.day || (x.start ?? -1) - (y.start ?? -1))
  return (
    <div className="placements">
      {!entries.length && <span className="idle">{kept ? 'Kept on list' : 'Unscheduled'}</span>}
      {entries.map((p) => {
        const daily = p.start === null
        const date = p.day === today ? 'Today' : dateLabel(p.day)
        const text = daily ? date : date + ' · ' + time(p.start!)
        return (
          <span
            key={p.id}
            inert={o.selection.active}
            className={
              'placement ' + (daily ? 'dayBadge' : 'timedBadge') + (p.finished || doneOn(i, p) ? ' wasDone' : '')
            }
          >
            <button title={'Show ' + name(p.day) + ' on calendar'} onClick={() => o.calendar(i, p)}>
              {p.repeat ? <Repeat /> : daily ? <Sun /> : <Clock3 />}
              {text}
            </button>
            <IconButton
              label={
                (daily ? (p.day === today ? 'Remove from Today' : 'Remove from ' + date) : 'Unschedule ' + text) +
                ' · ' +
                i.title
              }
              disabled={o.removalDisabled(p)}
              onClick={() => o.removeFromRow(i, p)}
            >
              <X />
            </IconButton>
          </span>
        )
      })}
    </div>
  )
}
function ListItem({ i, o, rows, sort, kept }: { i: Item; o: Organize; rows: Item[]; sort?: Sort; kept: boolean }) {
  const { settings } = usePreferences()
  const nowEntry = todaysEntry(i)
  const ref = useRef<HTMLDivElement>(null)
  const selected = o.selection.active ? o.selection.ids.has(i.id) : undefined
  return (
    <div
      ref={ref}
      className={'library-row listTask' + (i.done ? ' checked' : '')}
      data-selected={selected}
      data-task={i.id}
      data-source={i.list}
      onDragOver={(e) => {
        if (!sort && e.dataTransfer.types.includes('application/x-planner-task')) {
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
        if (x && x !== i && !sort && o.lists.includes(o.selected)) o.order(rows, x, i)
      }}
    >
      <div className="taskInfo">
        <span
          className="reorder"
          title={sort ? 'Drag to move to another list' : 'Drag to reorder or move to another list'}
          draggable={!o.group.busy && o.lists.includes(o.selected)}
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
        {selected === undefined ? (
          <CheckTask i={i} busy={o.group.busy} check={() => o.complete(i)} />
        ) : (
          <SelectMark checked={selected} />
        )}
      </div>
      <div className="taskBody">
        <div className="taskSummary">
          <LinkedTitle item={o.selection.active ? { ...i, url: '' } : i}>
            <RowTitle o={o} i={i} selected={selected} />
          </LinkedTitle>
          <div className="itemMeta" inert={o.selection.active}>
            {i.notes && (
              <button className="noteIcon" aria-label={'Notes for ' + i.title} onClick={() => o.open(i)}>
                <NotebookPen />
              </button>
            )}
            <ChecklistLink i={i} open={() => o.checklist(i)} />
            {settings.showListNames && o.selected !== i.list && <Source o={o} i={i} />}
            {settings.showTags && i.tags.length > 0 && <TaskTags o={o} i={i} />}
            {settings.showEstimates && <Estimate i={i} />}
            <DueDate i={i} />
            {sort?.by === 'created' && <span className="dueText">{createdLabel(i.createdAt, settings.zone)}</span>}
          </div>
        </div>
        <Placements o={o} i={i} kept={kept} />
      </div>
      <div className="rowTools" inert={o.selection.active}>
        {!i.done && !nowEntry && (
          <RowAction
            busy={o.group.busy}
            action="Add to Today"
            task={i}
            icon={<Sun />}
            onClick={() => o.today(i)}
          />
        )}
        <MoreActions o={o} i={i} />
      </div>
    </div>
  )
}
type QuickSave = {
  draft: string
  title: string
  send: () => Promise<boolean>
}

// One queue per paired Workspace. Navigating can retire the input while
// submissions to the original list or day are still waiting their turn.
export function useQuickSaves() {
  const { busy } = useStore()
  const [queue, setQueue] = useState<QuickSave[]>([])
  const [paused, pause] = useState(false)
  const running = useRef(false)
  const next = queue[0]
  // Queued callbacks must not retain earlier jobs and their planner data.
  const controls = useMemo(
    () => ({
      enqueue: (entry: QuickSave) => setQueue((entries) => [...entries, entry]),
      retry: () => pause(false),
      dismiss: () => {
        setQueue((entries) => entries.slice(1))
        pause(false)
      },
    }),
    [],
  )
  useEffect(() => {
    if (!next || paused || busy || running.current) return
    running.current = true
    void next.send().then((finished) => {
      running.current = false
      if (finished) controls.dismiss()
      else pause(true)
    })
  }, [next, paused, busy, controls])

  return {
    ...controls,
    drafts: queue.map((entry) => entry.draft),
    refused: paused && next?.title,
  }
}

function QuickEntry({ capture, onAdded }: { capture: Organize['capture']; onAdded?: () => void }) {
  const { view, lists, defaultList, hidden, added, quickSaves, add } = capture
  const input = useRef<HTMLInputElement>(null)
  const [text, set] = useState('')
  const [preferred, assign] = useState<{ scope?: string; list: string; explicit?: string }>()
  const scope = capture.key
  const [choosing, choose] = useState(false)
  const { busy, fault } = useStore()
  // Unanswered saves that have arrived can still be repeated from this
  // field until it clears. A replacement field starts fresh, but leaves
  // the global Retry available for the last save.
  const [field] = useState(() => Symbol())
  const empty = !text.trim()
  useEffect(() => {
    for (const { sent, arrived } of capture.pending) {
      if (arrived && (sent.field === field ? empty : sent.retry !== fault?.retry)) capture.end(sent)
    }
  }, [capture.pending, field, empty, fault?.retry])
  const unconfirmed = capture.pending
    .filter(({ sent, arrived }) => sent.scope === capture.entryScope && (!arrived || sent.field === field))
    .map(({ sent }) => sent)
  // A list renamed elsewhere stays the destination.
  const chosen = preferred?.scope === scope ? preferred : undefined
  const list = lists.find((l) => l.id === chosen?.list) ?? lists.find((l) => l.name === defaultList)

  // Only an explicit list change creates a new draft. The view can change
  // its default list or required tags while the original reply is missing.
  const selectedList = chosen?.explicit
  const draft = JSON.stringify([capture.identity, text, selectedList])
  const live = useRef<string>(undefined)
  useLayoutEffect(() => {
    live.current = draft
    return () => {
      live.current = undefined
    }
  }, [draft])

  const submitted = quickSaves.drafts.includes(draft)
  function create(choice?: string) {
    const title = text.trim()
    if (!title || !list || submitted) return
    if (!choice && view?.tagsAny && view.tagsAny.length > 1) return choose(true)
    choose(false)
    // Every Enter captures its own title, destination and settings. Keep the
    // text selected for recovery so typing immediately starts the next title.
    input.current?.select()
    const send = async () => {
      let unknown = false
      const saved = await add(title, list.name, selectedList, choice, field, unconfirmed, (outcome) => {
        unknown = outcome === 'unknown'
        if (live.current !== draft) return false
        if (unknown) assign({ scope, list: list.id, explicit: selectedList })
        if (outcome === 'saved') {
          set('')
          onAdded?.()
        }
        return true
      })
      // A lost reply already has its own Retry with the original operation.
      // A refusal needs a fresh attempt if the title has left the field.
      return !!saved || unknown || live.current === draft
    }
    quickSaves.enqueue({ draft, title, send })
  }
  const handled = useRef(added)
  useEffect(() => {
    if (!added || handled.current === added) return
    handled.current = added
    // Lines started from search leave an unrelated draft here alone.
    set((current) => (current === added.draft ? '' : current))
    onAdded?.()
  }, [added])

  if (!list) return <p>This view excludes every list. Edit the view or create a list to add tasks.</p>
  return (
    <>
      {choosing && view?.tagsAny && (
        <ChooseTag choices={view.tagsAny} close={() => choose(false)} choose={create} />
      )}
      <form
        className="entryInput"
        onSubmit={(e) => {
          e.preventDefault()
          input.current?.focus()
          create()
        }}
      >
        <Plus />
        <input
          ref={input}
          aria-label="New task"
          value={text}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if ((busy || quickSaves.drafts.length) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              create()
            }
          }}
          onPaste={(e) => {
            const { value, selectionStart, selectionEnd } = e.currentTarget
            const pasted = e.clipboardData.getData('text/plain')
            const next = value.slice(0, selectionStart ?? 0) + pasted + value.slice(selectionEnd ?? 0)
            // A single line, even with a trailing break, pastes as usual.
            if (taskLines(next).lines.length < 2) return
            e.preventDefault()
            const alreadySent = submitted || unconfirmed.some((entry) => entry.title === value.trim())
            capture.several(alreadySent ? pasted : next, { draft: value, list: list.name })
          }}
          placeholder={lists.length === 1 ? 'Add a task to ' + list.name : 'Add a task'}
        />
        {lists.length > 1 && (
          <ListPicker
            compact
            label="Save in list"
            lists={lists}
            value={list.id}
            onChange={(id) => assign({ scope, list: id, explicit: id })}
          />
        )}
        <button type="submit" disabled={!text.trim() || busy || submitted}>
          Add
        </button>
      </form>
      {quickSaves.refused && (
        <div className="row">
          <button className="subtle grow clip" disabled={busy} onClick={quickSaves.retry}>
            Retry adding {quickSaves.refused}
          </button>
          {quickSaves.drafts.length > 1 && <small role="status">{quickSaves.drafts.length - 1} waiting</small>}
          <IconButton label={'Dismiss retry for ' + quickSaves.refused} onClick={quickSaves.dismiss}>
            <X />
          </IconButton>
        </div>
      )}
      {capture.pending.map(
        ({ sent, arrived }) =>
          !arrived &&
          sent.retry &&
          sent.retry !== fault?.retry && (
            <div key={sent.id} className="row">
              <button className="subtle grow clip" disabled={busy} onClick={sent.retry}>
                Retry adding {sent.title}
              </button>
              <IconButton label={'Dismiss retry for ' + sent.title} onClick={() => capture.end(sent)}>
                <X />
              </IconButton>
            </div>
          ),
      )}
      {hidden && <small className="entryHint">{hidden}</small>}
    </>
  )
}

function taskPredicate({ status, query }: TaskFilter) {
  const text = nameKey(query)
  // On a dated list, a repeating task is done once its date is settled.
  return (i: Item, p?: Plan) =>
    (i.event || status === 'All' || (status === 'Done') === rowDone(i, p)) && (!text || matchesTaskText(i, text))
}

function TaskFilters({
  value,
  change,
  children,
}: {
  value: TaskFilter
  change: (next: TaskFilter) => void
  children?: ReactNode
}) {
  return (
    <div className="row taskFilters">
      <div className="segment" role="group" aria-label="Task status">
        {statuses.map((status) => (
          <button key={status} aria-pressed={status === value.status} onClick={() => change({ ...value, status })}>
            {status}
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
          value={value.query}
          onChange={(e) => change({ ...value, query: e.target.value })}
        />
      </label>
      {children}
    </div>
  )
}

// If an action removes the focused row, continue at its position. A
// background refresh or a move into another form must not take focus.
function useTaskFocus(region: React.RefObject<HTMLDivElement | null>, rows: Item[], selecting: boolean) {
  const pending = useRef<{ index: number; id: string } | undefined>(undefined)
  useLayoutEffect(() => {
    const group = region.current
    const target = pending.current
    if (!group || !target) return
    const focused = document.activeElement?.closest<HTMLElement>('[data-task], [data-day-entry]')
    if (
      selecting ||
      (document.activeElement !== document.body &&
        (focused?.dataset.task ?? focused?.dataset.dayEntry) !== target.id)
    ) {
      pending.current = undefined
      return
    }
    if (rows.some((i) => i.id === target.id)) return
    pending.current = undefined
    if (document.activeElement !== document.body) return
    const remaining = group.querySelectorAll<HTMLButtonElement>('.listTitle')
    const next =
      remaining[Math.min(target.index, remaining.length - 1)] ??
      group.closest('.pageBody')?.querySelector<HTMLButtonElement>('.taskFilters [aria-pressed=true]')
    next?.focus()
  })
  return (index: number) => {
    if (rows[index]) pending.current = { index, id: rows[index].id }
  }
}

export function listRows({ items, selected, tag }: Organize) {
  return items.filter((i) => listMatch(i, selected) && (!tag || i.tags.includes(tag)))
}

export function filteredTasks(rows: Item[], filters: TaskFilter) {
  const matches = taskPredicate(filters)
  return rows.filter((i) => matches(i))
}

function EstimateButton({ o, disabled, scope }: { o: Organize; disabled: boolean; scope: () => EstimateScope }) {
  return (
    <IconButton
      label="Edit estimates"
      className="icon editEstimates"
      disabled={disabled || o.group.busy || o.selection.active}
      onClick={(e) => o.editEstimates(scope(), e.currentTarget)}
    >
      <Timer />
    </IconButton>
  )
}

function FocusEmpty({ o, kind = 'tasks', filtered }: { o: Organize; kind?: string; filtered: boolean }) {
  const label = o.lists.includes(o.selected) ? o.selected : o.active.name
  return (
    <div className="quietState">
      <Star />
      <h3>
        {filtered ? 'No matching starred' : 'No starred'} {kind}
        {label === 'Everything' ? '' : ' in ' + label}
      </h3>
      <button
        className="border"
        onClick={() => {
          o.toggleFocus()
          document.querySelector<HTMLButtonElement>('.topbar .focusToggle')?.focus({ preventScroll: true })
        }}
      >
        Turn off Focus
      </button>
    </div>
  )
}

export function TaskLists({ o, restoreFocus }: { o: Organize; restoreFocus: boolean }) {
  const viewKey = o.listKey
  const previous = o.listState.current
  const returning = previous.key === viewKey
  const scroll = useRef<HTMLDivElement>(null)
  const [filters, setFilters] = useState<TaskFilter>(
    returning ? { query: previous.query, status: previous.status } : openTasks,
  )
  const { query: q, status } = filters
  const [sort, setSort] = useState(returning || !previous.key ? previous.sort : undefined)
  // Revealing a task in the same list clears its filters. The sort and quick entry stay.
  const [jump, follow] = useState(o.jump)
  if (jump !== o.jump) {
    follow(o.jump)
    if (o.jump) setFilters(openTasks)
  }
  useLayoutEffect(() => {
    const s = o.listState.current
    if (s.key === viewKey) {
      scroll.current!.scrollTop = s.top
      // A shortcut can remount Lists behind the still-active sidebar.
      if (!restoreFocus) return
      const row = Array.from(scroll.current!.querySelectorAll<HTMLElement>('[data-task]')).find(
        (el) => el.dataset.task === s.task,
      )
      row?.querySelector<HTMLElement>('.listTitle')?.focus({ preventScroll: true })
    } else {
      o.listState.current = { key: viewKey, query: '', status: 'Open', top: 0, task: '' }
    }
  }, [])
  useLayoutEffect(() => {
    // A list or tag renamed elsewhere keeps its place under the new name.
    o.listState.current.key = viewKey
    o.listState.current.status = status
    o.listState.current.query = q
    o.listState.current.sort = sort
  }, [q, status, sort, viewKey, jump])
  const named = o.lists.includes(o.selected)
  const keptLists = useKeptLists()
  const { settings } = usePreferences()
  const rows = useMemo(() => listRows(o), [o.items, o.selected, o.tag])
  // Inviting a new task is no help when the view would hide it.
  const emptyInView = !rows.length && o.active.name !== 'Everything' && (named || !!o.capture.hidden)
  const active = rows.filter((x) => !x.done)
  const filtered = useMemo(() => sortTasks(filteredTasks(rows, filters), sort), [rows, filters, sort])
  const selecting = o.selection.active
  const entries = useRows('.listTask', '.listTitle', [
    filtered,
    selecting,
    settings.showListNames,
    settings.showTags,
    settings.showEstimates,
    today,
  ])
  const region = entries.ref
  const drag = useTaskDrag(o.items, JSON.stringify([status, q, sort]))
  const recover = useTaskFocus(region, filtered, selecting)
  const selectable = useSelectable(region, o.selection, filtered, settings.singleKeys)
  // A jump is consumed once. Returning to Lists restores the user's scroll position.
  const revealed = useRef(returning ? jump : undefined)
  useLayoutEffect(() => {
    if (!jump || revealed.current === jump) return
    const row = region.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(jump.id)}"]`)
    if (!row && status === 'Open' && rows.some((i) => i.id === jump.id && i.done))
      return setFilters((f) => ({ ...f, status: 'All' }))
    revealed.current = jump
    if (!row) return
    row.scrollIntoView({ block: 'nearest' })
    if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches)
      row.animate(
        [{ backgroundColor: 'var(--today-bg)' }, { backgroundColor: 'var(--today-bg)', offset: 0.35 }],
        1200,
      )
  })
  return (
    <>
      <div
        className="scroll catalog"
        inert={o.estimating}
        ref={scroll}
        onScroll={(e) => {
          o.listState.current.top = e.currentTarget.scrollTop
        }}
      >
        <div className="pageBody" {...selectable}>
          <div className="catalogHead">
            <div className="row">
              <div className="row grow">
                <h1>
                  {o.tag ? (
                    <>
                      <Hash />
                      {o.tag}
                    </>
                  ) : named ? (
                    <>
                      <ListDot list={o.selected} />
                      {o.selected}
                    </>
                  ) : (
                    o.selected
                  )}
                </h1>
                {named && !o.tag && (
                  <IconButton label="Edit list" onClick={() => o.newList(o.selected)}>
                    <Pencil />
                  </IconButton>
                )}
              </div>
              {o.tag && (
                <button className="border" onClick={() => o.browse('All tasks')}>
                  <X />
                  Clear tag
                </button>
              )}
              <EstimateButton
                o={o}
                disabled={!filtered.length}
                scope={() => ({
                  title: o.tag ? '#' + o.tag : o.selected,
                  showSource: !named && settings.showListNames,
                  groups: [{ rows: filtered.map((i) => ({ i })) }],
                })}
              />
            </div>
            <small>
              {o.tag ? 'Across matching lists · ' : ''}
              {active.length} open · {active.filter((x) => !x.plans.length).length} unscheduled
              {named && !o.tag && keptLists.has(o.selected) && ' · Kept on list'}
            </small>
          </div>
          <QuickEntry
            key={o.capture.key}
            capture={o.capture}
            onAdded={() => setFilters((active) => (active === filters ? openTasks : active))}
          />
          <TaskFilters value={filters} change={setFilters}>
            <SortButton sort={sort} change={setSort} />
          </TaskFilters>
          {sort && <SortStatus sort={sort} change={setSort} />}
          <div className="listCols">
            <span />
            <span>Task</span>
            <span>Plan</span>
          </div>
          <div
            className={
              'entries' + (named ? '' : ' combined') + (sort ? ' sorted' : '') + (selecting ? ' selecting' : '')
            }
            ref={region}
            onPointerDown={(e) => {
              if (named && !sort && !o.group.busy) drag(e, filtered, o.order)
            }}
            onClickCapture={(e) => {
              const el = (e.target as HTMLElement).closest<HTMLElement>('[data-task]')
              if (el && (e.target as HTMLElement).closest('.doTask'))
                recover(filtered.findIndex((x) => x.id === el.dataset.task))
            }}
            onFocus={(e) => {
              const row = e.target.closest<HTMLElement>('[data-task]')
              if (!row) return
              o.listState.current.task = row.dataset.task!
              entries.onFocus(e)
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
                  if (named && arrow && !o.group.busy) o.order(filtered, i, filtered[next])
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
              if (o.group.busy && (key === ' ' || key === 't')) return
              recover(index)
              if (key === ' ') o.complete(i)
              else if (key === 's') {
                if (!i.done) o.schedule(i)
              } else if (key === 't') {
                if (!i.done && !todaysEntry(i)) o.today(i)
              } else if (key === 'd' && !i.done) {
                const p = upcomingPlans(i)
                  .filter((p) => !p.finished)
                  .sort((a, b) => a.day - b.day)[0]
                if (p) o.open(i, p)
                else o.more(i, { orderFrom: 'Lists' })
              } else o.more(i, { orderFrom: 'Lists', moveOnly: key === 'm' })
            }}
          >
            {filtered.map((i) => (
              <ListItem key={i.id} i={i} o={o} rows={filtered} sort={sort} kept={isKept(i, keptLists)} />
            ))}
            {!filtered.length &&
              (o.active.focus ? (
                <FocusEmpty
                  o={o}
                  filtered={
                    !!q.trim() || status === 'Done' || !!o.tag || o.selected === 'Unscheduled' || rows.length > 0
                  }
                />
              ) : (
                <div className="quietState">
                  <ListTodo />
                  <h3>
                    {emptyInView
                      ? `No tasks ${named ? `in ${o.selected} ` : ''}match ${o.active.name}.`
                      : q
                        ? 'No matching tasks'
                        : status === 'Done'
                          ? 'No completed tasks'
                          : 'No tasks here yet'}
                  </h3>
                  <small>
                    {emptyInView
                      ? `Choose Everything to see ${named ? 'the whole list' : 'all tasks'}.`
                      : q
                        ? 'Try a different title, list or tag.'
                        : 'Add a task above, with no date required.'}
                  </small>
                </div>
              ))}
          </div>
        </div>
      </div>
      {selecting && <SelectionBar selection={o.selection} rows={filtered} {...o.group} />}
    </>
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
        <Dialog title="Choose date" close={() => showMonth(null)} dismissOnBackdrop>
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

function DayDetails({ i, entry, date }: { i: Item; entry?: Plan; date: number }) {
  return (
    <>
      {entry?.alert && (
        <span className="dueText" title="Day list reminder">
          <Bell aria-label="Day list reminder" />
          {clockLabel(entry.alert)}
        </span>
      )}
      {entry && isRoutine(entry) && (
        <span className="routineMark">
          <Repeat />
          {entry.repeat ? entry.repeat[0].toUpperCase() + entry.repeat.slice(1) : 'Routine'}
        </span>
      )}
      <DueDate i={i} date={date} />
    </>
  )
}

export function agendaRows(items: Item[], date: number, taskFilter: DayFilter) {
  const all = plansFor(items, date, date)
  const matchesTask = taskPredicate(taskFilter)
  // A skipped clock time can resolve after a later wall time. Use the same
  // order for the displayed rows and the session carrying the Day details.
  const timed = all
    .filter((x) => x.p.start !== null)
    .map(({ i, p }) => ({ i, p, at: instantAt(clockZone, p.day, p.start!) }))
    .sort((a, b) => a.at - b.at || planOrder(a.p, b.p))
  // Keep the stored Day list intact. Only a session visible on this date
  // takes its task out of the untimed section of the agenda.
  const firstSession = new Map<string, Plan>()
  for (const { i, p } of timed) if (!firstSession.has(i.id)) firstSession.set(i.id, p)
  const untimed = all.filter((x) => x.p.start === null)
  const dayEntries = new Map(untimed.map(({ i, p }) => [i.id, p]))
  // Decide membership before narrowing the agenda. Hiding the timed side
  // must not bring back the Day entry of a task with a session today.
  const blocks = taskFilter.hasTimeSlot === false ? [] : timed.filter(({ i, p }) => matchesTask(i, p))
  const standalone = taskFilter.hasTimeSlot ? [] : untimed.filter(({ i }) => !firstSession.has(i.id))
  const doneCount = standalone.filter(({ i, p }) => doneOn(i, p)).length
  const daily = standalone
    .filter(({ i, p }) => matchesTask(i, p))
    .sort((a, b) => Number(doneOn(a.i, a.p)) - Number(doneOn(b.i, b.p)) || planOrder(a.p, b.p))
  const rows = daily.map(({ i }) => i)
  const isDone = (i: Item) => doneOn(i, dayEntries.get(i.id))
  const active = rows.filter((i) => !isDone(i))
  const completed = rows.filter(isDone)
  const group = (i: Item) => (isDone(i) ? completed : active)
  return { blocks, firstSession, dayEntries, standalone, doneCount, daily, rows, group }
}

export function DayAgenda({
  o,
  date,
  chooseDay,
  showSource,
  taskFilter,
  setTaskFilter,
  planning,
}: {
  o: Organize
  date: number
  chooseDay: (date: number) => void
  showSource: boolean
  taskFilter: DayFilter
  setTaskFilter: (next: DayFilter) => void
  planning: ReactNode
}) {
  const entries = useRows('.agendaTask', '.listTitle')
  const agenda = useRows('.agendaRow', '.agendaTitle')
  const {
    settings: { singleKeys, showTags, showEstimates },
  } = usePreferences()
  const { blocks, firstSession, dayEntries, standalone, doneCount, daily, rows, group } = agendaRows(
    o.items,
    date,
    taskFilter,
  )
  const completing = useTaskFocus(entries.ref, rows, o.selection.active)
  const drag = useTaskDrag(o.items, JSON.stringify([date, taskFilter.status, taskFilter.query]))
  const timedOnly = taskFilter.hasTimeSlot === true
  const filters = <TaskFilters value={taskFilter} change={setTaskFilter} />
  const noTasks = !daily.length && !blocks.some(({ i }) => !i.event)
  const label = date === today ? 'Today' : name(date)
  const keyFor = (i: Item, p: Plan) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.altKey) {
      if (p.start === null && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        const peers = group(i)
        const destination = peers[peers.indexOf(i) + (e.key === 'ArrowUp' ? -1 : 1)]
        if (!e.repeat && destination && !o.group.busy) o.order(peers, i, destination)
      }
      return
    }
    const key = e.key.toLowerCase()
    if (!singleKeys && key.length === 1 && key !== ' ') return
    if (!['s', 'd', 'm', 't', '.', ' ', 'contextmenu'].includes(key) && !(e.shiftKey && key === 'f10')) return
    e.preventDefault()
    if (e.repeat || (o.group.busy && (key === ' ' || key === 't'))) return
    if (i.event) o.open(i, p)
    else if (key === ' ') {
      if (p.start !== null) return o.checkSession(i, p)
      if (taskFilter.status !== 'All') completing(rows.indexOf(i))
      o.complete(i, p)
    } else if (key === 's' && p.start === null && !i.done) o.schedule(i, p)
    else if (key === 's' || key === 'd') o.open(i, p)
    else if (key === 't') {
      if (!i.done && !todaysEntry(i)) o.today(i)
    } else o.more(i, { placement: p, orderFrom: 'Day', moveOnly: key === 'm' })
  }
  const selecting = o.selection.active
  const selectable = useSelectable(entries.ref, o.selection, rows, singleKeys)
  return (
    <>
      <div className="scroll catalog" inert={o.estimating} data-remember-scroll={'agenda-' + date}>
        <div className="pageBody dayPage">
          <div className="row wrap catalogHead">
            <DayPicker date={date} choose={chooseDay} />
            <EstimateButton
              o={o}
              disabled={noTasks}
              scope={() => ({
                title: name(date),
                showSource,
                groups: [
                  { name: 'Day list', rows: daily },
                  { name: 'On the calendar', rows: blocks },
                ],
              })}
            />
          </div>
          {!selecting && planning}
          <div className="dayLayout">
            {!timedOnly && (
              <div {...entries} {...selectable}>
                <header className="row groupTitle">
                  <ListTodo />
                  <h2>Day list</h2>
                  <span className="count grow">
                    {standalone.length - doneCount} open{doneCount > 0 && ' · ' + doneCount + ' done'}
                  </span>
                </header>
                <QuickEntry key={o.capture.key} capture={o.capture} />
                {filters}
                <div
                  data-day={date}
                  data-drop="list"
                  className={'dayEntries' + (selecting ? ' selecting' : '')}
                  onPointerDown={(e) => !o.group.busy && drag(e, rows, o.order)}
                  onClickCapture={(e) => {
                    const button = (e.target as Element).closest('.doTask, .rowTools button')
                    const id = button?.closest<HTMLElement>('[data-day-entry]')?.dataset.dayEntry
                    if (id) completing(rows.findIndex((i) => i.id === id))
                  }}
                >
                  {daily.map(({ i, p }) => (
                    <div
                      key={p.id}
                      data-owner={i.id}
                      data-placement={p.id}
                      data-before={p.id}
                      data-day-entry={i.id}
                      data-source={i.list}
                      data-selected={selecting ? o.selection.ids.has(i.id) : undefined}
                      className={'agendaTask ' + (doneOn(i, p) ? 'checked' : '')}
                    >
                      <div className="taskInfo">
                        {group(i).length > 1 && (
                          <span className="reorder" title="Drag to reorder this Day list">
                            <GripVertical />
                          </span>
                        )}
                        {selecting ? (
                          <SelectMark checked={o.selection.ids.has(i.id)} />
                        ) : (
                          <CheckTask i={i} p={p} busy={o.group.busy} check={() => o.complete(i, p)} />
                        )}
                      </div>
                      <div className="agendaSummary">
                        <LinkedTitle item={o.selection.active ? { ...i, url: '' } : i}>
                          <RowTitle
                            o={o}
                            i={i}
                            placement={p}
                            onKeyDown={keyFor(i, p)}
                            selected={selecting ? o.selection.ids.has(i.id) : undefined}
                          />
                        </LinkedTitle>
                        {(showSource ||
                          (showTags && i.tags.length > 0) ||
                          (showEstimates && i.estimateMinutes !== undefined) ||
                          isRoutine(p) ||
                          p.alert ||
                          i.due !== null ||
                          i.checklist.length > 0) && (
                          <div className="itemMeta" inert={o.selection.active}>
                            <ChecklistLink i={i} open={() => o.checklist(i)} />
                            {showSource && <Source o={o} i={i} />}
                            {showTags && i.tags.length > 0 && <TaskTags o={o} i={i} />}
                            {showEstimates && <Estimate i={i} />}
                            <DayDetails date={date} i={i} entry={p} />
                          </div>
                        )}
                      </div>
                      <div className="rowTools" inert={o.selection.active}>
                        <RowAction
                          busy={o.removalDisabled(p)}
                          action={'Remove from ' + label}
                          task={i}
                          icon={<X />}
                          onClick={() => o.removeFromRow(i, p)}
                        />
                        <MoreActions o={o} i={i} placement={p} />
                      </div>
                    </div>
                  ))}
                </div>
                {!standalone.length && blocks.some(({ i }) => dayEntries.has(i.id)) && (
                  <p className="muted quietState">All Day list tasks are on the calendar.</p>
                )}
                {noTasks && o.active.focus ? (
                  <FocusEmpty
                    o={o}
                    filtered={
                      !!taskFilter.query.trim() ||
                      taskFilter.status === 'Done' ||
                      taskFilter.hasTimeSlot != null ||
                      standalone.length > 0
                    }
                  />
                ) : noTasks && taskFilter.hasTimeSlot === false ? (
                  <p className="muted quietState">No matching Day tasks without a time slot.</p>
                ) : (
                  noTasks &&
                  (taskFilter.query.trim() || taskFilter.status === 'Done' || doneCount > 0) && (
                    <p className="muted quietState">
                      {taskFilter.query.trim()
                        ? 'No matching tasks'
                        : taskFilter.status === 'Done'
                          ? 'No completed tasks'
                          : 'No open tasks'}
                    </p>
                  )
                )}
              </div>
            )}
            {(timedOnly || blocks.length > 0) && (
              <div {...agenda}>
                <header className="row groupTitle">
                  <Clock3 />
                  <h2 className="grow">On the calendar</h2>
                  <button onClick={() => o.calendar()}>
                    Calendar
                    <ArrowRight />
                  </button>
                </header>
                {timedOnly && filters}
                {!blocks.length &&
                  (o.active.focus ? (
                    <FocusEmpty o={o} kind="sessions or appointments" filtered />
                  ) : (
                    <p className="muted quietState">No matching sessions or appointments.</p>
                  ))}
                {blocks.map(({ i, p }) => (
                  <div
                    key={p.id}
                    data-owner={i.id}
                    data-placement={p.id}
                    data-appointment={p.id}
                    className={
                      'agendaRow ' +
                      (isMissed(i, p) ? 'over' : i.event ? 'appt' : 'work') +
                      (rowDone(i, p) ? ' checked' : '')
                    }
                  >
                    <div className="row sessionHeading">
                      {!i.event && (
                        <CheckTask i={i} p={p} busy={o.group.busy} check={() => o.checkSession(i, p)} />
                      )}
                      <RowTitle o={o} i={i} placement={p} onKeyDown={keyFor(i, p)} />
                      <ItemLink item={i} />
                      {!i.event && <MoreActions o={o} i={i} placement={p} />}
                    </div>
                    <div className="itemMeta">
                      <small>
                        {range(p.start!, p.minutes, p.day)}
                        {p.finished ? ' · Finished' : isMissed(i, p) ? ' · Missed' : ''}
                      </small>
                      {showSource && (i.event ? <Origin list={i.list} /> : <Source o={o} i={i} />)}
                      {!i.event && <ChecklistLink i={i} open={() => o.checklist(i)} />}
                      {!i.event && showTags && i.tags.length > 0 && <TaskTags o={o} i={i} />}
                      {showEstimates && <Estimate i={i} />}
                      {!i.event && firstSession.get(i.id) === p && (
                        <DayDetails date={date} i={i} entry={dayEntries.get(i.id)} />
                      )}
                      <span className="sessionActions">
                        {!i.event && (
                          <button disabled={o.removalDisabled(p)} onClick={() => o.removeFromRow(i, p)}>
                            Unschedule
                          </button>
                        )}
                        <IconButton label={'Show ' + i.title + ' on calendar'} onClick={() => o.calendar(i, p)}>
                          <ChevronRight />
                        </IconButton>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      {selecting && <SelectionBar selection={o.selection} rows={rows} day={date} {...o.group} />}
    </>
  )
}
export function ListDialog({
  usedIn,
  remove,
  order,
  atStart,
  atEnd,
  previous,
  stale,
  save,
  close,
}: {
  previous?: List
  stale: boolean
  usedIn: string[]
  remove?: (draft: FormDraft) => void
  order?: (offset: number, draft: FormDraft) => void
  atStart: boolean
  atEnd: boolean
  save: (edit: ListEdit, draft: FormDraft) => void
  close: () => void
}) {
  const { busy, catalog } = useLibrary()
  const [value, set] = useState(previous?.name ?? '')
  const [color, setColor] = useState(previous?.color ?? '')
  const [keep, setKeep] = useState(previous?.keep_on_list ?? false)
  const [exclude, setExclude] = useState(previous?.exclude_from_search ?? false)
  const draft = useFormDraft(value, color, keep, exclude)
  const name = value.trim()
  const issue = nameIssue('lists', name, catalog, previous?.id)
  const dirty =
    !previous ||
    name !== previous.name ||
    color !== previous.color ||
    keep !== previous.keep_on_list ||
    exclude !== previous.exclude_from_search
  const canSave = draft.matches() || (!stale && dirty && !!name && !issue && (!color || validColor(color)))
  return (
    <Dialog title={previous ? 'Edit list' : 'New list'} close={close} locked={busy}>
      <form
        inert={busy}
        aria-busy={busy}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (canSave && !draft.retryUnchanged())
            save({ name, color, keep_on_list: keep, exclude_from_search: exclude }, draft)
        }}
      >
        <label>
          List name
          <input autoFocus placeholder="Ideas" value={value} onChange={(e) => set(e.target.value)} />
        </label>
        {issue && <small className="danger">{issue}</small>}
        <ListColorPicker name={name} color={color} change={setColor} />
        <div>
          <label className="check">
            <input
              type="checkbox"
              checked={keep}
              onChange={(e) => setKeep(e.target.checked)}
              aria-describedby="keepListHint"
            />
            Keep tasks on this list
          </label>
          <small id="keepListHint">Leaves them out of Unscheduled in Calendar. You can still schedule them.</small>
        </div>
        <div>
          <label className="check">
            <input
              type="checkbox"
              checked={exclude}
              onChange={(e) => setExclude(e.target.checked)}
              aria-describedby="excludeListHint"
            />
            Exclude items from global search by default
          </label>
          <small id="excludeListHint">
            The list name stays searchable. Choose Include excluded lists in search to find its items.
          </small>
        </div>
        {stale && <small role="alert">This list changed elsewhere. Reopen it to edit the latest version.</small>}
        {previous && (
          <>
            {order && (
              <div className="fields">
                <button
                  className="border"
                  type="button"
                  disabled={!draft.matches('up') && (atStart || dirty || stale)}
                  onClick={() => order(-1, draft)}
                >
                  <ArrowUp />
                  Move up
                </button>
                <button
                  className="border"
                  type="button"
                  disabled={!draft.matches('down') && (atEnd || dirty || stale)}
                  onClick={() => order(1, draft)}
                >
                  <ArrowDown />
                  Move down
                </button>
              </div>
            )}
            {remove ? (
              <button
                type="button"
                className="danger"
                disabled={stale && !draft.matches('delete')}
                onClick={() => remove(draft)}
              >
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
          <button className="primary" disabled={!canSave}>
            {previous ? 'Save' : 'Create list'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
