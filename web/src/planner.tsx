import {
  Browser,
  Destinations,
  ListDialog,
  Scheduler,
  TaskActions,
  TaskLists,
  Today,
  shortcuts,
  tabs,
  todaysEntry,
  type Organize,
  type Destination,
} from './organizer'
import { useLibrary, useSettingsData, useAlarms, useStore } from './store'
import { Appearance, useAppearance } from './themes'
import { Access } from './access'
import { KeyboardGuide, PlanningPreferences } from './preferences'
import { useNavigation } from './navigation'
import { Finder } from './finder'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlarmClock,
  ArrowRight,
  Bell,
  BellOff,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Keyboard,
  Clock3,
  Flag,
  Folder,
  House,
  Layers,
  ListFilter,
  Settings,
  Moon,
  PanelLeft,
  Pencil,
  Plus,
  ShieldCheck,
  Search,
  Star,
  Sun,
  SunMoon,
  Undo2,
  X,
} from 'lucide-react'
import { Confirm, Dialog, IconButton, ShellLayout } from './app/ui'
import './app/styles.css'
import './app/shell.css'
import './planner.css'
import { Preferences, usePreferences, Notifications, FieldSettings } from './preferences'
import './revision.css'
import './workspace.css'
import { Details, Later, Origin, State, toClock } from './editor'
import { Month, Schedule, Task } from './schedule'
import {
  plansFor,
  planOrder,
  normalizeDayOrder,
  occurrences,
  seriesKey,
  editingAt,
  reviseSeries,
  upcoming,
  overlaps,
  type Scope,
  at,
  clock,
  dateLabel,
  freeTime,
  isMissed,
  item,
  sourceColor,
  matches,
  monday,
  name,
  nextMonth,
  now,
  overdue,
  plan,
  range,
  updateClock,
  sequence,
  time,
  today,
  weekday,
  type Item,
  type Plan,
  type View,
} from './calendar'
type Mode = 'Day' | '5 days' | 'Week'
type Popup =
  | 'sidebar'
  | 'attention'
  | 'search'
  | 'reminders'
  | 'views'
  | 'view'
  | 'settings'
  | 'access'
  | 'appearance'
  | 'fields'
  | 'shortcuts'
  | null
type Editing = { source?: Plan; item: Item; selected?: string; fresh: boolean }
type SeriesChange = { id: string; day: number; scope: Scope; change?: Plan; exceptionId?: string }
type Update = {
  i: Item
  show?: Plan
  message: string
  why?: string
  jump?: boolean
  series: SeriesChange[]
  beforeId?: string
}

const iconFor = (x: string, lists: string[]) =>
  x === 'Work' ? (
    <BriefcaseBusiness />
  ) : x === 'Everything' ? (
    <Layers />
  ) : x === 'Focus' ? (
    <Star />
  ) : x === 'Personal' ? (
    <House />
  ) : lists.includes(x) ? (
    <Folder />
  ) : (
    <ListFilter />
  )
const narrow = window.matchMedia('(max-width: 760px)')
const compact = window.matchMedia('(max-width: 1120px)')
const themes = { System: SunMoon, Light: Sun, Dark: Moon }
type Theme = keyof typeof themes
export default function App() {
  const [mobile, setMobile] = useState(narrow.matches)
  const prefs = useSettingsData()
  const zone = typeof prefs.zone === 'string' ? prefs.zone : 'UTC'
  const [, tick] = useState(0)
  updateClock(zone)
  useEffect(() => {
    const resize = () => setMobile(narrow.matches)
    let timer: number
    function refresh() {
      clearTimeout(timer)
      if (document.hidden) return
      const previousDay = today,
        previousTime = now
      updateClock(zone)
      if (today !== previousDay || now !== previousTime) tick((n) => n + 1)
      // The calendar displays minutes. Sleep until the next boundary.
      timer = window.setTimeout(refresh, 60000 - (Date.now() % 60000))
    }
    refresh()
    narrow.addEventListener('change', resize)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      narrow.removeEventListener('change', resize)
      document.removeEventListener('visibilitychange', refresh)
      clearTimeout(timer)
    }
  }, [zone])
  return (
    <Preferences mobile={mobile}>
      <Workspace mobile={mobile} zone={zone} />
    </Preferences>
  )
}

function Workspace({ mobile, zone }: { mobile: boolean; zone: string }) {
  const { settings } = usePreferences()
  const { library, save: storeSave, undo, canUndo, busy } = useLibrary()
  // A save may finish after Back, navigation, or entry into a different editor.
  // The server change stands; only the original visit may close or navigate.
  const visit = useRef(0)
  async function persist(...args: Parameters<typeof storeSave>) {
    const current = visit.current
    return (await storeSave(...args)) && visit.current === current
  }
  const { items, lists, views: groups } = library
  const [question, ask] = useState<ReactNode>(null)
  const [confirmation, confirm] = useState<{
    title: string
    action: string
    body: string
    accept: () => void
  } | null>(null)
  const theme = useAppearance()
  const ThemeIcon = themes[theme as Theme]
  const views: View[] = [...groups, ...lists.map((l) => ({ name: l, lists: [l] }))]
  const [main, selectMain] = useState<Destination>(
    location.hash === '#calendar' ? 'Calendar' : location.hash === '#today' ? 'Today' : 'Lists',
  )
  const [selected, selectList] = useState(lists[0] ?? 'All tasks')
  const [tag, setTag] = useState('')
  const listState = useRef({ key: '', query: '', status: 'Open', top: 0, task: '' })
  const [highlight, reveal] = useState('')
  const [listEditor, setListEditor] = useState<{ previous?: string } | null>(null)
  const [scheduling, schedule] = useState<Item | null>(null)
  const [selection, selectCommand] = useState<{ id: string; placement?: string } | null>(null)
  const [menu, options] = useState<{ i: Item; rows: Item[]; moveOnly?: boolean } | null>(null)
  const [view, setView] = useState('Everything')
  const [todayView, setTodayView] = useState('Everything')
  const todayScope = views.find((v) => v.name === todayView) ?? views[0]!
  const scope = views.find((x) => x.name === view) ?? views[0]!
  const [pinned, pin] = useState(!compact.matches)
  const [mode, setMode] = useState<Mode>('Week')
  const [phoneMode, setPhoneMode] = useState<Mode>('Day')
  const layout = mobile ? phoneMode : mode
  const [day, setDay] = useState(today)
  const [month, setMonth] = useState(today)
  const lastToday = useRef(today)
  useEffect(() => {
    const prev = lastToday.current
    lastToday.current = today
    if (prev === today) return
    if (day === prev) show(today)
    else if (month === prev) setMonth(today)
  }, [today])
  const [toast, notify] = useState('')
  const [screen, setScreen] = useState<Popup>(null)
  function popup(next: Popup) {
    visit.current++
    setScreen(next)
  }
  const [edit, setEdit] = useState<Editing | null>(null)
  const [warn, warning] = useState<Update | null>(null)
  const [anchor, scrollTo] = useState<{ d: number; t: number } | null>(null)
  const [builder, configure] = useState<View | null>(null)
  const tasks = items.filter((i) => matches(i, scope))
  const days = layout === 'Day' ? [day] : sequence(layout === 'Week' ? 7 : 5, monday(day))
  const blocks = plansFor(tasks, days[0]!, days.at(-1)!)
  const unscheduled = tasks.filter((i) => !i.plans.length && !i.done)
  const todayItems = items.filter((x) => matches(x, todayScope))
  const attentionItems = main === 'Today' ? todayItems : tasks
  const late = attentionItems.filter(overdue).sort((a, b) => a.due! - b.due! || a.id.localeCompare(b.id))
  const missed = attentionItems
    .flatMap((i) =>
      i.done || i.event
        ? []
        : i.plans.flatMap((p) =>
            p.finished
              ? []
              : occurrences(p, p.day, today)
                  .filter((x) => isMissed(i, x))
                  .map((x) => ({ i, p: x })),
          ),
    )
    .sort((a, b) => planOrder(a.p, b.p))
  const alarms = useAlarms()
  const alerts = alarms?.alarms ?? []
  const showSidebar = (pinned && !mobile) || screen === 'sidebar'
  const allViews = views.filter((x) => !lists.includes(x.name))
  function close() {
    popup(null)
    confirm(null)
    warning(null)
    ask(null)
    setEdit(null)
    setListEditor(null)
    schedule(null)
    options(null)
    notify('')
  }
  function show(day: number, t?: number) {
    visit.current++
    setDay(day)
    setMonth(day)
    scrollTo(t !== undefined ? { d: day, t } : null)
    if (layout === '5 days' && day - monday(day) > 4) setMode('Week')
  }
  function choose(v: string) {
    setView(v)
    close()
  }
  function navigate(dest: Destination) {
    close()
    selectMain(dest)
    if (dest === 'Calendar' && main === 'Today') {
      show(today)
      setView(todayScope.name)
    }
  }
  function browse(list: string, filter = '', id = '') {
    navigate('Lists')
    if (id || list !== selected || filter !== tag) listState.current.key = ''
    selectList(list)
    setTag(filter)
    reveal(id)
  }
  function calendar(i?: Item, p?: Plan) {
    navigate('Calendar')
    if (i) {
      if (!matches(i, scope)) setView(i.list)
      else setView(view)
    } else setView(main === 'Today' ? todayScope.name : 'Everything')
    show(p?.day ?? today, p?.start ?? undefined)
  }
  async function listChange(value: string) {
    const was = listEditor?.previous
    const next = was ? lists.map((l) => (l === was ? value : l)) : [...lists, value]
    if (was && !lists.includes(was)) return notify('That list changed elsewhere. Reopen the list to rename it.')
    const message = was ? 'List renamed' : 'List created'
    if (
      !(await persist(
        {
          lists: next,
          views: groups.map((g) => ({
            ...g,
            lists: ['Everything', 'Focus'].includes(g.name) ? next : g.lists.map((l) => (l === was ? value : l)),
          })),
          items: was ? items.map((x) => (x.list === was ? { ...x, list: value } : x)) : items,
        },
        message,
        was ? { renameList: { from: was, to: value } } : {},
      ))
    )
      return
    if (view === was) setView(value)
    if (todayView === was) setTodayView(value)
    browse(value)
    notify(message)
  }
  function deleteTask(i: Item) {
    confirm({
      title: 'Delete task?',
      action: 'Delete task',
      body: 'Delete “' + i.title + '” and all of its sessions, Day list entries and reminders?',
      accept: () => void removeTask(i),
    })
  }
  async function removeTask(i: Item) {
    const current = items.find((x) => x.id === i.id)
    if (!current || current.revision !== i.revision) return notify('This task changed. Reopen it before deleting.')
    if (await persist({ ...library, items: items.filter((x) => x.id !== i.id) }, 'Task deleted')) {
      close()
      notify('Task deleted')
    }
  }
  const dependentViews = groups.filter((g) => g.id && g.lists.includes(listEditor?.previous ?? ''))
  function deleteList() {
    const name = listEditor?.previous
    if (!name || !lists.includes(name) || dependentViews.length) return
    confirm({
      title: 'Delete list?',
      action: 'Delete list',
      body: 'Delete the empty list “' + name + '”?',
      accept: () => void removeList(name),
    })
  }
  async function removeList(name: string) {
    if (await persist({ ...library, lists: lists.filter((l) => l !== name) }, 'List deleted')) {
      browse('All tasks')
      notify('List deleted')
    }
  }
  function newTask() {
    if (main === 'Calendar') return add(day, null)
    const context = main === 'Today' ? todayScope : views.find((v) => v.name === selected)
    const list = context?.lists[0] ?? lists[0]!
    close()
    setEdit({
      item: item('', list, main === 'Lists' ? [] : [plan(today)], {
        tags: context?.tag ? [context.tag] : main === 'Lists' && tag ? [tag] : [],
        focus: !!context?.focus || (main === 'Lists' && selected === 'Starred'),
      }),
      fresh: true,
    })
  }
  function switchMode(m: Mode) {
    if (m === '5 days' && day - monday(day) > 4) show(monday(day))
    ;(mobile ? setPhoneMode : setMode)(m)
  }
  function movePage(direction: number) {
    show(day + (layout === 'Day' ? 1 : 7) * direction)
  }
  function open(i: Item, p?: Plan) {
    close()
    const source = p?.repeat && !p.series ? upcoming(p) : p
    // A detached first occurrence can make the original start date an exception.
    // Anchor each field to a real remaining occurrence, including secondary schedules.
    const current = {
      ...i,
      plans: i.plans.map((x) =>
        x.repeat ? { ...x, day: source?.series === x.id ? source.day : upcoming(x).day } : x,
      ),
    }
    setEdit({ item: current, selected: source ? seriesKey(source) : undefined, source, fresh: false })
  }
  function add(d: number, start: number | null, unplanned = false, list = scope.lists[0] ?? lists[0]!) {
    close()
    const i = item('', list, unplanned ? [] : [plan(d, start, start !== null && start > 1380 ? 30 : 60)], {
      focus: !!scope.focus,
      tags: scope.tag ? [scope.tag] : [],
    })
    setEdit({ item: i, fresh: true })
  }
  async function commit({ i, show: target, message, jump, why, series, beforeId }: Update) {
    const existing = items.find((x) => x.id === i.id)
    if (i.revision !== existing?.revision)
      return notify('This item changed elsewhere. Close and reopen it before saving.')
    let completeMonthly: string | undefined
    if (i.done && i.monthly && !existing?.done && i.due !== null) {
      const monthAnchor = i.monthAnchor ?? at(i.due).getUTCDate()
      const next = nextMonth(i.due, 1, monthAnchor)
      completeMonthly = i.id
      message = 'Completed · Next due ' + dateLabel(next)
    }
    const updated =
      i.event && !i.plans.length
        ? items.filter((x) => x.id !== i.id)
        : existing
          ? items.map((x) => (x.id === i.id ? i : x))
          : [...items, i]
    const edits = target && target.start === null ? normalizeDayOrder(updated, target, beforeId) : updated
    const options = { allowLate: !!why, series, completeMonthly }
    if (!(await persist({ ...library, items: edits }, message, options))) return
    warning(null)
    close()
    if (main === 'Lists') listState.current.task = i.id
    if (jump && target) calendar(i, target)
    else if (target && main === 'Calendar') show(target.day, target.start ?? undefined)
    else if (main === 'Lists' && existing && existing.list !== i.list) browse(i.list, '', i.id)
    else if (main === 'Lists' && tag && !i.tags.includes(tag) && !i.event) browse(i.list, '', i.id)
    else if (main === 'Lists' && selected === 'Unscheduled' && i.plans.length) browse(i.list, '', i.id)
    else if (main === 'Lists' && !existing) {
      if (i.event) calendar(i, target)
      else browse(i.list, '', i.id)
    }
    const conflict = target && target.start !== null && overlaps(items, i, target)[0]
    notify(message + (conflict ? ' · Overlaps ' + conflict.i.title : ''))
  }
  function save(i: Item, message: string, target?: Plan, jump = false, occurrence?: Plan, beforeId?: string) {
    const before = items.find((x) => x.id === i.id)
    if (i.revision !== before?.revision)
      return notify('This item changed elsewhere. Close and reopen it before saving.')
    if (!before) return submit(i, message, target, jump)
    const source = occurrence ?? (edit?.item.id === i.id ? edit.source : undefined)
    const roots = before.plans.filter((x) => x.repeat)
    const splits: SeriesChange[] = []
    function apply(next: Item, k: number, show?: Plan) {
      const root = roots[k]
      if (!root) return submit(next, message, show, jump, splits, beforeId)
      const editingDay = edit?.item.id === i.id ? edit.item.plans.find((p) => p.id === root.id)?.day : undefined
      const at = source?.series === root.id ? source.day : (editingDay ?? root.day)
      const change = next.plans.find((x) => x.id === root.id)
      const base = { ...root, day: at }
      function replace(plans: Plan[]) {
        const updated = {
          ...next,
          plans: change ? next.plans.flatMap((x) => (x.id === root.id ? plans : [x])) : [...next.plans, ...plans],
        }
        apply(
          updated,
          k + 1,
          show?.id === root.id ? (plans.at(-1) ? { ...plans.at(-1)!, day: show.day } : undefined) : show,
        )
      }
      if (JSON.stringify(base) === JSON.stringify(change)) return replace([root])
      function accept(scope: Scope) {
        ask(null)
        const plans = reviseSeries(root, at, change, scope)
        splits.push({ id: root.id, day: at, scope, change, exceptionId: plans.find((p) => p.id !== root.id)?.id })
        replace(plans)
      }
      if (change && JSON.stringify({ ...base, finished: change.finished }) === JSON.stringify(change))
        return accept('once')
      const goingToDay = change?.start === null
      const isRule = change && (change.repeat !== root.repeat || change.until !== root.until)
      ask(
        <Dialog title={change ? 'Change repeating time' : 'Remove repeating time'} close={() => ask(null)}>
          <div className="stack seriesPrompt">
            <div>
              <b>{i.title}</b>
              <small>
                {name(at)} · {time(root.start!)}
              </small>
            </div>
            <p>
              {goingToDay
                ? 'Move just this occurrence to the Day list? Session alerts will be removed.' +
                  (change.alert ? ' The Day list reminder will be at ' + change.alert + '.' : '')
                : isRule
                  ? 'Choose which dates should follow this schedule.'
                  : 'Which occurrences should this affect?'}
            </p>
            {(!isRule || !change?.repeat) && (
              <button className="border" onClick={() => accept('once')}>
                This occurrence
              </button>
            )}
            {!goingToDay && (
              <>
                <button className="border" onClick={() => accept('future')}>
                  This and future occurrences
                </button>
                <button className="border" onClick={() => accept('all')}>
                  Entire series
                </button>
              </>
            )}
            <small>
              {i.event
                ? 'Other appointments stay in place.'
                : 'This task and its other schedules stay in ' + i.list + '.'}
            </small>
            <div className="actions">
              <button onClick={() => ask(null)}>Cancel</button>
            </div>
          </div>
        </Dialog>,
      )
    }
    apply(i, 0, target)
  }
  function submit(
    i: Item,
    message: string,
    target?: Plan,
    jump = false,
    series: SeriesChange[] = [],
    beforeId?: string,
  ) {
    const old = items.find((x) => x.id === i.id)
    const deadline = i.due
    const conflict =
      deadline == null || i.done
        ? undefined
        : i.plans
            .flatMap((p) => {
              const other = old?.plans.find((x) => x.id === p.id)
              if (
                p.finished ||
                (old?.due === deadline &&
                  other &&
                  p.day === other.day &&
                  p.start === other.start &&
                  p.repeat === other.repeat &&
                  p.until === other.until)
              )
                return []
              if (p.day > deadline) return [p]
              if (!p.repeat) return []
              return occurrences(p, deadline + 1, deadline + 32 * ((p.skip?.length ?? 0) + 1)).slice(0, 1)
            })
            .sort((a, b) => a.day - b.day)[0]
    const update = { i, show: target, message, jump, series, beforeId }
    if (conflict)
      warning({
        ...update,
        why: name(conflict.day) + (conflict.start !== null ? ' at ' + time(conflict.start) : ''),
      })
    else commit(update)
  }
  function complete(i: Item) {
    save({ ...i, done: !i.done }, i.done ? 'Task reopened' : 'Task completed')
  }
  function move(i: Item, p: Plan | undefined, d: number, t: number | null, before?: string, later = false) {
    if (i.event && t === null) return
    if (p?.finished && t === null) return notify('Reopen this session before moving it to the Day list.')
    if (later && t === null && now + 1 >= 1440) return notify('No time left today. Choose another day.')
    const origin = p?.series ? p : undefined
    if (origin) {
      i = editingAt(i, origin)
      p = i.plans.find((x) => x.id === origin.series)
    }
    const rest = i.plans.filter((x) => x.id !== p?.id)
    if (t === null && rest.some((x) => x.day === d && x.start === null)) {
      notify('Already on the ' + weekday(d) + ' Day list')
      return
    }
    const slot = p ?? plan(d, t)
    const siblings = plansFor(items, d, d)
      .filter((x) => x.p.day === d && x.p.start === null && x.p.id !== p?.id)
      .map((x) => x.p)
      .sort(planOrder)
    const k = siblings.findIndex((x) => x.id === before)
    const order =
      k < 0
        ? (siblings.at(-1)?.order ?? 0) + 1024
        : Math.floor(((siblings[k - 1]?.order ?? siblings[k]!.order - 2048) + siblings[k]!.order) / 2)
    const conversion = slot.start === null && t !== null
    const carry = t === null ? undefined : conversion ? slot.alert : slot.carry
    const alert =
      later && t === null
        ? clock(Math.min(1439, now + 120))
        : t === null && slot.start !== null
          ? slot.carry || toClock(slot.start, slot.alert || i.timing || settings.defaults)
          : conversion
            ? ''
            : slot.alert
    const dest: Plan = {
      ...slot,
      day: d,
      start: t,
      alert,
      order: t == null ? order : slot.order,
      carry,
      ...(t === null ? { repeat: undefined, monthAnchor: undefined, skip: undefined, until: undefined } : {}),
    }
    save(
      { ...i, plans: [...rest, dest] },
      later && t === null
        ? 'Still on the Day list · Reminder at ' + time(Math.min(1439, now + 120))
        : 'Moved to ' +
            dateLabel(d) +
            (t === null ? ' · Day list' : ' · ' + time(t)) +
            (t === null && slot.start !== null
              ? ' · Session alerts removed' + (alert ? ' · Reminder at ' + alert : '')
              : '') +
            (conversion && carry
              ? ' · Kept ' + time(+carry.split(':')[0]! * 60 + +carry.split(':')[1]!) + ' reminder'
              : ''),
      dest,
      false,
      origin,
      before,
    )
  }
  function defer(i: Item, p: Plan | undefined, week: boolean) {
    const d = week ? monday(today) + 7 + ((p?.day ?? today) - monday(p?.day ?? today)) : today
    const timed = p?.start != null
    const t = week ? (p?.start ?? null) : timed ? freeTime(items, d, p.minutes, p.id) : null
    if (timed && t === null) {
      notify('No opening left today between 9 AM and 5 PM. Choose a time manually.')
      return
    }
    move(i, p, d, t, undefined, !week)
  }
  function finish(i: Item, p: Plan) {
    const current = editingAt(i, p)
    save(
      {
        ...current,
        plans: current.plans.map((x) => (x.id === seriesKey(p) ? { ...x, finished: !x.finished } : x)),
      },
      p.finished ? 'Session reopened' : 'Session finished',
      undefined,
      false,
      p,
    )
  }
  function shift(i: Item, p: Plan, delta: number) {
    const active = main === 'Today' ? todayItems : tasks
    const siblings = plansFor(active, p.day, p.day)
      .filter((x) => x.p.start === null && (main !== 'Today' || x.i.done === i.done))
      .map((x) => x.p)
      .sort(planOrder)
    const index = siblings.findIndex((x) => x.id === p.id)
    if (index < 0 || !siblings[index + delta]) return
    const before = siblings[index + (delta < 0 ? -1 : 2)]?.id
    move(i, p, p.day, null, before)
  }
  function more(i: Item, rows: Item[], moveOnly = false) {
    close()
    options({ i, rows, moveOnly })
  }
  const actions = {
    edit: open,
    shift,
    preview: (i: Item, p: Plan | undefined, d: number, t: number | null) => {
      const descriptions: string[] = []
      if (t !== null) {
        const block = {
          ...(p ?? { id: '', alert: '', order: 0, minutes: 60, finished: false }),
          day: d,
          start: t,
          repeat: undefined,
        }
        const overlap = overlaps(items, i, block)[0]
        if (overlap) descriptions.push('Overlaps ' + overlap.i.title)
        if (p?.start === null && p.alert) descriptions.push('Keeps ' + p.alert + ' reminder')
      } else if (p?.start != null) {
        if (p.finished) return 'Reopen this session first'
        descriptions.push('Removes session alerts')
        const clock = p.carry || toClock(p.start, p.alert || i.timing || settings.defaults)
        if (clock) descriptions.push('Reminder at ' + clock)
      }
      if (i.due != null && d > i.due) descriptions.push('After deadline')
      return descriptions.join(' · ')
    },
    pickList: (i: Item) => more(i, [], true),
    today: (i: Item) => {
      if (!i.done && !todaysEntry(i)) organizer.today(i)
    },
    move,
    complete,
    add,
    finish,
    more: (i: Item) => more(i, []),
    schedule: (i: Item) => schedule(i),
  }
  function openView(v?: View) {
    configure(v ?? null)
    popup('view')
  }
  function search() {
    const row = document.activeElement?.closest<HTMLElement>('[data-task],[data-owner]')
    const id = row?.dataset.task ?? row?.dataset.owner
    selectCommand(id ? { id, placement: row?.dataset.placement } : null)
    close()
    popup('search')
  }
  function detach(i: Item, p: Plan) {
    if (i.event && !p.repeat) {
      ask(
        <Dialog title="Remove appointment?" close={() => ask(null)}>
          <div className="stack">
            <p>
              Remove {i.title} on {name(p.day)} and its reminders?
            </p>
            <div className="actions">
              <button onClick={() => ask(null)}>Cancel</button>
              <button
                className="primary"
                onClick={() =>
                  save({ ...i, plans: i.plans.filter((x) => x.id !== seriesKey(p)) }, 'Appointment removed')
                }
              >
                Remove
              </button>
            </div>
          </div>
        </Dialog>,
      )
      return
    }
    const action =
      p.start !== null ? 'Unscheduled' : p.day === today ? 'Removed from Today' : 'Removed from Day list'
    save(
      { ...i, plans: i.plans.filter((x) => x.id !== seriesKey(p)) },
      i.event ? 'Appointment updated' : action + ' · Still in ' + i.list,
      undefined,
      false,
      p.series ? p : undefined,
    )
  }
  const organizer: Organize = {
    views,
    items,
    listState,
    lists,
    selected,
    tag,
    highlight,
    browse,
    calendar,
    save,
    complete,
    open,
    sidebar: () => popup('sidebar'),
    capture: async (task) => {
      const message = 'Added to ' + task.list + ' · Unscheduled'
      const ok = await persist({ ...library, items: [...items, task] }, message)
      if (ok) notify(message)
      return ok
    },
    deleteTask,
    openView,
    defer,
    newList: (previous) => {
      close()
      setListEditor({ previous })
    },
    more,
    shift,
    finish,
    today: (i) => {
      const current = todaysEntry(i)
      if (current) return detach(i, current)
      const added = plan(today)
      save({ ...i, plans: [...i.plans, added] }, 'Added to Today · Still in ' + i.list, added)
    },
    schedule: (i) => {
      close()
      schedule(i)
    },
    remove: detach,
    move: (i, list) => {
      if (i.list !== list) save({ ...i, list }, 'Moved to ' + list)
    },
    order: async (rows, i, dest) => {
      if (!lists.includes(selected) || !rows.includes(i) || !rows.includes(dest) || i === dest) return
      const edge = rows.indexOf(i) < rows.indexOf(dest) ? 'after' : 'before'
      if (
        !(await persist(library, 'Task order updated', {
          reorder: { kind: 'task', target: i.id, neighbor: dest.id, edge },
        }))
      )
        return
      close()
      notify('Task order updated')
    },
  }
  const route = { main, selected, tag, highlight, view, todayView, day, mode, phoneMode }
  useNavigation(
    route,
    listState,
    screen === 'sidebar',
    () => {
      popup(screen === 'sidebar' ? null : 'sidebar')
    },
    (r) => {
      close()
      selectMain(r.main)
      selectList(r.selected)
      setTag(r.tag)
      reveal(r.highlight)
      setTodayView(r.todayView)
      setView(r.view)
      setMode(r.mode)
      setPhoneMode(r.phoneMode)
      setDay(r.day)
      setMonth(r.day)
      scrollTo(null)
    },
  )
  useEffect(() => {
    if (!views.some((v) => v.name === view)) setView('Everything')
    if (!views.some((v) => v.name === todayView)) setTodayView('Everything')
    if (!views.some((v) => v.name === selected) && !shortcuts.includes(selected)) selectList('All tasks')
  }, [views, view, todayView, selected])
  useEffect(() => {
    const showItem = (event: Event) => {
      const i = items.find((x) => x.id === (event as CustomEvent<string>).detail)
      if (!i) return notify('This task or appointment is no longer available.')
      if (document.querySelector('dialog[open]'))
        return notify('Finish the current edit before opening another item.')
      const entry = i.plans.find((p) => !p.finished)
      open(i, entry)
    }
    window.addEventListener('planner:open', showItem)
    return () => window.removeEventListener('planner:open', showItem)
  }, [items])
  async function undoLast() {
    if (await undo()) notify('Change undone')
  }
  useEffect(() => {
    const resize = () => pin(!compact.matches)
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (screen === 'search') close()
        else if (!document.querySelector('dialog[open]')) search()
        return
      }
      if (
        document.querySelector('dialog[open]') ||
        (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')
      )
        return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && canUndo) {
        e.preventDefault()
        void undoLast()
        return
      }
      if (e.key === 'Escape') popup(null)
      if (e.ctrlKey || e.metaKey || e.altKey || !settings.singleKeys) return
      if (e.key === '?') {
        e.preventDefault()
        popup('shortcuts')
      }
      if (e.key === '/' || e.key.toLowerCase() === 'g') {
        e.preventDefault()
        search()
      }
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        newTask()
      }
    }
    compact.addEventListener('change', resize)
    window.addEventListener('keydown', key)
    return () => {
      compact.removeEventListener('change', resize)
      window.removeEventListener('keydown', key)
    }
  })
  function toggleSidebar() {
    if (mobile || compact.matches) popup(screen === 'sidebar' ? null : 'sidebar')
    else pin(!pinned)
  }
  const sideList = (v: View) => (
    <div key={v.name} className="sideItem">
      <button
        className="grow"
        aria-current={view === v.name ? 'page' : undefined}
        onClick={() => choose(v.name)}
        title={
          v.name === 'Focus' ? 'Starred items from all lists' : v.lists.join(' + ') + (v.tag ? ' · #' + v.tag : '')
        }
      >
        {lists.includes(v.name) ? <i className={'dot ' + sourceColor(v.name)} /> : iconFor(v.name, lists)}
        <span className="grow clip">{v.name}</span>
        {v.name === 'Focus' && <span className="number">{items.filter((i) => i.focus && !i.done).length}</span>}
      </button>
      {lists.includes(v.name) ? (
        <IconButton label={'Quick add to ' + v.name} onClick={() => add(day, null, false, v.name)}>
          <Plus />
        </IconButton>
      ) : (
        !['Focus', 'Everything'].includes(v.name) && (
          <IconButton label={'Edit ' + v.name + ' view'} onClick={() => openView(v)}>
            <Pencil />
          </IconButton>
        )
      )}
    </div>
  )
  let modal: ReactNode = null
  if (screen === 'shortcuts') modal = <KeyboardGuide current={main} close={close} />
  if (screen === 'appearance') modal = <Appearance close={close} />
  if (screen === 'access') modal = <Access close={close} />
  if (screen === 'settings') modal = <PlanningPreferences close={close} open={popup} />
  if (screen === 'attention')
    modal = (
      <Dialog title="Needs attention" close={close}>
        <div className="stack attention">
          {late.length > 0 && (
            <div className="stack compact">
              <h3>
                <Flag />
                Overdue deadlines
              </h3>
              <small>Only changing the due date moves a deadline.</small>
              {late.map((i) => {
                const unfinished = i.plans
                  .filter((x) => !x.finished)
                  .map(upcoming)
                  .sort(planOrder)
                const p = unfinished.find((x) => x.day >= today) ?? unfinished.at(-1)
                return (
                  <div key={i.id} className="reminderRow">
                    <button onClick={() => open(i, p)}>
                      <b>{i.title}</b>
                      <State i={i} />
                      <Pencil />
                    </button>
                    <Later later={(week) => defer(i, p, week)} timed={p?.start != null} />
                  </div>
                )
              })}
            </div>
          )}
          {missed.length > 0 && (
            <div className="stack compact">
              <h3>
                <AlarmClock />
                Missed work
              </h3>
              <small>Move a missed plan or mark it finished. Other sessions stay put.</small>
              {missed.map(({ i, p }) => (
                <div key={p.id} className="reminderRow">
                  <button onClick={() => open(i, p)}>
                    <b>{i.title}</b>
                    <State i={i} p={p} />
                    <Pencil />
                  </button>
                  <small>
                    {dateLabel(p.day)} · {p.start === null ? 'Day list' : range(p.start, p.minutes)}
                  </small>
                  <Later later={(week) => defer(i, p, week)} timed={p.start != null} />
                </div>
              ))}
            </div>
          )}
        </div>
      </Dialog>
    )
  if (screen === 'search')
    modal = (
      <Finder
        o={organizer}
        selection={selection}
        undo={
          canUndo
            ? () => {
                close()
                void undoLast()
              }
            : undefined
        }
        go={navigate}
        close={close}
        create={newTask}
        popup={popup}
        showDate={(d) => {
          navigate('Calendar')
          show(d)
        }}
      />
    )
  if (listEditor)
    modal = (
      <ListDialog
        previous={listEditor.previous}
        atStart={lists[0] === listEditor.previous}
        atEnd={lists.at(-1) === listEditor.previous}
        order={async (direction) => {
          const name = listEditor.previous!
          const from = lists.indexOf(name)
          const neighbor = lists[from + direction]
          if (from < 0 || !neighbor) return
          if (
            await persist(library, 'List order updated', {
              reorder: { kind: 'list', target: name, neighbor, edge: direction < 0 ? 'before' : 'after' },
            })
          ) {
            close()
            notify('List order updated')
          }
        }}
        blocked={[...views.map((x) => x.name), ...shortcuts, ...tabs]}
        usedIn={dependentViews.map((v) => v.name)}
        close={close}
        save={listChange}
        remove={
          listEditor.previous &&
          lists.length > 1 &&
          !items.some((i) => i.list === listEditor.previous) &&
          !dependentViews.length
            ? deleteList
            : undefined
        }
      />
    )
  if (scheduling)
    modal = (
      <Scheduler
        i={scheduling}
        items={items}
        close={close}
        save={(p) =>
          save(
            { ...scheduling, plans: [...scheduling.plans, p] },
            'Scheduled · Still in ' + scheduling.list,
            p,
            true,
          )
        }
      />
    )
  if (menu) modal = <TaskActions o={organizer} {...menu} close={close} />
  if (screen === 'reminders') modal = <Notifications items={items} open={open} close={close} zone={zone} />
  if (screen === 'fields') modal = <FieldSettings close={close} />
  if (screen === 'views')
    modal = (
      <Dialog title="Switch view" close={close}>
        <div className="stack options">
          {allViews.map((v) => (
            <button key={v.name} onClick={() => choose(v.name)}>
              {iconFor(v.name, lists)}
              <span className="grow">
                {v.name}
                <small>{v.focus ? 'Starred items' : v.lists.join(' + ') + (v.tag ? ' · #' + v.tag : '')}</small>
              </span>
              {v.name === view && <Check />}
            </button>
          ))}
          <div className="quick">
            {lists.map((l) => (
              <button key={l} onClick={() => choose(l)}>
                <i className={'dot ' + sourceColor(l)} />
                {l}
                {l === view && <Check />}
              </button>
            ))}
          </div>
          <button onClick={() => openView()}>
            <Plus />
            Save a view
          </button>
        </div>
      </Dialog>
    )
  if (screen === 'view')
    modal = (
      <ViewEditor
        current={builder}
        all={views}
        lists={lists}
        close={close}
        remove={
          builder
            ? () => {
                if (!groups.some((x) => x.id === builder.id && x.revision === builder.revision))
                  return notify('This view changed elsewhere. Reopen it before deleting.')
                confirm({
                  title: 'Delete view?',
                  action: 'Delete view',
                  body: 'Delete “' + builder.name + '”? All lists and tasks stay in place.',
                  accept: async () => {
                    if (
                      await persist(
                        { ...library, views: groups.filter((g) => g.id !== builder.id) },
                        'View deleted',
                      )
                    ) {
                      close()
                      notify('View deleted')
                    }
                  },
                })
              }
            : undefined
        }
        save={async (v) => {
          if (builder && !groups.some((x) => x.id === builder.id && x.revision === builder.revision))
            return notify('This view changed elsewhere. Reopen it before saving.')
          const next = builder ? groups.map((x) => (x.id === builder.id ? v : x)) : [...groups, v]
          if (!(await persist({ ...library, views: next }, 'View saved'))) return
          if (main === 'Lists') browse(v.name)
          else if (main === 'Today') {
            setTodayView(v.name)
            close()
          } else choose(v.name)
        }}
      />
    )
  if (edit)
    modal = (
      <Details
        key={edit.item.id}
        {...edit}
        items={items}
        addAt={add}
        lists={lists}
        unschedule={detach}
        close={close}
        day={main === 'Calendar' ? day : today}
        save={save}
        defer={defer}
      />
    )
  const attention = (late.length > 0 || missed.length > 0) && (
    <button
      className="attentionButton"
      onClick={() => popup('attention')}
      title="Review deadlines and missed plans"
    >
      {late.length > 0 && (
        <span className="state red">
          <Flag />
          {late.length} overdue
        </span>
      )}
      {missed.length > 0 && (
        <span className="state amber">
          <Clock3 />
          {missed.length} {missed.some((x) => x.p.start === null) ? 'unfinished' : 'missed'}
        </span>
      )}
    </button>
  )
  const label =
    layout === 'Day'
      ? name(day, { weekday: mobile ? 'short' : 'long', month: mobile ? 'short' : 'long', day: 'numeric' })
      : name(day, { month: 'long', year: 'numeric' })
  const destinations = <Destinations selected={main} choose={navigate} />
  return (
    <ShellLayout toast={toast} message={notify}>
      <header className="toolbar topbar">
        <div className="brandline">
          <IconButton label="Toggle sidebar" aria-expanded={showSidebar} onClick={toggleSidebar}>
            <PanelLeft />
          </IconButton>
          <CalendarDays />
          <b>Planner</b>
        </div>
        {!mobile && destinations}
        {main === 'Calendar' ? (
          <button className="currentView" onClick={() => popup('views')}>
            {iconFor(view, lists)}
            <span className="clip">{view}</span>
            <ChevronDown />
          </button>
        ) : (
          mobile && (
            <button className="currentView" onClick={toggleSidebar}>
              <span className="clip">{main}</span>
              <ChevronDown />
            </button>
          )
        )}
        <span className="grow" />
        {canUndo && (
          <IconButton label="Undo last change" disabled={busy} onClick={undoLast}>
            <Undo2 />
          </IconButton>
        )}
        <IconButton
          data-appearance
          label="Appearance"
          title={'Appearance · ' + theme}
          aria-haspopup="dialog"
          onClick={() => popup('appearance')}
        >
          <ThemeIcon />
        </IconButton>
        <button
          aria-label="Search"
          title={mobile ? 'Search everywhere' : 'Search everywhere (⌘K or Ctrl+K)'}
          className="globalFind"
          onClick={search}
        >
          <Search />
          <span>Search</span>
          {!mobile && <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>}
        </button>
        <IconButton
          label="Reminders"
          title={settings.enabled ? 'Reminders & notifications' : 'Notifications paused · Resume'}
          className="icon withBell"
          onClick={() => popup('reminders')}
        >
          {settings.enabled ? <Bell /> : <BellOff className="pausedBell" />}
          {settings.enabled && alerts.length > 0 && <i />}
        </IconButton>
        {mobile && main === 'Calendar' && (
          <IconButton label="New item" className="icon primary headerAdd" onClick={newTask}>
            <Plus />
          </IconButton>
        )}
        {!mobile && (
          <>
            <span className="divider" />
            <button className="primary" onClick={newTask}>
              <Plus /> {main === 'Calendar' ? 'New' : 'New task'}
            </button>
          </>
        )}
      </header>
      <div className="workspace">
        {screen === 'sidebar' && <button aria-label="Close sidebar" className="scrim" onClick={close} />}
        {showSidebar && (
          <aside id="library" className={screen === 'sidebar' ? 'overlay' : ''}>
            {screen === 'sidebar' && (
              <div className="row">
                <h3 className="grow">Planner</h3>
                <IconButton label="Dismiss sidebar" onClick={close}>
                  <X />
                </IconButton>
              </div>
            )}
            {main === 'Calendar' ? (
              <>
                <Month
                  selected={day}
                  month={month}
                  step={(delta) => setMonth(nextMonth(month - at(month).getUTCDate() + 1, delta))}
                  go={(d) => {
                    show(d)
                    if (screen === 'sidebar') close()
                  }}
                />
                <section className="quick">
                  <div className="sectionLabel">
                    <b>Views</b>
                    <IconButton label="Save a view" onClick={() => openView()}>
                      <Plus />
                    </IconButton>
                  </div>
                  {allViews.map(sideList)}
                </section>
                <section className="quick">
                  <div className="sectionLabel">
                    <b>Lists</b>
                  </div>
                  {views.filter((v) => lists.includes(v.name)).map(sideList)}
                </section>
                <section className="quick backlog">
                  <div className="sectionLabel">
                    <b>Unscheduled</b>
                    <span>{unscheduled.length}</span>
                    <IconButton label="Add unscheduled task" onClick={() => add(day, null, true)}>
                      <Plus />
                    </IconButton>
                  </div>
                  {unscheduled.map((i) => (
                    <Task key={i.id} i={i} actions={actions} />
                  ))}
                  {unscheduled.length === 0 && <small>Nothing waiting to be planned.</small>}
                </section>
              </>
            ) : (
              <Browser o={organizer} />
            )}
            <div className="foot">
              <IconButton label="Keyboard shortcuts" onClick={() => popup('shortcuts')}>
                <Keyboard />
              </IconButton>
              <button onClick={() => popup('fields')}>
                <Pencil />
                Task fields
              </button>
              <IconButton label="Devices and agents" onClick={() => popup('access')}>
                <ShieldCheck />
              </IconButton>
              <IconButton label="Settings" onClick={() => popup('settings')}>
                <Settings />
              </IconButton>
            </div>
          </aside>
        )}
        <main className="planner">
          {main === 'Lists' ? (
            <TaskLists key={JSON.stringify([selected, tag, highlight])} o={organizer} />
          ) : main === 'Today' ? (
            <Today
              o={{ ...organizer, items: todayItems }}
              context={todayScope.name}
              filter={setTodayView}
              add={newTask}
              attention={attention}
            />
          ) : (
            <>
              <div className="period">
                <div className="periodTitle">
                  <h1>{label}</h1>
                  {!mobile && (
                    <div className="steppers">
                      <IconButton label="Previous" onClick={() => movePage(-1)}>
                        <ChevronLeft />
                      </IconButton>
                      <IconButton label="Next" onClick={() => movePage(1)}>
                        <ChevronRight />
                      </IconButton>
                    </div>
                  )}
                  <button aria-label="Jump to today" className="border todayBtn" onClick={() => show(today)}>
                    Today
                  </button>
                </div>
                <span className="grow" />
                {mobile && layout === 'Week' && (
                  <div className="weekArrows">
                    <IconButton label="Previous week" onClick={() => movePage(-1)}>
                      <ChevronLeft />
                    </IconButton>
                    <IconButton label="Next week" onClick={() => movePage(1)}>
                      <ChevronRight />
                    </IconButton>
                  </div>
                )}
                {!mobile && attention}
                <div className="segment">
                  {(mobile ? ['Day', 'Week'] : ['Day', '5 days', 'Week']).map((m) => (
                    <button key={m} aria-pressed={layout === m} onClick={() => switchMode(m as Mode)}>
                      {m}
                    </button>
                  ))}
                </div>
              </div>
              {mobile && (
                <>
                  {layout !== 'Week' && (
                    <div className="weekStrip">
                      <IconButton label="Previous week" onClick={() => show(day - 7)}>
                        <ChevronLeft />
                      </IconButton>
                      {sequence(7, monday(day)).map((d) => (
                        <button
                          key={d}
                          data-drop="date"
                          data-day={d}
                          className={d === day ? 'selected' : ''}
                          onClick={() => show(d)}
                        >
                          <small>{weekday(d)[0]}</small>
                          <span>{at(d).getUTCDate()}</span>
                        </button>
                      ))}
                      <IconButton label="Next week" onClick={() => show(day + 7)}>
                        <ChevronRight />
                      </IconButton>
                    </div>
                  )}
                  {attention && (
                    <div className="attentionMobile">
                      {attention}
                      <button aria-label="Review issues" onClick={() => popup('attention')}>
                        <ArrowRight />
                      </button>
                    </div>
                  )}
                </>
              )}
              <Schedule
                mobile={mobile}
                actions={actions}
                blocks={blocks}
                active={day}
                select={(d) => {
                  show(d)
                  switchMode('Day')
                }}
                moveDay={movePage}
                days={days}
                anchor={anchor}
              />
              {!mobile && (
                <div className="legend">
                  <span className="legendMeeting">
                    <i />
                    Appointment
                  </span>
                  <span className="legendWork">
                    <i />
                    Work session
                  </span>
                  <span className="grow" />
                  <span>
                    <Clock3 />
                    {zone}
                  </span>
                </div>
              )}
            </>
          )}
          {mobile && main !== 'Calendar' && (
            <IconButton label="New item" className="primary fab" onClick={newTask}>
              <Plus />
            </IconButton>
          )}
        </main>
      </div>
      {mobile && destinations}
      {modal}
      {question}
      {confirmation && (
        <Confirm
          {...confirmation}
          locked={busy}
          close={() => confirm(null)}
          onAccept={() => {
            confirm(null)
            confirmation.accept()
          }}
        />
      )}
      {warn && (
        <Dialog title="Work falls after the deadline" close={() => warning(null)}>
          <div className="stack">
            <p>
              <b>{warn.i.title}</b> is due {name(warn.i.due!)}. This plan puts work on {warn.why}.
            </p>
            <p>The due date and its reminder will stay the same.</p>
            <div className="actions">
              <button onClick={() => warning(null)}>Cancel</button>
              <button className="primary" onClick={() => commit(warn)}>
                Keep deadline and continue
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </ShellLayout>
  )
}
function ViewEditor({
  lists,
  all,
  current,
  close,
  save,
  remove,
}: {
  lists: string[]
  all: View[]
  current: View | null
  close: () => void
  save: (v: View) => void
  remove?: () => void
}) {
  const { busy } = useStore()
  const [v, set] = useState<View>(current ?? { name: '', lists })
  const clash = [...all.map((x) => x.name).filter((n) => n !== current?.name), ...shortcuts, ...tabs].some(
    (n) => n.toLowerCase() === v.name.trim().toLowerCase(),
  )
  return (
    <Dialog title={current ? 'Edit view' : 'Save a view'} close={close}>
      <form
        inert={busy}
        aria-busy={busy}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (!clash && v.name.trim() && v.lists.length)
            save({ ...v, name: v.name.trim(), tag: v.tag?.trim().replace(/^#/, '') })
        }}
      >
        <label>
          View name
          <input
            value={v.name}
            required

            onChange={(e) => set({ ...v, name: e.target.value })}
            placeholder="Design work"
          />
        </label>
        {clash && <small className="danger">Choose another name.</small>}
        <fieldset className="stack compact">
          <b>Include lists</b>
          {lists.map((l) => (
            <label className="check" key={l}>
              <input
                type="checkbox"
                checked={v.lists.includes(l)}
                onChange={(e) =>
                  set({ ...v, lists: e.target.checked ? [...v.lists, l] : v.lists.filter((x) => x !== l) })
                }
              />
              <Origin list={l} />
            </label>
          ))}
        </fieldset>
        <label>
          Filter by tag (optional)
          <input placeholder="design" value={v.tag ?? ''} onChange={(e) => set({ ...v, tag: e.target.value })} />
        </label>
        <small>Changes to an item appear everywhere it’s shown. A view never copies items.</small>
        <div className="actions">
          {remove && (
            <button type="button" className="danger" onClick={remove}>
              Delete view
            </button>
          )}
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!v.name.trim() || !v.lists.length || clash}>
            Save view
          </button>
        </div>
      </form>
    </Dialog>
  )
}
