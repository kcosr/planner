import {
  Browser,
  Destinations,
  ListDialog,
  TaskLists,
  DayAgenda,
  agendaRows,
  listRows,
  filteredTasks,
  openTasks,
  listMatch,
  todaysEntry,
  useQuickSaves,
  type Organize,
  type Destination,
} from './organizer'
import { ChecklistDialog } from './checklistField'
import { nameKey, shortcuts, tagKey } from './catalogNames'
import type { DuplicateActions } from './duplicateLink'
import { CalendarActions, TaskActions, plannedWork, type MenuContext, type TaskPanel } from './taskMenu'
import { useAndroidShare } from './androidShare'
import { useSidebar } from './sidebar'
import { ListColors, ListDot } from './listMarker'
import {
  customRules,
  localFilter,
  type Confirmation,
  type List,
  type RawFilter,
  type SaveOptions,
} from './records'
import {
  complete as completeOccurrence,
  completedMessage,
  doneOn,
  historyChanged,
  recorded,
  reopenedOn,
  skipTo,
  skipped,
} from './deadlines'
import {
  useLibrary,
  useSettingsData,
  useAlarms,
  alertChanged,
  dismissRetry,
  findAlarm,
  refreshNotificationPlan,
  stillSaved,
  type Alarm,
  type FormDraft,
  type Library,
} from './store'
import {
  AlertOptions,
  Alerts,
  alertWork,
  sameWork,
  useAlertRequests,
  type AlertActions,
  type AlertWork,
} from './alerts'
import { Appearance, useAppearance } from './themes'
import { Access } from './access'
import { SyncButton } from './SyncButton'
import { KeyboardGuide, PlanningPreferences } from './preferences'
import { initialNavigation, listName, useNavigation, type Mode } from './navigation'
import { DisplayRequests, displayPlace, slotLabel, type DisplayTarget } from './display'
import { Finder } from './finder'
import { copyOf, createTasks, duplicateTask, finishAgendaSession } from './bulk'
import { BulkEntry } from './bulkEntry'
import { QuickEstimates, type EstimateScope } from './quickEstimates'
import { entryAttempt, type Sent, type SentEntry } from './attempt'
import { DuplicateTask } from './duplicate'
import { useSelection } from './selection'
import { counted } from './taskReview'
import { Bulk, Reschedule, dayBlockReason, destination, type DaySelection, type Shortcuts } from './reschedule'
import { suggestions } from './planning'
import { PlanningShelf } from './planningShelf'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Bell,
  BellOff,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Keyboard,
  Layers,
  Clock3,
  Settings,
  Moon,
  PanelLeft,
  Pencil,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Search,
  Sun,
  Star,
  SunMoon,
  Undo2,
  X,
} from 'lucide-react'
import { Confirm, Dialog, DialogNotice, IconButton, ShellLayout } from './app/ui'
import './app/styles.css'
import './app/shell.css'
import './planner.css'
import { Preferences, usePreferences, Notifications, FieldSettings, type Field } from './preferences'
import './revision.css'
import './workspace.css'
import { ViewEditor } from './views'
import {
  customLabel,
  viewSummary,
  excludesTag,
  hiddenBecause,
  initialTags,
  matches,
  missedCondition,
  unfinishedSlot,
  viewLists,
} from './viewRules'
import { useMatching } from './viewMatches'
import { isKept, useKeptLists } from './keepOnList'
import { Details, toClock, type EditorDraft } from './editor'
import { Backlog, Month, Schedule, calendarRows } from './schedule'
import {
  type Entry,
  readClock,
  isRoutine,
  canEditEntireSeries,
  replacementClash,
  dayEntry,
  alertTimes,
  plansFor,
  calendarPlans,
  planOrder,
  normalizeDayOrder,
  occurrences,
  nextOccurrence,
  seriesKey,
  editingAt,
  reviseSeries,
  upcoming,
  overlaps,
  type Scope,
  at,
  clock,
  clockLabel,
  dateLabel,
  datedLabel,
  freeTime,
  sessionMinutes,
  suggestSession,
  missedBetween,
  item,
  moment,
  monday,
  name,
  nextMonth,
  now,
  plan,
  range,
  uid,
  updateClock,
  sequence,
  time,
  today,
  weekday,
  type Item,
  type Plan,
  type View,
} from './calendar'
type Popup =
  | 'sidebar'
  | 'sidebarFilter'
  | 'review'
  | 'search'
  | 'reminders'
  | 'view'
  | 'custom'
  | 'settings'
  | 'access'
  | 'appearance'
  | 'fields'
  | 'shortcuts'
  | null
type Editing = {
  alert?: SaveOptions['alert']
  shared?: boolean
  newSession?: Plan
  suggestTime?: number
  showPlan?: boolean
  field?: Field
  showHistory?: boolean
  source?: Plan
  item: Item
  selected?: string
  fresh: boolean
}
type SeriesChange = { id: string; day: number; scope: Scope; change?: Plan; exceptionId?: string }
type Catalog = ReturnType<typeof useLibrary>['catalog']
type Update = {
  i: Item
  catalog?: Catalog
  target?: Plan
  message: string
  why?: string
  series: SeriesChange[]
  beforeId?: string
  addToTop?: SaveOptions['addToTop']
  alert?: SaveOptions['alert']
  moveDraft?: FormDraft
  removal?: string
}
type SaveContext = Pick<Update, 'beforeId' | 'addToTop' | 'alert' | 'moveDraft' | 'removal'> & {
  occurrence?: Plan
  once?: boolean
}

// A warning can outlive the names that were selected at Save. Compare
// only those references, including tags newly added to an existing task.
function destinationChanged(i: Item, before: Catalog, after: Catalog) {
  if (before === after) return false
  const listId = (c: Catalog) => c.lists.find((l) => l.name === i.list)?.id
  if (listId(before) !== listId(after)) return true
  if (!i.tags.length || before.tags === after.tags) return false
  const tags = (c: Catalog) => new Map(c.tags.map((t) => [nameKey(t.name), t.id]))
  const selected = tags(before)
  const current = tags(after)
  return i.tags.some((name) => {
    const key = tagKey(name)
    return selected.get(key) !== current.get(key)
  })
}

// Saving a title or notes from Reschedule → Edit doesn't act on the
// reminder. Keep its guard for changes to the work or its alerts.
function scheduleChanged(before: Item, after: Item) {
  return (
    before.done !== after.done ||
    before.due !== after.due ||
    before.dueAlert !== after.dueAlert ||
    before.timing !== after.timing ||
    historyChanged(before, after) ||
    JSON.stringify(before.dueRepeat) !== JSON.stringify(after.dueRepeat) ||
    JSON.stringify(before.plans) !== JSON.stringify(after.plans)
  )
}

// The series prompt is kept in state. Read the current save status here
// so a choice unlocks as soon as the preceding write finishes.
function SeriesChoice({ choose, reason, children }: { choose: () => void; reason?: string; children: ReactNode }) {
  const { busy } = useLibrary()
  return (
    <>
      <button className="border" disabled={busy || !!reason} onClick={choose}>
        {children}
      </button>
      {reason && <small>{reason}</small>}
    </>
  )
}

// An agent and the editor can supply the same rules in a different order.
// Reapplying them must not reset quick entry or the current selection.
function viewChoice(value: string | RawFilter) {
  const key =
    typeof value === 'string'
      ? value
      : JSON.stringify(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, v]) => [key, Array.isArray(v) ? v.slice().sort() : v]),
        )
  return { value, key }
}

const narrow = window.matchMedia('(max-width: 760px)')
const themes = { System: SunMoon, Light: Sun, Dark: Moon }
type Theme = keyof typeof themes
export default function App({ notice }: { notice: ReactNode }) {
  const [mobile, setMobile] = useState(narrow.matches)
  const { catalog } = useLibrary()
  const colors = useMemo(() => new Map(catalog.lists.map((l) => [l.name, l.color])), [catalog.lists])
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
      const previous = moment
      updateClock(zone)
      if (moment !== previous) tick((n) => n + 1)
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
      <ListColors value={colors}>
        <Workspace key={catalog.device_id} mobile={mobile} zone={zone} notice={notice} />
      </ListColors>
    </Preferences>
  )
}

function Workspace({ mobile, zone, notice }: { mobile: boolean; zone: string; notice: ReactNode }) {
  const { settings, patch } = usePreferences()
  // Following a placement link can reveal a hidden pane for this visit
  // without changing the display the user picked for this device.
  const [showBoth, setShowBoth] = useState(false)
  const calendarPane = showBoth ? 'Both' : settings.calendarPane
  useEffect(() => setShowBoth(false), [settings.calendarPane])
  const { library, catalog, save: storeSave, undo, canUndo, busy } = useLibrary()
  // A save may finish after Back, navigation, or entry into a different editor.
  // The server change stands; only the original visit may close or navigate.
  const visit = useRef(0)
  const editor = useRef<EditorDraft>(null)
  async function persist(...args: Parameters<typeof storeSave>) {
    const current = visit.current
    return (await storeSave(...args)) && visit.current === current
  }
  // A Retry settles the original request after its first save returned.
  // Only a still open, unchanged draft can close or navigate on success.
  function saveForm(
    next: Library,
    message: string,
    options: SaveOptions,
    draft: EditorDraft | null,
    finish: (confirmed?: Confirmation) => void,
    intent = 'save',
  ) {
    const current = visit.current
    // Shortcuts without a form can still open another dialog while waiting.
    // An editor tracks its own nested choices, including the date picker.
    const dialogs = () => Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'))
    const opened = draft ? null : dialogs()
    const value = options.item?.value
    const original = draft?.item
    const finishedDays = new Set(original?.plans.filter((p) => p.start === null && p.finished).map((p) => p.id))
    // Complete and Reopen submit a changed copy without changing the form.
    // Save must never repeat one of those actions (or vice versa).
    if (
      value &&
      original?.id === value.id &&
      (value.done !== original.done ||
        value.completions.length > original.completions.length ||
        value.plans.some((p) => p.start === null && !!p.finished !== finishedDays.has(p.id)))
    )
      intent = 'complete'
    let retrying = false
    void storeSave(next, message, {
      ...options,
      verifyUnchanged: draft?.unconfirmed,
      settled(outcome, retry, confirmed) {
        draft?.remember(outcome === 'unknown' ? retry : undefined, intent, value?.title)
        if (outcome === 'unknown') retrying = true
        if (outcome !== 'saved' || current !== visit.current) return
        if (
          (draft && !draft.current()) ||
          (retrying && opened && opened.findLast((d) => d.isConnected && d.open) !== dialogs().at(-1))
        ) {
          if (draft && confirmed && !resumeEditor(draft, confirmed, !!options.alert))
            return notify('Earlier changes saved. Copy your new edits before reopening this item.')
          return notify('Earlier changes saved. New edits are still open.')
        }
        finish(confirmed)
      },
    })
  }
  // Advance only to this receipt's revision. A newer remote edit keeps
  // the usual stale-form protection even when Retry returns success.
  function resumeEditor(draft: EditorDraft, { seq, library, lists }: Confirmation, actedOnAlert: boolean) {
    if (original) {
      const saved = lists.find((l) => l.id === original.id && l.revision === seq)
      if (!saved) return false
      setListEditor({ original: saved })
    } else if (screen === 'view' && builder) {
      const saved = library.views.find((v) => v.id === builder.id && v.revision === seq)
      if (!saved) return false
      configure(saved)
    } else if (menu) {
      const saved = library.items.find((i) => i.id === menu.i.id && i.revision === seq)
      if (!saved) return false
      options({ ...menu, i: saved })
    } else if (edit && !edit.fresh && draft.item) {
      const saved = library.items.find((i) => i.id === edit.item.id && i.revision === seq)
      if (!saved) return false
      // Reload the confirmed occurrence just as opening the editor does.
      // The old day can now be a skipped or detached occurrence.
      const root = saved.plans.find((p) => p.id === edit.selected)
      const date = draft.item.plans.find((p) => p.id === edit.selected)?.day
      const source = root && date != null ? (occurrences(root, date, date)[0] ?? upcoming(root, saved)) : undefined
      const item = editorItem(saved, source)
      if (!editor.current?.resume?.(draft.item, item)) return false
      // A confirmed move can retire the original alert. A metadata-only
      // Retry still needs that guard if the owner then changes the time.
      setEdit({ ...edit, item, source, alert: actedOnAlert ? undefined : edit.alert })
    }
    return true
  }
  const { items, lists, views } = library
  const [question, ask] = useState<ReactNode>(null)
  const [confirmation, confirm] = useState<{
    title: string
    action: string
    body: ReactNode
    accept: () => void
  } | null>(null)
  const theme = useAppearance()
  const ThemeIcon = themes[theme as Theme]
  const [start] = useState(() => initialNavigation(catalog))
  const [main, selectMain] = useState(start.route.main)
  const [listId, selectList] = useState(start.route.listFilter)
  const listIdFor = (name?: string) => catalog.lists.find((l) => l.name === name)?.id
  const tagId = (name: string) => catalog.tags.find((t) => t.name === name)?.id
  const [filterId, selectTag] = useState(() => tagId(start.route.tag))
  const tagFilter = catalog.tags.find((t) => t.id === filterId)?.name ?? ''
  const setTag = (name: string) => selectTag(tagId(name))
  const listState = useRef(start.list)
  // Each search jump is a separate request, even when the same task is chosen twice.
  const [jump, reveal] = useState<{ id: string }>()
  const [listEditor, setListEditor] = useState<{ original?: List } | null>(null)
  const original = listEditor?.original
  const staleList =
    !!original && !catalog.lists.some((l) => l.id === original.id && l.revision === original.revision)
  const [commandTarget, selectCommand] = useState<Parameters<typeof Finder>[0]['selection']>(null)
  const [menu, options] = useState<
    ({ i: Item; panel: TaskPanel; alert?: SaveOptions['alert'] } & MenuContext) | null
  >(null)
  // A custom filter is a window-local alternative to a saved view. Use
  // the IDs for draft/selection identity, so a rename keeps the same scope.
  const [{ value: choice, key: draftView }, selectView] = useState(() =>
    viewChoice(start.route.custom ?? start.route.viewId),
  )
  const setChoice = (value: string | RawFilter) => selectView(viewChoice(value))
  const lastCustom = useRef(start.route.custom)
  const lastRequest = useRef<RawFilter>(undefined)
  const local = useMemo(
    () => (typeof choice === 'string' ? undefined : localFilter(choice, catalog)),
    [choice, catalog.lists, catalog.tags],
  )
  const custom = local?.rules
  const resolved = local?.view
  const [focus, setFocus] = useState(start.route.focus)
  const definition = resolved ?? views.find((v) => (v.id ?? v.name) === choice) ?? views[0]!
  const scope = useMemo(() => ({ ...definition, focus }), [definition, focus])
  const activeId = resolved ? draftView : (scope.id ?? scope.name)
  const tag = excludesTag(scope, tagFilter) ? '' : tagFilter
  const visibleLists = viewLists(scope, lists)
  const visibleNames = new Set(visibleLists)
  const viewDestinations = catalog.lists.filter((l) => visibleNames.has(l.name))
  const allowedIds = viewDestinations.map((l) => l.id)
  const selectedId = shortcuts.includes(listId) || allowedIds.includes(listId) ? listId : 'All tasks'
  const selected = listName(catalog, selectedId)!
  // Unscheduled and tag searches only narrow the Lists tab.
  const activeList = shortcuts.includes(selectedId) ? undefined : selected
  useEffect(() => {
    if (!tag && filterId) selectTag(undefined)
    if (typeof choice !== 'string' && custom !== choice) {
      // Losing a referenced label isn't a deliberate switch. Keep the
      // field mounted so an unsent title in this list survives.
      selectView({ value: custom ?? 'Everything', key: draftView })
      if (lastCustom.current === choice) lastCustom.current = custom
      if (lastRequest.current === choice) lastRequest.current = custom
      if (!custom) notify('Custom filter cleared because a list or tag is no longer available.')
    } else if (!custom && activeId !== choice) selectView(viewChoice(activeId))
    if (selectedId !== listId) selectList(selectedId)
  }, [tag, filterId, activeId, choice, custom, resolved, draftView, selectedId, listId])
  const [dayFilter, setDayFilter] = useState(start.route.dayFilter)
  // A null date follows midnight and zone changes. Browsing Calendar has its own cursor.
  const [agendaDate, setAgendaDate] = useState(start.route.agendaDate)
  const agendaDay = agendaDate ?? today
  function chooseDay(d: number) {
    visit.current++
    setAgendaDate(d === today ? null : d)
  }
  const [pinned, pin] = useState(start.pinned)
  const [mode, setMode] = useState<Mode>(start.route.mode)
  const [phoneMode, setPhoneMode] = useState<Mode>(start.route.phoneMode)
  const layout = mobile ? phoneMode : mode
  const [calendarDate, setCalendarDate] = useState(start.route.calendarDate)
  const day = calendarDate ?? today
  const [month, setMonth] = useState(day)
  const lastToday = useRef(today)
  useEffect(() => {
    const prev = lastToday.current
    lastToday.current = today
    if (prev === today) return
    // Following midnight keeps the current visit and its open draft.
    if (calendarDate === null) positionCalendar(today)
    else if (month === prev) setMonth(today)
  }, [today])
  // Tasks chosen in one list or on one date. Another view starts over.
  const selection = useSelection(
    JSON.stringify([
      main,
      activeId,
      focus,
      main === 'Day' ? [agendaDay, activeList && selectedId] : [selectedId, tag && filterId],
    ]),
  )
  const [toast, notify] = useState('')
  const [screen, setScreen] = useState<Popup>(null)
  function popup(next: Popup) {
    visit.current++
    setScreen(next)
  }
  const [edit, setEdit] = useState<Editing | null>(null)
  const [checklistId, showChecklist] = useState<string>()
  const listed = checklistId ? items.find((i) => i.id === checklistId) : undefined
  const [rescheduling, setRescheduling] = useState<
    (Entry & { day: number; planningDay?: number; alert?: SaveOptions['alert'] }) | null
  >(null)
  // Reschedule can lead to a shortcut, the editor, or a session menu.
  // Keep its original trigger until the batch checks it at commit time.
  function sourceAlert(i: Item) {
    if (rescheduling?.i.id === i.id) return rescheduling.alert
    if (edit?.item.id === i.id) return edit.alert
    if (menu?.i.id === i.id) return menu.alert
  }
  const [reminder, remind] = useState<{ alarm: Alarm; pick: boolean } | null>(null)
  const [duplicating, setDuplicating] = useState<string | null>(null)
  const [several, setSeveral] = useState<{ text: string; draft?: string; list?: string } | null>(null)
  const [estimates, setEstimates] = useState<EstimateScope>()
  const estimateBack = useRef<() => void>(null)
  const estimateOpener = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!estimates && estimateOpener.current) {
      estimateOpener.current.focus({ preventScroll: true })
      estimateOpener.current = null
    }
  }, [estimates])
  const [added, setAdded] = useState<{ draft?: string }>()
  const [warn, warning] = useState<Update | null>(null)
  // Series and removal choices can also invoke an earlier render's save.
  const currentCatalog = useRef(catalog)
  useLayoutEffect(() => {
    currentCatalog.current = catalog
  })
  const [anchor, scrollTo] = useState<{ d: number; t: number } | null>(null)
  const [seed, configure] = useState<View | null>(null)
  const builder = screen === 'view' ? seed : null
  const keptLists = useKeptLists()
  // Sidebar counts and Lists use the whole task. Day and Calendar need
  // the original placements, including finished and missed occurrences.
  const baseView = useMemo(
    () => (scope.hasTimeSlot == null ? scope : { ...scope, hasTimeSlot: undefined }),
    [scope],
  )
  const inView = useMatching(items, baseView)
  const matching = useMemo(
    () => (scope.hasTimeSlot == null ? inView : inView.filter((i) => unfinishedSlot(i) === scope.hasTimeSlot)),
    [inView, scope.hasTimeSlot],
  )
  const sourceItems = main === 'Lists' ? matching : inView
  const tasks = useMemo(
    () => (activeList ? sourceItems.filter((i) => i.list === activeList) : sourceItems),
    [sourceItems, activeList],
  )
  const slotRule = scope.hasTimeSlot ?? (main === 'Day' ? dayFilter.hasTimeSlot : undefined)
  const agendaFilter = { ...dayFilter, hasTimeSlot: slotRule }
  const days = layout === 'Day' ? [day] : sequence(layout === 'Week' ? 7 : 5, monday(day))
  const blocks = useMemo(
    () =>
      calendarPlans(tasks, days[0]!, days.at(-1)!, {
        hasTimeSlot: scope.hasTimeSlot,
        split: calendarPane === 'Both',
      }),
    [tasks, days[0], days.at(-1), scope.hasTimeSlot, calendarPane],
  )
  const olderMissed = useMemo(() => missedBetween(tasks, -Infinity, today - 2), [tasks, today])
  const missed = useMemo(
    () => olderMissed.concat(missedBetween(tasks, today - 1, today)),
    [olderMissed, tasks, zone, moment],
  )
  const planningDays = main === 'Calendar' ? days : main === 'Day' ? [agendaDay] : []
  const hideChecked = main === 'Day' && dayFilter.status === 'Open'
  const planning = useMemo(
    () => new Map(planningDays.map((d) => [d, suggestions(tasks, missed, d, hideChecked, slotRule)])),
    [tasks, missed, planningDays[0], planningDays.length, today, hideChecked, slotRule],
  )
  const alarms = useAlarms()
  const alerts = alarms?.alarms ?? []
  // Keep the drawer mounted behind its custom filter so it retains scroll and focus.
  const drawer = screen === 'sidebar' || screen === 'sidebarFilter'
  const keepSidebar = drawer && settings.keepSidebarOpen
  const sidebar = useSidebar(catalog.device_id, pinned, drawer, mobile)
  const editingSidebarFilter = useRef(false)
  useEffect(() => {
    // Reset can remove the “lists hidden” button the dialog would refocus.
    if (editingSidebarFilter.current && screen === 'sidebar' && document.activeElement === document.body)
      sidebar.frame.current?.querySelector<HTMLButtonElement>('.contextShelf [aria-pressed="true"]')?.focus()
    editingSidebarFilter.current = screen === 'sidebarFilter'
  }, [screen, sidebar.frame])
  function close() {
    popup(null)
    confirm(null)
    warning(null)
    setRescheduling(null)
    remind(null)
    setDuplicating(null)
    setSeveral(null)
    ask(null)
    setEdit(null)
    showChecklist(undefined)
    setListEditor(null)
    options(null)
    notify('')
  }
  function show(day: number, t?: number | null) {
    visit.current++
    positionCalendar(day, t)
  }
  function positionCalendar(day: number, t?: number | null) {
    setCalendarDate(day === today ? null : day)
    setMonth(day)
    if (t !== undefined && settings.calendarPane === (t === null ? 'Schedule' : 'Day list')) setShowBoth(true)
    scrollTo(t != null ? { d: day, t } : null)
    if (layout === '5 days' && day - monday(day) > 4) setMode('Week')
  }
  function clearDaySlot() {
    if (dayFilter.hasTimeSlot != null) setDayFilter({ ...dayFilter, hasTimeSlot: undefined })
  }
  function toggleFocus() {
    visit.current++
    setFocus((on) => !on)
    reveal(undefined)
  }
  function chooseView(v: View) {
    close()
    clearDaySlot()
    setChoice(v.id ?? v.name)
    if (v.focusOnOpen && v.focusOnOpen !== 'keep') setFocus(v.focusOnOpen === 'on')
    setTag('')
    reveal(undefined)
  }
  function clearCustom() {
    close()
    setChoice('Everything')
    reveal(undefined)
  }
  function openCustom(fromDrawer: boolean) {
    // Prefer the owner's last hand-built filter over an agent's suggestion.
    const previous = activeId === 'Everything' && (lastCustom.current ?? lastRequest.current)
    configure(
      main === 'Day' && dayFilter.hasTimeSlot != null && scope.hasTimeSlot == null
        ? { ...definition, hasTimeSlot: dayFilter.hasTimeSlot }
        : (previous && localFilter(previous, catalog)?.view) || definition,
    )
    popup(fromDrawer ? 'sidebarFilter' : 'custom')
  }
  function applyCustom(v: View) {
    close()
    clearDaySlot()
    if (keepSidebar) popup('sidebar')
    const rules = customLabel(v) ? customRules(v, catalog) : undefined
    lastCustom.current = rules
    lastRequest.current = undefined
    if (!custom || !rules || viewChoice(custom).key !== viewChoice(rules).key) setChoice(rules ?? 'Everything')
    reveal(undefined)
  }
  function selectSource(list?: string) {
    close()
    const id = listIdFor(list) ?? 'All tasks'
    selectList(id)
    setTag('')
    reveal(undefined)
  }
  function navigate(dest: Destination, tab = false) {
    rememberScroll(dest, tab)
    close()
    setShowBoth(false)
    selectMain(dest)
    if (dest === 'Calendar' && main === 'Day' && !(tab && window.PlannerAndroid)) show(agendaDay)
  }
  function revealOutside(target: Item | undefined, list: string, filter = '') {
    const outside =
      (!shortcuts.includes(list) && !visibleLists.includes(list)) ||
      excludesTag(definition, filter) ||
      (target && !matches(target, definition))
    const unstarred = focus && target && !target.focus
    if (outside) setChoice('Everything')
    if (unstarred) setFocus(false)
    if (outside || unstarred)
      notify(
        [
          outside &&
            'Showing Everything · ' +
              (target?.title ?? (filter ? '#' + filter : list)) +
              ' is outside ' +
              definition.name,
          unstarred && 'Focus turned off',
        ]
          .filter(Boolean)
          .join(' · '),
      )
  }
  function browse(list: string, filter = '', id = '', target = id ? items.find((i) => i.id === id) : undefined) {
    navigate('Lists')
    const same = list === selected && filter === tag
    if (id || !same) {
      listState.current.key = ''
      // Returning to Lists later shouldn't focus the row used before this one.
      if (same) listState.current.task = ''
      else listState.current.sort = undefined
    }
    revealOutside(target, list, filter)
    selectList(listIdFor(list) ?? list)
    setTag(filter)
    reveal(id ? { id } : undefined)
  }
  function calendar(i?: Item, p?: Plan) {
    navigate('Calendar')
    if (i && activeList && activeList !== i.list) selectSource()
    if (p || main !== 'Day') show(p?.day ?? today, p?.start)
  }
  function listChange(edited: Pick<List, 'name' | 'color' | 'keep_on_list'>, draft: FormDraft) {
    if (staleList) return
    const value = edited.name
    const was = original?.name
    const next = was ? lists.map((l) => (l === was ? value : l)) : [...lists, value]
    const id = original?.id ?? uid()
    const message = was ? 'List updated' : 'List created'
    saveForm(
      {
        ...library,
        lists: next,
        views: views.map((view) => ({
          ...view,
          lists: view.lists.map((l) => (l === was ? value : l)),
          excludeLists: view.excludeLists?.map((l) => (l === was ? value : l)),
        })),
      },
      message,
      { editList: { id, ...edited } },
      draft,
      () => {
        if (was) {
          close()
          notify(message)
          return
        }
        if (scope.lists.length) {
          close()
          notify(message + ' · Hidden by ' + scope.name)
          return
        }
        navigate('Lists')
        selectList(id)
        setTag('')
        reveal(undefined)
        notify(message)
      },
    )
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
    if (await persist(library, 'Task deleted', { item: { id: i.id, value: null } })) {
      close()
      notify('Task deleted')
    }
  }
  const dependentViews = views.filter(
    (g) => g.id && [...g.lists, ...(g.excludeLists ?? [])].includes(original?.name ?? ''),
  )
  function deleteList(draft: FormDraft) {
    if (draft.retryUnchanged('delete')) return
    const name = original?.name
    if (!name || staleList || dependentViews.length) return
    confirm({
      title: 'Delete list?',
      action: 'Delete list',
      body: 'Delete the empty list “' + name + '”?',
      accept: () =>
        saveForm(
          { ...library, lists: lists.filter((l) => l !== name) },
          'List deleted',
          {},
          draft,
          () => {
            browse('All tasks')
            const remaining = catalog.lists.filter((l) => l.id !== original.id)
            notify(
              custom && !localFilter(custom, { lists: remaining, tags: catalog.tags })
                ? 'List deleted · Custom filter cleared'
                : 'List deleted',
            )
          },
          'delete',
        ),
    })
  }
  const taskView =
    main === 'Lists' && tag
      ? {
          ...scope,
          tagsAll: [...new Set([...(scope.tagsAll ?? []), tag])],
          tagsAny: scope.tagsAny?.includes(tag) ? [] : scope.tagsAny,
        }
      : scope
  const eligible = activeList ? viewDestinations.filter((l) => l.id === selectedId) : viewDestinations
  function inboxOrFirst(choices: string[]) {
    return choices.find((name) => name.toLowerCase() === 'inbox') ?? choices[0]
  }
  const defaultList = activeList ?? inboxOrFirst(visibleLists)
  // Android shares come from outside Planner. Don't silently inherit the
  // last tab's date, list, star or tags, or replace an existing draft.
  useAndroidShare(
    busy || !!estimates,
    ({ title, url, notes }) => {
      close()
      setEdit({ fresh: true, shared: true, item: item(title, inboxOrFirst(lists), [], { url, notes }) })
    },
    notify,
  )
  // Neither action moves the screen behind the draft, even when the saved task
  // is outside the active view. The next queued share opens once this closes.
  // A draft with other changes stays open, since only its note was saved.
  const appendNote: DuplicateActions['append'] = (i, text, settled) => {
    let message = 'Note added to ' + i.title
    if (i.done) message += ' · Still completed'
    if (!matches(i, scope)) message += hiddenNote(i, undefined)
    else if (activeList && activeList !== i.list) message += ' · Outside ' + activeList
    void storeSave(library, message, {
      appendNote: { id: i.id, text, url: i.url! },
      settled(outcome, retry) {
        // Retry can finish long after the user left this draft for something else.
        const draft = settled(outcome, retry)
        if (outcome !== 'saved') return
        if (draft === 'done') close()
        if (draft === 'edited' && editor.current?.offerRetry('Could not confirm the separate task.'))
          return notify(message)
        notify(draft === 'edited' ? message + ' · New task not saved yet' : message)
      },
    })
  }
  // Typed tags take the catalog spelling, which the server uses for existing
  // tags and saved views.
  function withCatalogTags(i: Item) {
    const labels = new Map(catalog.tags.map((t) => [nameKey(t.name), t.name]))
    return { ...i, tags: i.tags.map((t) => labels.get(nameKey(t)) ?? t) }
  }
  // Lists, tags and the star are filled in from the view, but a draft can drop
  // them and a condition may never have been met. Say so before it is saved.
  const viewDate = main === 'Day' ? agendaDay : main === 'Calendar' ? day : undefined
  function hiddenHere(i: Item) {
    const reason = hiddenBecause(withCatalogTags(i), scope, viewDate)
    return reason && 'Will be hidden by ' + (focus && !i.focus ? 'Focus' : scope.name) + ' because ' + reason + '.'
  }
  function hiddenNote(i: Item, date = viewDate) {
    if (focus && !i.focus)
      return matches(i, definition, date) ? ' · Hidden by Focus' : ' · Hidden by ' + scope.name + ' and Focus'
    const reason = missedCondition(i, scope, date)
    return ' · Hidden by ' + scope.name + (reason ? ' because ' + reason : '')
  }
  // A rename changes the label, but repeating this draft still means the same tags.
  const entryTags = (i: Item) => i.tags.map((name) => tagId(name) ?? name).sort()
  function draftTask(title: string, list: string, choice?: string) {
    return item(title, list, main === 'Day' ? [plan(agendaDay)] : [], {
      tags: initialTags(taskView, choice),
      focus,
    })
  }
  // An unrelated save can replace the error notice. Keep outstanding
  // quick entries available from both Lists and Day with their original destinations.
  const listKey = JSON.stringify([selectedId, tag && filterId])
  const captureKey = JSON.stringify([main, draftView, main === 'Day' ? activeList && selectedId : listKey])
  const entryScope = JSON.stringify([captureKey, main === 'Day' && agendaDay])
  const quickSaves = useQuickSaves()
  const [pendingEntries, hold] = useState<SentEntry[]>([])
  function endEntry(sent: SentEntry) {
    sent.ended = true
    hold((pending) => pending.filter((entry) => entry !== sent))
    dismissRetry(sent.retry)
    sent.retry = undefined
  }
  const outstanding = useMemo(() => {
    if (!pendingEntries.length) return []
    const ids = new Set(items.map((i) => i.id))
    return pendingEntries.map((sent) => ({ sent, arrived: ids.has(sent.id) }))
  }, [pendingEntries, items])
  useEffect(() => {
    for (const { sent, arrived } of outstanding) {
      if (arrived) sent.arrived = true
      else if (sent.arrived) endEntry(sent)
    }
  }, [outstanding])
  const captureDay = main !== 'Day' ? 'Unscheduled' : agendaDay === today ? 'Today' : name(agendaDay)
  function enterSeveral(text: string, from?: { draft: string; list: string }) {
    close()
    if (!defaultList) return notify('This view excludes every list. Edit the view or create a list first.')
    setSeveral({ text, draft: from?.draft, list: listIdFor(from?.list) })
  }
  function newTask() {
    if (main === 'Calendar') return add(day, calendarPane === 'Schedule' ? 540 : null)
    if (!defaultList) return notify('This view excludes every list. Edit the view or create a list first.')
    close()
    setEdit({
      item: draftTask('', defaultList),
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
  function editorItem(i: Item, source?: Plan) {
    // A detached first occurrence can make the original start date an exception.
    // Anchor each field to a real remaining occurrence, including secondary schedules.
    return {
      ...i,
      plans: i.plans.map((x) =>
        x.repeat ? { ...x, day: source?.series === x.id ? source.day : upcoming(x, i).day } : x,
      ),
    }
  }
  function open(
    i: Item,
    p?: Plan,
    {
      newSession,
      suggestTime,
      showPlan = !!p,
      field,
      showHistory,
      alert = sourceAlert(i),
    }: Pick<Editing, 'newSession' | 'suggestTime' | 'showPlan' | 'field' | 'showHistory' | 'alert'> = {},
  ) {
    close()
    const source = p?.repeat && !p.series ? upcoming(p, i) : p
    const current = editorItem(i, source)
    setEdit({
      item: current,
      alert,
      selected: newSession?.id ?? (source ? seriesKey(source) : undefined),
      source,
      fresh: false,
      showPlan: showPlan || !!newSession,
      field,
      showHistory,
      newSession,
      suggestTime,
    })
  }
  function checklist(i: Item) {
    if (!i.checklist.length) return open(i, undefined, { field: 'checklist' })
    close()
    showChecklist(i.id)
  }
  function schedule(i: Item, p?: Plan, planningDay?: number) {
    // Scheduling a Missed suggestion moves the named occurrence. A separate
    // Add session action on a regular calendar row still creates a new block.
    if (planningDay !== undefined && p) return open(i, p, { suggestTime: planningDay })
    const date = planningDay ?? p?.day ?? (main === 'Day' ? agendaDay : main === 'Calendar' ? day : today)
    open(i, p, { newSession: suggestSession(items, date, p, i.estimateMinutes) })
  }
  function add(d: number, start: number | null, unplanned = false, target?: string) {
    const list = target ?? defaultList
    if (target && activeList && activeList !== target) selectSource()
    if (!list) return notify('This view excludes every list. Edit the view or create a list first.')
    close()
    const i = item('', list, unplanned ? [] : [plan(d, start, start !== null && start > 1380 ? 30 : 60)], {
      focus: !!scope.focus,
      tags: initialTags(scope),
    })
    setEdit({ item: i, fresh: true, showPlan: !unplanned })
  }
  function refreshPlannedWork({ seq, library }: Confirmation) {
    if (menu?.panel !== 'plans') return false
    // Another removal needs the confirmed revision, even if the original
    // Day row disappeared or only one occurrence of a series was removed.
    const saved = library.items.find((i) => i.id === menu.i.id && i.revision === seq)
    if (!saved) return false
    const origin = menu.placement
    const root = origin && saved.plans.find((p) => p.id === seriesKey(origin))
    const placement = root && occurrences(root, origin.day, origin.day)[0]
    if (!plannedWork(saved, placement).length) return false
    options(
      (current) =>
        current && {
          ...current,
          i: saved,
          placement,
          canSelect: current.canSelect && (!origin || !!placement),
          alert: undefined,
        },
    )
    return true
  }
  function commit({
    i,
    target,
    message,
    why,
    series,
    beforeId,
    addToTop,
    alert,
    moveDraft,
    removal,
    catalog: selectedCatalog = catalog,
  }: Update) {
    if (destinationChanged(i, selectedCatalog, currentCatalog.current)) {
      warning(null)
      return notify('A selected list or tag changed. Review your choices before saving.')
    }
    const existing = items.find((x) => x.id === i.id)
    // Renames can leave the item revision unchanged. Block a stale name
    // still in this request, but allow the owner to correct it in the form.
    const opened = edit?.item ?? menu?.i
    const currentTags = new Set(existing?.tags.map(tagKey))
    const chosenTags = new Set(i.tags.map(tagKey))
    function staleTag(name: string) {
      const key = tagKey(name)
      if (currentTags.has(key) || !chosenTags.has(key)) return false
      // After a rename another tag can take the original name. Only accept
      // it when the owner explicitly picked that replacement in this draft.
      const draft = editor.current
      const selected = draft?.item?.id === i.id && draft.tagIds?.get(key)
      return !selected || !selectedCatalog.tags.some((t) => t.id === selected && tagKey(t.name) === key)
    }
    const renamed =
      existing &&
      opened?.id === i.id &&
      ((opened.list !== existing.list && i.list === opened.list) || opened.tags.some(staleTag))
    if (renamed || i.revision !== existing?.revision)
      return notify('This item changed elsewhere. Close and reopen it before saving.')
    let next = library
    let value: Item | null = i.event && !i.plans.length ? null : i
    if (value && target?.start === null) {
      // Only day positioning needs sibling context to pick a neighbor.
      const updated = existing ? items.map((x) => (x.id === i.id ? i : x)) : [...items, i]
      const ordered = normalizeDayOrder(updated, target, beforeId)
      next = { ...library, items: ordered }
      value = ordered.find((x) => x.id === i.id)!
    }
    // Removal acts on the saved placement, independently of the open
    // draft. Only confirming the same removal can replay that request.
    const intent = removal && 'remove:' + removal + ':' + series.map((s) => s.scope).join(',')
    if (intent && editor.current?.retryUnchanged(intent)) return
    if (removal && menu?.panel === 'plans') notify('')
    const trigger = sourceAlert(i)
    const metadataOnly = trigger && existing && value && !series.length && !scheduleChanged(existing, value)
    const options = {
      item: { id: i.id, value },
      allowLate: !!why,
      series,
      addToTop,
      alert: alert ?? (metadataOnly ? undefined : trigger),
    }
    const finish = (confirmed?: Confirmation) => {
      // An in-app reminder can open an editor over an estimate draft.
      // Saving that reminder must leave the original view in place.
      const follow = !edit?.shared && !estimates
      // The new-item editor can also place an existing task or save to another day.
      if (main === 'Day' && edit?.fresh && !existing && target?.day === agendaDay && follow)
        setDayFilter(openTasks)
      warning(null)
      if (!removal || !confirmed || !refreshPlannedWork(confirmed)) close()
      if (main === 'Lists' && follow) listState.current.task = i.id
      const savedItem = withCatalogTags(i)
      // Completing work is reason enough for it to leave a view of open tasks. A
      // repeating task stays open and leaves with the deadline it settled.
      const settling =
        existing && i.completions.length > existing.completions.length ? i.completions.at(-1) : undefined
      const finishing = settling || (i.done && !existing?.done)
      const unfinished = {
        ...savedItem,
        done: false,
        ...(settling && { due: settling.due, completions: i.completions.slice(0, -1) }),
      }
      // A Due suggestion can open on an unrelated future booking. Only use
      // its date for the view notice if we opened or moved that placement.
      let date = viewDate
      if (target && main !== 'Lists') {
        const prior = edit?.item.plans.find((p) => p.id === target.id)
        if (edit?.selected === target.id || prior?.day !== target.day || prior.start !== target.start)
          date = target.day
      }
      const hidden =
        !(i.event && !i.plans.length) &&
        !matches(savedItem, scope, date) &&
        !(finishing && matches(unfinished, scope, date))
      if (hidden) message += hiddenNote(savedItem, date)
      else if (activeList && activeList !== i.list) message += ' · Outside ' + activeList
      else if (follow && main === 'Lists' && !i.event) {
        // Keep Unscheduled open for the next task after planning one.
        if (!existing || selected !== 'Unscheduled') {
          if (!listMatch(savedItem, selected) || (tag && !savedItem.tags.includes(tag)))
            browse('All tasks', '', i.id, savedItem)
          else if (!existing) browse(selected, tag, i.id)
        }
      }
      if (main === 'Calendar' && !existing && !i.plans.length && isKept(i, keptLists)) message += ' · Kept on list'
      const conflict = target && target.start !== null && overlaps(items, i, target)[0]
      notify(message + (conflict ? ' · Overlaps ' + conflict.i.title : ''))
    }
    saveForm(next, message, options, moveDraft ?? editor.current, finish, intent)
  }
  function save(i: Item, message: string, target?: Plan, { occurrence, once, ...context }: SaveContext = {}) {
    const before = items.find((x) => x.id === i.id)
    if (i.revision !== before?.revision)
      return notify('This item changed elsewhere. Close and reopen it before saving.')
    if (!before) return submit({ i, message, target, series: [], ...context })
    // A shortcut moves one occurrence on the saved item. Only the editor
    // draft projects its other series onto their next occurrence dates.
    const editing = !once && edit?.item.id === i.id ? edit : undefined
    const source = occurrence ?? editing?.source
    const roots = before.plans.filter((x) => x.repeat)
    const splits: SeriesChange[] = []
    function apply(next: Item, k: number, target?: Plan) {
      const root = roots[k]
      if (!root) return submit({ i: next, message, target, series: splits, ...context })
      const editingDay = editing?.item.plans.find((p) => p.id === root.id)?.day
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
          target?.id === root.id ? (plans.at(-1) ? { ...plans.at(-1)!, day: target.day } : undefined) : target,
        )
      }
      if (JSON.stringify(base) === JSON.stringify(change)) return replace([root])
      function accept(scope: Scope) {
        ask(null)
        const plans = reviseSeries(root, at, change, scope)
        splits.push({ id: root.id, day: at, scope, change, exceptionId: plans.find((p) => p.id !== root.id)?.id })
        replace(plans)
      }
      if (once && occurrence?.series === root.id) return accept('once')
      if (change && JSON.stringify({ ...base, finished: change.finished }) === JSON.stringify(change))
        return accept('once')
      const goingToDay = root.start !== null && change?.start === null
      const isRule = change && (change.repeat !== root.repeat || change.until !== root.until)
      const entire = canEditEntireSeries(root, at, change)
      const otherDates = next.plans.map((p) => {
        // Other untouched series still show their editor projection here.
        const prior = roots.find((x) => x.id === p.id)
        const projected = editing?.item.plans.find((x) => x.id === p.id)
        return prior &&
          projected &&
          projected.day === p.day &&
          projected.repeat === p.repeat &&
          projected.until === p.until
          ? prior
          : p
      })
      const reason = (scope: Scope) => {
        if (!change) return
        const revised = reviseSeries(root, at, change, scope)
        if (!nextOccurrence(revised.at(-1)!))
          return 'No dates remain for this repeat and end date. Choose a different repeat or a later end date.'
        const day = replacementClash(root, revised, otherDates)
        if (day !== undefined) return 'Already on the Day list for ' + name(day) + '.'
      }
      const all = entire && change?.repeat && isRule ? reviseSeries(root, at, change, 'all').at(-1) : undefined
      const first = all && nextOccurrence(all)?.day
      ask(
        <Dialog
          title={
            root.start === null
              ? change
                ? 'Change repeating Day entry'
                : 'Remove repeating Day entry'
              : change
                ? 'Change repeating time'
                : 'Remove repeating time'
          }
          close={() => ask(null)}
        >
          <div className="stack seriesPrompt">
            <div>
              <b>{i.title}</b>
              <small>
                {name(at)} · {root.start === null ? 'Day list' : time(root.start)}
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
            {change && first != null && first !== change.day && (
              <small>
                Entire series starts {name(first)}. Choose This and future occurrences to start {name(change.day)}.
              </small>
            )}
            {(!isRule || goingToDay || (root.start === null && change?.start != null)) && (
              <SeriesChoice reason={reason('once')} choose={() => accept('once')}>
                This occurrence
              </SeriesChoice>
            )}
            {!goingToDay && (
              <>
                <SeriesChoice reason={reason('future')} choose={() => accept('future')}>
                  This and future occurrences
                </SeriesChoice>
                {entire ? (
                  <SeriesChoice reason={reason('all')} choose={() => accept('all')}>
                    Entire series
                  </SeriesChoice>
                ) : (
                  <small>Earlier dates stay on the Day list without a time.</small>
                )}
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
  function submit(update: Update) {
    const { i } = update
    const old = items.find((x) => x.id === i.id)
    const deadline = i.due
    const originals = new Map(old?.plans.map((p) => [p.id, p]))
    // Splitting a series for a reminder leaves the work on the same dates.
    // Neither the shortened original nor the new ID is a late move.
    const retained = new Set<string>()
    if (old?.due === deadline)
      for (const { id, day, scope, change, exceptionId } of update.series) {
        if (scope === 'all') continue
        retained.add(id)
        const root = originals.get(id)
        if (
          root &&
          change &&
          exceptionId &&
          change.day === day &&
          change.start === root.start &&
          change.minutes === root.minutes &&
          change.repeat === root.repeat &&
          change.until === root.until
        )
          retained.add(exceptionId)
      }
    // Completing or reversing an occurrence moves the deadline around existing plans.
    const conflict =
      deadline == null || i.done || (old && historyChanged(i, old))
        ? undefined
        : i.plans
            .flatMap((p) => {
              const other = originals.get(p.id)
              if (
                p.finished ||
                retained.has(p.id) ||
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
    if (conflict)
      warning({
        ...update,
        catalog,
        why: name(conflict.day) + (conflict.start !== null ? ' at ' + time(conflict.start) : ''),
      })
    else commit(update)
  }
  function complete(i: Item, p?: Plan, alert?: SaveOptions['alert']) {
    if (!i.done && p && isRoutine(p) && (p.finished || !doneOn(i, p))) return finish(i, p, alert)
    if (!i.done && p && doneOn(i, p)) {
      const reopened = reopenedOn(i, p.day)
      if (!reopened) return history(i)
      return save(
        reopened,
        'Completion removed' + (reopened.due === null ? '' : ' · Due ' + datedLabel(reopened.due)),
      )
    }
    if (i.done || !i.dueRepeat)
      return save({ ...i, done: !i.done }, i.done ? 'Task reopened' : 'Task completed', undefined, { alert })
    if (recorded(i, today)) return notify('Already completed today · Due ' + datedLabel(i.due!))
    const next = completeOccurrence(i, uid(), today)
    if (!next) return notify('The next deadline is outside the supported dates.')
    save(next, completedMessage(next), undefined, { alert })
  }
  function checkSuggestion(i: Item, d: number) {
    if (i.dueRepeat && i.due !== null && d > i.due && d !== today) {
      confirm({
        title: 'Complete the current deadline?',
        action: 'Complete ' + datedLabel(i.due),
        body: (
          <p>
            {i.title} still has a deadline on {name(i.due)}. This check completes that date first.
          </p>
        ),
        accept: () => complete(i),
      })
    } else complete(i)
  }
  function history(i: Item) {
    open(i, undefined, { showHistory: true })
  }
  function skip(i: Item) {
    const due = skipTo(i)
    if (due === undefined) return
    save(skipped(i, due), 'Skipped missed dates · Due ' + (due === today ? 'today' : datedLabel(due)))
  }
  // Both Day and Calendar reorder just the date of the visible occurrence.
  function dayOrder(p: Plan, dest: Plan, edge: 'before' | 'after'): SaveOptions['reorder'] {
    return {
      kind: 'day_entry',
      target: seriesKey(p),
      neighbor: seriesKey(dest),
      occurrence: p.series ? p.day : undefined,
      edge,
    }
  }
  function reorderTask(
    i: Item,
    dest: Item,
    edge: 'before' | 'after',
    date?: number,
    message = date === undefined ? 'Task order updated' : 'Day list order updated',
  ) {
    let reorder: SaveOptions['reorder']
    if (date === undefined) reorder = { kind: 'task', target: i.id, neighbor: dest.id, edge }
    else {
      const entry = dayEntry(i, date)
      const neighbor = dayEntry(dest, date)
      if (!entry || !neighbor) return
      reorder = dayOrder(entry, neighbor, edge)
    }
    saveForm(library, message, { reorder }, null, () => {
      close()
      notify(message)
    })
  }
  function move(
    i: Item,
    p: Plan | undefined,
    d: number,
    t: number | null,
    before?: string,
    { reminder, once }: { reminder?: number; once?: boolean } = {},
  ) {
    if (i.event && t === null) return
    if (p && p.start === null && t === null && p.day === d && reminder == null) {
      // Reordering applies on this date only, even on a daily series.
      const entries = calendarRows(blocks, d)
        .map((x) => x.p)
        .filter((x) => x.id !== p?.id)
      const dest = before ? entries.find((x) => x.id === before) : entries.at(-1)
      if (!dest) return
      const message = 'Day list order updated'
      return void persist(library, message, {
        reorder: dayOrder(p, dest, before ? 'before' : 'after'),
      }).then((saved) => {
        if (saved) notify(message)
      })
    }
    if (p && isRoutine(p) && p.finished) return notify('Reopen this Day entry before moving it.')
    if (p?.finished && t === null) return notify('Reopen this session before moving it to the Day list.')
    if (reminder != null && reminder <= now) return notify('No time left today. Choose another day.')
    const origin = p?.series ? p : undefined
    if (origin) {
      i = editingAt(i, origin)
      p = i.plans.find((x) => x.id === origin.series)
    }
    const rest = i.plans.filter((x) => x.id !== p?.id)
    if (t === null && dayEntry({ plans: rest }, d)) {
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
      reminder != null
        ? clock(reminder)
        : t === null && slot.start !== null
          ? slot.carry || toClock(slot.start, slot.alert || i.timing || settings.defaults)
          : conversion
            ? ''
            : slot.alert
    const dest: Plan = {
      ...slot,
      day: d,
      start: t,
      minutes: t === null ? slot.minutes : sessionMinutes(i, p),
      alert,
      order: t == null && (slot.start !== null || slot.day !== d) ? order : slot.order,
      ...(conversion ? { routine: undefined } : {}),
      carry,
      ...(t === null && slot.start !== null
        ? { repeat: undefined, monthAnchor: undefined, skip: undefined, until: undefined }
        : {}),
    }
    save(
      { ...i, plans: [...rest, dest] },
      reminder != null
        ? 'On today’s Day list · Reminder at ' + time(reminder)
        : 'Moved to ' +
            dateLabel(d) +
            (t === null ? ' · Day list' : ' · ' + time(t)) +
            (t === null && slot.start !== null
              ? ' · Session alerts removed' + (alert ? ' · Reminder at ' + alert : '')
              : '') +
            (conversion && carry ? ' · Kept ' + clockLabel(carry) + ' reminder' : ''),
      dest,
      { occurrence: origin, beforeId: before, once },
    )
  }
  function defer(i: Item, p: Plan | undefined, week: boolean) {
    // Deferring a future block must still move it forward. Overdue work
    // lands on the same weekday next week.
    const date = p?.day ?? today
    const d = week ? monday(Math.max(today, date)) + 7 + (date - monday(date)) : today
    const timed = p?.start != null
    const t = week ? (p?.start ?? null) : timed ? freeTime(items, d, p.minutes, p.id) : null
    if (timed && t === null) {
      notify('No opening left today between 9 AM and 5 PM. Choose a time manually.')
      return
    }
    move(i, p, d, t, undefined, { reminder: !week && !timed ? Math.min(1439, now + 120) : undefined })
  }
  function saveDayList(
    { day, tasks, draft }: DaySelection,
    started: number,
    insert?: NonNullable<SaveOptions['dayList']>['insert'],
    dropped = false,
  ) {
    if (readClock(zone).day !== started) return notify('The day changed. Review the dates again.')
    const count = tasks.length
    const message =
      (count === 1 ? '1 task' : count + ' tasks') +
      ' brought to ' +
      destination(day) +
      (scope.noUpcoming && day >= today
        ? ' · Hidden by ' + scope.name + (count === 1 ? ' because it has a plan' : ' because they have plans')
        : '')
    saveForm(
      library,
      message,
      {
        dayList: { day, tasks, insert },
        group: tasks.every(({ i }) => matches(i, scope)) ? { view: scope, text: '' } : undefined,
        alert: tasks.length === 1 ? sourceAlert(tasks[0].i) : undefined,
        addToTop: settings.addToTop && !dropped ? 'day_entry' : undefined,
      },
      draft ?? editor.current,
      () => {
        close()
        notify(message)
      },
    )
  }
  function offer(
    entries: Entry[],
    day: number,
    { before, dropped, previewed }: { before?: string; dropped?: boolean; previewed?: boolean } = {},
  ) {
    if (busy || !entries.length) return
    const start = today
    const blocked = entries.map((row) => dayBlockReason(row, day)).find(Boolean)
    if (blocked) return notify(blocked)
    const neighbor = before && plansFor(tasks, day, day).find(({ p }) => p.id === before)?.p
    if (before && !neighbor) return notify('The order changed. Try again.')
    const accept = () =>
      saveDayList(
        { day, tasks: entries },
        start,
        neighbor ? { neighbor: seriesKey(neighbor), edge: 'before' } : undefined,
        dropped,
      )
    const late = entries.filter(({ i }) => i.due !== null && day > i.due)
    const alerts = entries.filter(({ i, p }) => p?.start != null && alertTimes(p, i, settings.defaults).length)
    // The editor and Reschedule already show the reminder effect next to
    // the shortcut. The compact rows, drag and footer need their own warning.
    if (!late.length && (previewed || !alerts.length)) return accept()
    const one = entries.length === 1 ? entries[0].i : undefined
    const pendingRepeat = late.some(({ i }) => !!i.dueRepeat)
    confirm({
      title: late.length ? 'Work falls after the deadline' : 'Move to Day list?',
      action: late.length ? 'Keep deadline and continue' : 'Move to Day list',
      body: (
        <>
          {late.length > 0 && (
            <p>
              {one ? (
                <>
                  <b>{one.title}</b> {pendingRepeat ? 'still has an open deadline on' : 'is due'} {name(one.due!)}.
                </>
              ) : (
                <>
                  {late.length} of {entries.length} tasks will be planned after their{' '}
                  {pendingRepeat ? 'current open ' : ''}deadlines.
                </>
              )}{' '}
              Deadlines and due reminders will stay the same.
            </p>
          )}
          <p>
            {one ? <b>{one.title}</b> : entries.length + ' tasks'} will go on the Day list for {name(day)}.
          </p>
          {alerts.length > 0 && (
            <p>
              Moving {alerts.length === 1 ? 'this session' : alerts.length + ' sessions'} removes{' '}
              {alerts.length === 1 ? 'its' : 'their'} session alerts. Any original Day list reminders will be kept.
            </p>
          )}
        </>
      ),
      accept,
    })
  }
  function dropPlan(entry: Entry, day: number, time: number | null, before?: string) {
    if (busy) return
    if (time === null) return offer([entry], day, { before, dropped: true })
    move(entry.i, entry.p, day, time, undefined, { once: true })
  }
  const shortcutsForWork: Shortcuts = {
    busy,
    skip,
    defaults: settings.defaults,
    day(entry, day) {
      offer([entry], day, { previewed: true })
    },
    more(entry) {
      options(null)
      setRescheduling({ ...entry, day: today, alert: sourceAlert(entry.i) })
    },
  }
  function finish(i: Item, p: Plan, alert?: SaveOptions['alert']) {
    const current = editingAt(i, p)
    save(
      {
        ...current,
        plans: current.plans.map((x) => (x.id === seriesKey(p) ? { ...x, finished: !x.finished } : x)),
      },
      isRoutine(p)
        ? p.finished
          ? 'Day entry reopened'
          : 'Day entry completed'
        : p.finished
          ? 'Session reopened'
          : 'Session finished',
      undefined,
      { occurrence: p, alert, once: true },
    )
  }
  function checkSession(i: Item, p: Plan) {
    if (busy) return
    // A closed task or settled deadline needs its original reopen action.
    // Reopening a session alone leaves independent routine checks intact.
    if (doneOn(i, p)) return complete(i, p)
    if (p.finished) return finish(i, p)
    const entry = dayEntry(i, p.day)
    const message =
      entry && isRoutine(entry) && !entry.finished ? 'Session and Day entry finished' : 'Session finished'
    saveForm(library, message, { build: finishAgendaSession(i, p) }, null, () => notify(message))
  }
  function shift(i: Item, p: Plan, delta: number) {
    const siblings = calendarRows(blocks, p.day).map((x) => x.p)
    const index = siblings.findIndex((x) => x.id === p.id)
    if (index < 0 || !siblings[index + delta]) return
    const before = siblings[index + (delta < 0 ? -1 : 2)]?.id
    move(i, p, p.day, null, before)
  }
  function more(i: Item, context: MenuContext = {}) {
    close()
    const trigger = document.activeElement
    options({
      i,
      panel: context.moveOnly ? 'move' : 'actions',
      alert: sourceAlert(i),
      canSelect: context.planningDay === undefined && selectable(i, context.placement),
      anchor: trigger instanceof HTMLElement && trigger.closest('main') ? trigger : undefined,
      ...context,
    })
  }
  const actions = {
    edit: open,
    shift,
    preview: (i: Item, p: Plan | undefined, d: number, t: number | null) => {
      const descriptions: string[] = []
      if (t !== null) {
        const block = {
          ...(p ?? { id: '', alert: '', order: 0, finished: false }),
          day: d,
          start: t,
          minutes: sessionMinutes(i, p),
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
    pickList: (i: Item) => more(i, { moveOnly: true }),
    today: (i: Item) => {
      if (!i.done && !todaysEntry(i)) organizer.today(i)
    },
    move,
    complete,
    add,
    busy,
    checkSession,
    more: (i: Item, p?: Plan, anchor?: HTMLElement) =>
      more(i, { placement: p, calendar: true, orderFrom: 'Calendar', ...(anchor && { anchor }) }),
    schedule,
  }
  function openView(v?: View) {
    configure(v ?? null)
    popup('view')
  }
  /** Finish a draft when its save is confirmed, even by Retry in the error
   * notice. A draft that was edited or replaced since then stays as it is. */
  function saveDraft(
    message: string,
    options: SaveOptions,
    { attempt, current, remember }: Sent,
    finish: () => void,
  ) {
    const { conflict } = options
    void storeSave(library, message, {
      ...options,
      attempt,
      conflict:
        conflict &&
        (() =>
          current() ? conflict() : notify('Something changed elsewhere, so the earlier change wasn’t saved.')),
      settled(outcome, retry) {
        remember?.(outcome === 'unknown' ? retry : undefined)
        if (outcome !== 'saved') return
        if (current()) finish()
        notify(message)
      },
    })
  }
  /** Save one change to a group. It has a single Undo and ends the selection
   * with its review. Anything else opened before a Retry stays open. */
  function saveGroup(message: string, options: SaveOptions, sent: Sent) {
    const text = nameKey((main === 'Day' ? dayFilter : listState.current).query)
    saveDraft(message, { ...options, group: { view: scope, text } }, sent, selection.clear)
  }
  // Rows that a menu or command can start selecting from. A timed session on
  // Day isn't in the Day list, and a filter can hide the task altogether.
  function selectable(i: Item, p?: Plan) {
    const id = CSS.escape(i.id)
    return (
      p?.start == null &&
      !!document.querySelector(`main :is(.listTask[data-task="${id}"], [data-day-entry="${id}"])`)
    )
  }
  function search() {
    const row = document.activeElement?.closest<HTMLElement>('[data-task],[data-owner]')
    const id = row?.dataset.task ?? row?.dataset.owner
    const selectable = !!row?.matches('.listTask, [data-day-entry]')
    const planningDay = row?.dataset.planningDay ? Number(row.dataset.planningDay) : undefined
    selectCommand(id ? { id, placement: row?.dataset.placement, selectable, planningDay } : null)
    close()
    popup('search')
  }
  function currentCommand() {
    const target = commandTarget
    if (target?.planningDay === undefined) return target
    // A sync or midnight can remove a suggestion while Search is open.
    return planning
      .get(target.planningDay)
      ?.sections.some(({ rows }) => rows.some(({ i, p }) => i.id === target.id && p?.id === target.placement))
      ? target
      : null
  }
  // A pending save blocks a direct removal, but the next prompt can open.
  function promptsForRemoval(p: Plan) {
    return !!p.repeat || (p.start === null ? settings.confirmDayRemoval : settings.confirmUnschedule)
  }
  function removeFromRow(i: Item, p: Plan) {
    const daily = p.start === null
    const enabled = promptsForRemoval(p)
    if (enabled || i.event) visit.current++
    // Repeating sessions already ask which occurrences to remove.
    if (!enabled || p.repeat || i.event) return detach(i, p)
    const when = name(p.day, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
    confirm({
      title: daily ? 'Remove from Day list?' : 'Unschedule session?',
      action: daily ? 'Remove' : 'Unschedule',
      body: (
        <div className="planRemoval">
          <div className="removalSummary">
            {daily ? <CalendarDays /> : <Clock3 />}
            <div>
              <strong>{i.title}</strong>
              <small>{when}</small>
              {p.start !== null && <small>{range(p.start, p.minutes, p.day)}</small>}
            </div>
          </div>
          <p>
            The task stays in <b>{i.list}</b>.{i.plans.length > 1 && ' Its other plans won’t change.'}
          </p>
          {daily && p.alert && <small>This also removes the {clockLabel(p.alert)} reminder.</small>}
          {!daily && (p.carry || alertTimes(p, i, settings.defaults).length > 0) && (
            <small>Session reminders will also be removed.</small>
          )}
        </div>
      ),
      accept: () => detach(i, p),
    })
  }
  function detach(i: Item, p: Plan) {
    const remaining = { ...i, plans: i.plans.filter((x) => x.id !== seriesKey(p)) }
    const removal = seriesKey(p) + ':' + p.day
    if (i.event && !p.repeat) {
      ask(
        <Dialog title="Delete appointment?" close={() => ask(null)}>
          <div className="stack">
            <p>
              Delete {i.title} on {name(p.day)} and its reminders?
            </p>
            <div className="actions">
              <button onClick={() => ask(null)}>Cancel</button>
              <button
                className="primary"
                onClick={() => save(remaining, 'Appointment deleted', undefined, { removal })}
              >
                Delete appointment
              </button>
            </div>
          </div>
        </Dialog>,
      )
      return
    }
    const action =
      p.start !== null ? 'Unscheduled' : p.day === today ? 'Removed from Today' : 'Removed from Day list'
    save(remaining, i.event ? 'Appointment updated' : action + ' · Still in ' + i.list, undefined, {
      occurrence: p.series ? p : undefined,
      removal,
    })
  }
  const organizer: Organize = {
    estimating: !!estimates,
    editEstimates(scope, opener) {
      visit.current++
      estimateOpener.current = opener
      setEstimates(scope)
    },
    views,
    active: scope,
    toggleFocus,
    activeId,
    custom: !!resolved,
    openCustom: () => openCustom(keepSidebar),
    hiddenLists: lists.length - visibleLists.length,
    chooseView,
    items: matching,
    listKey,
    listState,
    lists: visibleLists,
    selected,
    tag,
    jump,
    browse,
    calendar,
    save,
    complete,
    checkSession,
    history,
    skip,
    open,
    checklist,
    capture: {
      view: taskView,
      lists: eligible,
      defaultList,
      hidden: defaultList && hiddenHere(draftTask('', defaultList, taskView.tagsAny?.[0])),
      key: captureKey,
      entryScope,
      pending: outstanding,
      quickSaves,
      identity: JSON.stringify([entryScope, settings.addToTop]),
      end: endEntry,
      add: (title, list, selectedList, choice, field, unconfirmed, settled) => {
        const task = draftTask(title, list, choice)
        // A changed implicit default is not a user edit. Replay the original
        // batch unless the person changed a choice in this draft.
        const sent = entryAttempt(
          unconfirmed,
          { choice: choice && tagId(choice), tags: entryTags(task), list: listIdFor(list)!, selectedList },
          entryScope,
          title,
          settings.addToTop,
        )
        // A retyped entry belongs to this input before the task can appear
        // in a refresh, even if the unanswered save began on a previous visit.
        sent.field = field
        const message = (saved: Item) =>
          'Added to ' +
          saved.list +
          ' · ' +
          captureDay +
          (focus && !saved.focus
            ? hiddenNote(saved)
            : missedCondition(saved, scope, viewDate)
              ? ' · Hidden by ' + scope.name
              : '')
        const current = visit.current
        let confirmationVisit = current
        return storeSave(library, message(task), {
          attempt: sent,
          // A new Retry can show feedback here. The original input and
          // filters still belong to the visit that submitted the draft.
          onRetry() {
            confirmationVisit = visit.current
          },
          item: { id: sent.id, value: { ...task, id: sent.id } },
          addToTop: settings.addToTop ? (main === 'Day' ? 'day_entry' : 'task') : undefined,
          // Retry in the error notice can confirm this after the first attempt failed.
          settled(outcome, retry, confirmed) {
            // An empty input can retire the Retry row as soon as the task
            // arrives. Still acknowledge the save on the same screen.
            const removed = outcome === 'saved' && !stillSaved(sent.id)
            if (outcome === 'saved' && !removed && confirmationVisit === visit.current) {
              // Another device may have renamed the destination since Add.
              const saved = confirmed?.library.items.find((i) => i.id === sent.id)
              notify(message(saved ?? task))
            }
            if (sent.ended) return dismissRetry(retry)
            if (removed) {
              endEntry(sent)
              if (confirmationVisit === visit.current)
                notify('This task was added, then deleted elsewhere. Add it again if you still need it.')
              return
            }
            sent.retry = outcome === 'unknown' ? retry : undefined
            sent.scope = entryScope
            sent.title = title
            hold((entries) => {
              const others = entries.filter((e) => e !== sent)
              return outcome === 'unknown' ? [...others, sent] : others
            })
            const sameDraft = settled(outcome)
            if (outcome !== 'saved') return
            if (current !== visit.current) return
            if (sameDraft && main === 'Day') setDayFilter((active) => (active === dayFilter ? openTasks : active))
          },
        })
      },
      several: enterSeveral,
      added,
    },
    selection,
    group: { items, zone, busy, save: saveGroup },
    select: (i) => {
      close()
      selection.start(i.id)
    },
    duplicate: (i) => {
      close()
      setDuplicating(i.id)
    },
    deleteTask,
    reschedule: shortcutsForWork.more,
    offer,
    openView,
    defer,
    newList: (previous) => {
      close()
      setListEditor({ original: catalog.lists.find((l) => l.name === previous) })
    },
    more,
    finish,
    today: (i) => {
      const current = todaysEntry(i)
      if (current) return detach(i, current)
      const added = plan(today)
      save({ ...i, plans: [...i.plans, added] }, 'Added to Today · Still in ' + i.list, added, {
        addToTop: settings.addToTop ? 'day_entry' : undefined,
      })
    },
    schedule,
    remove: detach,
    removalDisabled: (p) => busy && !promptsForRemoval(p),
    removeFromRow,
    move: (i, list, moveDraft) => {
      if (i.list !== list) save({ ...i, list }, 'Moved to ' + list, undefined, { moveDraft })
    },
    order: (rows, i, dest) => {
      if (!rows.includes(i) || !rows.includes(dest) || i === dest) return
      const dated = main === 'Day'
      const day = dated ? dayEntry(i, agendaDay) : undefined
      if (
        dated
          ? doneOn(i, day) !== doneOn(dest, dayEntry(dest, agendaDay))
          : main !== 'Lists' || !lists.includes(selected)
      )
        return
      if ([i, dest].some((row) => items.find((x) => x.id === row.id)?.revision !== row.revision)) {
        close()
        return notify('The list changed. Check the order and try again.')
      }
      // Neighbors in a sorted list say nothing about the manual order.
      if (!dated && listState.current.sort) return notify('Return to manual order to move tasks up or down.')
      const edge = rows.indexOf(i) < rows.indexOf(dest) ? 'after' : 'before'
      return reorderTask(i, dest, edge, dated ? agendaDay : undefined)
    },
  }
  // Keep only the origin in the menu. A sync can change the visible ends
  // while it is open, including which tasks still have a standalone Day row.
  function menuOrder({ orderFrom, i, placement, moveOnly }: NonNullable<typeof menu>) {
    if (!orderFrom || orderFrom !== main || moveOnly) return
    const source = tasks.find((row) => row.id === i.id)
    // The menu heading still names the task as it was when opened.
    if (!source || source.title !== i.title) return
    let rows: Item[]
    if (orderFrom === 'Lists') {
      if (!activeList || listState.current.sort) return
      rows = filteredTasks(listRows(organizer), listState.current)
    } else {
      if (placement?.start !== null || dayEntry(source, placement.day)?.id !== placement.id) return
      if (orderFrom === 'Day') {
        if (placement.day !== agendaDay) return
        rows = agendaRows(tasks, agendaDay, agendaFilter).group(source)
      } else rows = calendarRows(blocks, placement.day).map(({ i }) => i)
    }
    if (rows.length < 2 || !rows.includes(source)) return
    const first = rows[0]!
    const last = rows.at(-1)!
    return {
      top:
        source === first ? undefined : () => reorderTask(source, first, 'before', placement?.day, 'Moved to top'),
      bottom:
        source === last ? undefined : () => reorderTask(source, last, 'after', placement?.day, 'Moved to bottom'),
    }
  }
  const route = {
    main,
    listFilter: selectedId,
    tag,
    viewId: resolved ? 'Everything' : activeId,
    focus,
    custom: resolved ? custom : undefined,
    dayFilter,
    agendaDate,
    calendarDate,
    mode,
    phoneMode,
  }
  const endMode = estimates
    ? () => estimateBack.current?.()
    : selection.active && screen !== 'sidebar'
      ? selection.clear
      : undefined
  const [requestedSection, requestSection] = useState<DisplayTarget['section']>()
  const { rememberScroll, display, group } = useNavigation(
    catalog,
    start,
    pinned,
    route,
    allowedIds,
    listState,
    screen === 'sidebar' ? 'overlay' : window.PlannerAndroid && sidebar.visible ? 'pinned' : null,
    () => {
      popup(screen === 'sidebar' ? null : 'sidebar')
    },
    endMode,
    (r, restoreView) => {
      close()
      selectMain(r.main)
      if (restoreView) {
        setChoice(r.custom ?? r.viewId)
        setFocus(r.focus)
      }
      selectList(r.listFilter)
      setTag(r.tag)
      reveal(undefined)
      setDayFilter(r.dayFilter)
      setAgendaDate(r.agendaDate)
      setMode(r.mode)
      setPhoneMode(r.phoneMode)
      setCalendarDate(r.calendarDate)
      setMonth(r.calendarDate ?? today)
      setShowBoth(false)
      scrollTo(null)
    },
  )
  function showRequest(target: DisplayTarget) {
    if (target.screen === 'task' || target.screen === 'checklist') {
      const task = items.find((i) => i.id === target.task_id && !i.event)
      if (!task) return false
      if (target.screen === 'checklist') checklist(task)
      else open(task)
    } else {
      const place = displayPlace(target, route, catalog, views, mobile)
      if (!place) return false
      if (place.route.custom) lastRequest.current = place.route.custom
      display(place.route, place.filter)
      requestSection(target.section)
    }
    return true
  }
  useLayoutEffect(() => {
    if (!requestedSection) return
    requestSection(undefined)
    if (!planning.get(agendaDay)?.sections.some((section) => section.kind === requestedSection)) {
      const label = { overdue: 'Overdue', missed: 'Missed', due: 'Due' }[requestedSection]
      notify('No tasks to plan in ' + label + '.')
    }
  }, [requestedSection])
  // An alert can go stale at any time. Confirm it, then edit the latest records.
  const alertEdits = {
    estimating: !!estimates,
    finish({ i, p, primary }: AlertWork, alarm: Alarm, whole?: boolean) {
      // The save checks this again. Another device can still handle it first.
      const alert = { id: alarm.id, at: alarm.at }
      if (!whole && p && (alarm.kind === 'session' || isRoutine(p))) finish(i, p, alert)
      else if (whole || primary) complete(i, undefined, alert)
    },
    reschedule({ i, p }: AlertWork, { id, at }: Alarm) {
      const alert = { id, at }
      if (i.event) open(i, p, { alert })
      else {
        close()
        setRescheduling({ i, p, day: today, alert })
      }
    },
    items,
    open,
    reminder,
  }
  const latest = useRef(alertEdits)
  useLayoutEffect(() => {
    latest.current = alertEdits
  })
  // A lookup may finish after a new editor, share draft, or nested dialog
  // opens. Only navigate or save from the same visit and dialog.
  function alertVisit() {
    const top = () => Array.from(document.querySelectorAll('dialog[open]')).at(-1)
    const dialog = top()
    const current = visit.current
    return () => current === visit.current && dialog === top()
  }
  const finishEdit = () => notify('Finish the current edit before opening another item.')
  useEffect(() => {
    const showItem = async (event: Event) => {
      if (latest.current.estimating || document.querySelector('dialog[open]')) return finishEdit()
      const current = alertVisit()
      const id = (event as CustomEvent<string>).detail
      if (!(await refreshNotificationPlan())) return
      if (!current()) return finishEdit()
      const i = latest.current.items.find((x) => x.id === id)
      if (!i) return notify('This task or appointment is no longer available.')
      latest.current.open(
        i,
        i.plans.find((p) => !p.finished),
      )
    }
    window.addEventListener('planner:open', showItem)
    return () => window.removeEventListener('planner:open', showItem)
  }, [])
  // This effect follows the listener above. A cold start then opens its item.
  useEffect(() => {
    const id = new URL(location.href).searchParams.get('item')
    if (!id) return
    window.history.replaceState(window.history.state, '', location.pathname + location.hash)
    window.dispatchEvent(new CustomEvent('planner:open', { detail: id }))
  }, [])
  const alertActions: AlertActions = {
    items,
    busy,
    open(alarm) {
      const work = alertWork(items, alarm)
      if (work) open(work.i, work.p)
      else notify('This task or appointment is no longer available.')
    },
    async finish(alarm, { whole, described } = {}) {
      const active = alertVisit()
      const before = described ?? alertWork(items, alarm)
      const current = await findAlarm(alarm.id, alarm.at)
      if (!current || !active()) return
      const work = alertWork(latest.current.items, current)
      // A card describes its work with the alarm's text alone.
      const same = current.title === alarm.title && (described || current.body === alarm.body)
      if (!before || !work || !same || !sameWork(before, work)) return alertChanged()
      latest.current.finish(work, current, whole)
    },
    async reschedule(alarm) {
      const active = alertVisit()
      const current = await findAlarm(alarm.id, alarm.at)
      if (!current || !active()) return
      const work = alertWork(latest.current.items, current)
      if (work) latest.current.reschedule(work, current)
      else alertChanged()
    },
    more(alarm) {
      close()
      remind({ alarm, pick: false })
    },
  }
  useAlertRequests(async ({ id, at, view }) => {
    if (estimates || document.querySelector('dialog[open]')) return finishEdit()
    const active = alertVisit()
    const alarm = await findAlarm(id, at, true)
    if (!alarm) return
    if (!active()) return finishEdit()
    if (view === 'reschedule') {
      const work = alertWork(latest.current.items, alarm)
      return work ? latest.current.reschedule(work, alarm) : alertChanged()
    }
    close()
    remind({ alarm, pick: view === 'snooze' })
  })
  async function undoLast() {
    if (await undo()) notify('Change undone')
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return
      if (estimates) {
        if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
          e.preventDefault()
          estimateBack.current?.()
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') e.preventDefault()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (screen === 'search') close()
        else if (!document.querySelector('dialog[open]')) search()
        return
      }
      if (
        document.querySelector('dialog[open]') ||
        (e.target as HTMLElement)?.closest('input,textarea,select,.pickerTrigger,[contenteditable]')
      )
        return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && canUndo) {
        e.preventDefault()
        void undoLast()
        return
      }
      if (e.key === 'Escape') {
        if (endMode) endMode()
        else popup(null)
      }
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
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
    }
  })
  function toggleSidebar() {
    if (screen === 'sidebar') popup(null)
    else if (!sidebar.wide) popup('sidebar')
    else pin(!pinned)
  }
  let modal: ReactNode = null
  if (screen === 'shortcuts') modal = <KeyboardGuide current={main} close={close} />
  if (screen === 'appearance') modal = <Appearance close={close} />
  if (screen === 'access') modal = <Access close={close} />
  if (screen === 'settings') modal = <PlanningPreferences close={close} open={popup} />
  if (screen === 'review')
    modal = (
      <Bulk
        defaults={settings.defaults}
        entries={planning.get(today)?.review ?? []}
        zone={zone}
        busy={busy}
        close={close}
        save={(review) => saveDayList(review, today)}
      />
    )
  if (screen === 'search')
    modal = (
      <Finder
        o={{ ...organizer, items, lists }}
        selection={currentCommand()}
        checkSuggestion={checkSuggestion}
        several={main === 'Calendar' ? undefined : () => enterSeveral('')}
        undo={
          canUndo
            ? () => {
                close()
                void undoLast()
              }
            : undefined
        }
        go={navigate}
        goToday={() => {
          navigate('Day')
          chooseDay(today)
        }}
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
        previous={original}
        stale={staleList}
        atStart={lists[0] === original?.name}
        atEnd={lists.at(-1) === original?.name}
        order={(direction, draft) => {
          const intent = direction < 0 ? 'up' : 'down'
          if (draft.retryUnchanged(intent)) return
          const name = original!.name
          const from = lists.indexOf(name)
          const neighbor = lists[from + direction]
          if (from < 0 || !neighbor) return
          saveForm(
            library,
            'List order updated',
            {
              reorder: { kind: 'list', target: name, neighbor, edge: direction < 0 ? 'before' : 'after' },
            },
            draft,
            () => {
              close()
              notify('List order updated')
            },
            intent,
          )
        }}
        usedIn={dependentViews.map((v) => v.name)}
        close={close}
        save={listChange}
        remove={
          original && lists.length > 1 && !items.some((i) => i.list === original.name) && !dependentViews.length
            ? deleteList
            : undefined
        }
      />
    )
  if (menu) {
    const { i, placement } = menu
    modal =
      menu.calendar && placement?.start != null ? (
        <CalendarActions
          o={organizer}
          i={i}
          p={placement}
          anchor={menu.anchor}
          close={close}
          showList={() => {
            // Appointments belong to a calendar list but aren't tasks in Lists.
            if (i.event) {
              calendar(i, placement)
              selectSource(i.list)
              revealOutside(i, i.list)
            } else browse(i.list, '', i.id)
          }}
        />
      ) : (
        <TaskActions
          o={organizer}
          {...menu}
          show={(panel) => options({ ...menu, panel })}
          order={menuOrder(menu)}
          close={close}
        />
      )
  }
  // Outside the lists and dates below, so a change elsewhere can't reset the text.
  if (several)
    modal = (
      <BulkEntry
        text={several.text}
        lists={eligible}
        preferred={[several.list, listIdFor(defaultList)].map((id) => catalog.lists.find((l) => l.id === id))}
        tags={taskView?.tagsAny}
        when={captureDay}
        hidden={organizer.capture.hidden}
        close={close}
        add={(titles, list, choice, attempt) => {
          const { addToTop } = settings
          const draft = draftTask('', list.name, choice)
          const message =
            counted(titles.length) +
            ' added to ' +
            list.name +
            ' · ' +
            captureDay +
            (missedCondition(draft, scope, viewDate) ? ' · Hidden by ' + scope.name : '')
          const build = createTasks(titles, draft, addToTop, uid)
          const sent = attempt(titles, list.id, entryTags(draft), draft.focus, draft.plans[0]?.day, addToTop)
          saveDraft(message, { build }, sent, () => {
            if (main === 'Day') setDayFilter(openTasks)
            close()
            setAdded({ draft: several.draft })
          })
        }}
      />
    )
  if (duplicating)
    modal = (
      <DuplicateTask
        item={items.find((i) => i.id === duplicating && !i.event)}
        hiddenHere={hiddenHere}
        close={close}
        save={(i, { title, schedule, allowLate, reviewedDay }, sent, conflict) => {
          const { id } = sent.attempt
          const copy = copyOf(i, { title, schedule })
          const shown = matches(copy, scope, viewDate)
          const message =
            'Duplicated in ' + i.list + (schedule ? '' : ' · Unscheduled') + (shown ? '' : hiddenNote(copy))
          const build = duplicateTask(i, { id, title, schedule, reviewedDay, top: settings.addToTop })
          saveDraft(message, { build, allowLate, conflict }, sent, () => {
            if (main === 'Lists' && shown && listMatch(copy, selected) && (!tag || i.tags.includes(tag)))
              browse(selected, tag, id)
            else close()
          })
        }}
      />
    )
  if (screen === 'reminders')
    modal = <Notifications items={items} open={open} close={close} zone={zone} more={alertActions.more} />
  if (screen === 'fields') modal = <FieldSettings close={close} />
  if (screen === 'view' || screen === 'custom' || screen === 'sidebarFilter')
    modal = (
      <ViewEditor
        current={seed}
        focus={focus}
        apply={screen === 'view' ? undefined : applyCustom}
        source={activeList ? selectedId : undefined}
        close={close}
        remove={
          builder
            ? (draft) => {
                if (draft.retryUnchanged('delete')) return
                if (!views.some((x) => x.id === builder.id && x.revision === builder.revision))
                  return notify('This view changed elsewhere. Reopen it before deleting.')
                confirm({
                  title: 'Delete view?',
                  action: 'Delete view',
                  body: 'Delete “' + builder.name + '”? All lists and tasks stay in place.',
                  accept: () =>
                    saveForm(
                      { ...library, views: views.filter((g) => g.id !== builder.id) },
                      'View deleted',
                      {},
                      draft,
                      () => {
                        close()
                        notify('View deleted')
                      },
                      'delete',
                    ),
                })
              }
            : undefined
        }
        save={(v, draft) => {
          if (builder && !views.some((x) => x.id === builder.id && x.revision === builder.revision))
            return notify('This view changed elsewhere. Reopen it before saving.')
          const saved = { ...v, id: v.id ?? uid(), revision: builder?.revision }
          const next = builder ? views.map((x) => (x.id === builder.id ? saved : x)) : [...views, saved]
          saveForm({ ...library, views: next }, 'View saved', {}, draft, () => {
            if (!builder) chooseView(saved)
            else close()
            if (keepSidebar) popup('sidebar')
          })
        }}
      />
    )
  if (edit)
    modal = (
      <Details
        ref={editor}
        key={edit.item.id + (edit.suggestTime !== undefined ? ':schedule' : '')}
        {...edit}
        duplicates={edit.shared ? { open, append: appendNote } : undefined}
        items={items}
        candidates={tasks}
        chooseTags={edit.fresh && !edit.shared ? taskView.tagsAny : undefined}
        hiddenHere={edit.fresh && !edit.shared ? hiddenHere : undefined}
        addAt={add}
        lists={edit.fresh && !edit.shared ? (main === 'Lists' ? viewDestinations : eligible) : catalog.lists}
        unschedule={detach}
        sessionActions={
          edit.source?.start != null && !edit.newSession && !estimates
            ? () => {
                const original = items.find((x) => x.id === edit.item.id)
                if (!original || original.revision !== edit.item.revision)
                  return notify('This item changed elsewhere. Close and reopen it.')
                more(original, { placement: edit.source, calendar: true })
              }
            : undefined
        }
        close={close}
        day={edit.shared ? today : main === 'Calendar' ? day : main === 'Day' ? agendaDay : today}
        save={(item, message, p, addToTop) => save(item, message, p, { addToTop })}
        defer={defer}
        shortcuts={shortcutsForWork}
      />
    )
  const shelf = (date: number, week = false) => (
    <PlanningShelf
      o={organizer}
      device={catalog.device_id}
      date={date}
      week={week}
      reveal={requestedSection}
      showSource={settings.showListNames && !activeList}
      sections={planning.get(date)?.sections ?? []}
      shortcuts={shortcutsForWork}
      review={() => popup('review')}
      drop={dropPlan}
      preview={(i, p, d, t) =>
        t === null && p?.start != null
          ? alertTimes(p, i, settings.defaults).length
            ? 'Removes session alerts'
            : ''
          : actions.preview(i, p, d, t)
      }
      check={checkSuggestion}
    />
  )
  const label =
    layout === 'Day'
      ? name(day, { weekday: mobile ? 'short' : 'long', month: mobile ? 'short' : 'long', day: 'numeric' })
      : name(day, { month: 'long', year: 'numeric' })
  const destinations = <Destinations selected={main} choose={(dest) => navigate(dest, true)} />
  const slots = main === 'Day' && scope.hasTimeSlot == null ? dayFilter.hasTimeSlot : undefined
  const filtered = activeId !== 'Everything' || !!activeList || slots !== undefined
  // Keep a single toolbar row while choosing filters on a phone. Wrapping
  // badges would move the next sidebar target under the owner's finger.
  const drawerBadges = keepSidebar && mobile
  function viewBadge(label: string, title: string, clear: () => void) {
    return (
      <button className="activeView" aria-label={title} title={title} onClick={clear}>
        <Layers />
        <span className="clip">{label}</span>
        <X />
      </button>
    )
  }
  const badges = filtered && (
    <div className="activeFilters">
      {resolved ? (
        <div className="activeView customBadge">
          <button
            aria-label={'Edit custom filter · ' + customLabel(resolved)}
            title={viewSummary(resolved)}
            aria-haspopup="dialog"
            onClick={() => openCustom(false)}
          >
            <SlidersHorizontal />
            <span className="clip">{customLabel(resolved)}</span>
          </button>
          <button aria-label="Clear custom filter" title="Clear custom filter" onClick={clearCustom}>
            <X />
          </button>
        </div>
      ) : (
        activeId !== 'Everything' &&
        viewBadge(scope.name, 'Clear saved view · ' + scope.name, () => chooseView(views[0]!))
      )}
      {slots !== undefined &&
        viewBadge(slotLabel(slots), 'Clear time filter · ' + slotLabel(slots), () => {
          close()
          setDayFilter({ ...dayFilter, hasTimeSlot: undefined })
        })}
      {activeList && (
        <button
          className="activeList"
          aria-label={'Clear list filter · ' + activeList}
          title={'Clear list filter · ' + activeList}
          onClick={() => selectSource()}
        >
          <ListDot list={activeList} />
          <span className="clip">{activeList}</span>
          <X />
        </button>
      )}
    </div>
  )
  return (
    <ShellLayout ref={sidebar.frame} toast={toast} message={notify}>
      <header className="toolbar topbar" inert={!!estimates}>
        <div className="brandline">
          <IconButton
            label="Toggle sidebar"
            title={activeList ? 'Showing ' + activeList + ' on all tabs' : 'Toggle sidebar'}
            className={'icon' + (filtered ? ' filtered' : '')}
            aria-expanded={sidebar.visible}
            onClick={toggleSidebar}
          >
            <PanelLeft />
          </IconButton>
          <CalendarDays />
          <b>Planner</b>
        </div>
        {!mobile && destinations}
        <button
          className="focusToggle"
          aria-label="Focus"
          aria-pressed={focus}
          title={focus ? 'Turn off Focus' : 'Turn on Focus · Starred items only'}
          onClick={toggleFocus}
        >
          <Star fill={focus ? 'currentColor' : 'none'} />
          {!mobile && focus && (
            <>
              <span>Focus</span>
              <X />
            </>
          )}
        </button>
        {!drawerBadges && badges}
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
        <SyncButton />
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
      <div className={sidebar.dragging ? 'workspace resizingSidebar' : 'workspace'}>
        {drawer && <button aria-label="Close sidebar" className="scrim" onClick={close} />}
        {sidebar.visible && (
          <aside id="library" className={drawer ? 'overlay' : ''} inert={!!estimates}>
            {drawer && (
              <div className={drawerBadges ? 'row drawerHeader' : 'row'}>
                {drawerBadges && badges ? badges : <h3 className="grow">Planner</h3>}
                <IconButton label="Dismiss sidebar" onClick={close}>
                  <X />
                </IconButton>
              </div>
            )}
            <div className="sidebarScroll">
              <Browser
                o={organizer}
                main={main}
                selectSource={selectSource}
                keepOpen={keepSidebar ? () => popup('sidebar') : undefined}
                quickAdd={main === 'Calendar' ? (l) => add(day, null, false, l) : undefined}
              >
                {main === 'Calendar' && (
                  <Month
                    selected={day}
                    month={month}
                    step={(delta) => setMonth(nextMonth(month - at(month).getUTCDate() + 1, delta))}
                    go={(d) => {
                      show(d)
                      if (screen === 'sidebar') close()
                    }}
                  />
                )}
              </Browser>
              {main === 'Calendar' && !scope.hasTimeSlot && (
                <Backlog
                  key={activeId + ':' + selectedId}
                  tasks={tasks}
                  actions={actions}
                  open={sidebar.backlogOpen}
                  toggle={sidebar.toggleBacklog}
                  add={() => add(day, null, true)}
                />
              )}
            </div>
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
                <span>Settings</span>
              </IconButton>
            </div>
          </aside>
        )}
        {!estimates && sidebar.separator}
        <main className="planner" key={group}>
          {main === 'Lists' ? (
            <TaskLists key={listKey} o={organizer} restoreFocus={!drawer} />
          ) : main === 'Day' ? (
            <DayAgenda
              o={{ ...organizer, items: tasks }}
              date={agendaDay}
              chooseDay={chooseDay}
              showSource={settings.showListNames && !activeList}
              taskFilter={agendaFilter}
              setTaskFilter={({ status, query }) => setDayFilter({ ...dayFilter, status, query })}
              planning={shelf(agendaDay)}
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
                <div className="segment" role="group" aria-label="Calendar range">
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
                </>
              )}
              {layout === 'Day' && shelf(day)}
              <Schedule
                planning={{
                  count: (d) => (d < today ? 0 : (planning.get(d)?.count ?? 0)),
                  panel: (d) => shelf(d, true),
                }}
                pane={calendarPane}
                setPane={(calendarPane) => {
                  setShowBoth(false)
                  patch({ calendarPane })
                }}
                mobile={mobile}
                actions={actions}
                blocks={blocks}
                active={day}
                select={(d) => {
                  show(d)
                  switchMode('Day')
                }}
                days={days}
                anchor={anchor}
              />
              {!mobile && calendarPane !== 'Day list' && (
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
          {estimates && (
            <QuickEstimates
              scope={estimates}
              back={estimateBack}
              close={() => setEstimates(undefined)}
              save={saveDraft}
              notify={notify}
            />
          )}
          {mobile && main !== 'Calendar' && !selection.active && !estimates && (
            <IconButton
              label={
                main === 'Day' ? 'Add task to ' + (agendaDay === today ? 'Today' : name(agendaDay)) : 'New item'
              }
              className="primary fab"
              onClick={newTask}
            >
              <Plus />
            </IconButton>
          )}
        </main>
      </div>
      <DisplayRequests
        catalog={catalog}
        busy={
          busy ||
          (!!screen && screen !== 'sidebar') ||
          sidebar.dragging ||
          !!estimates ||
          selection.active ||
          quickSaves.drafts.length > 0
        }
        drawerOpen={drawer}
        visit={visit}
        open={showRequest}
        notify={notify}
      />
      <DialogNotice>{notice}</DialogNotice>
      {mobile && !selection.active && !estimates && destinations}
      {modal}
      {rescheduling && (
        <Reschedule
          entry={rescheduling}
          items={items}
          zone={zone}
          actions={shortcutsForWork}
          close={() => setRescheduling(null)}
          edit={() => open(rescheduling.i, rescheduling.p)}
          schedule={() => {
            const { i, p } = rescheduling
            open(
              i,
              p,
              p
                ? { suggestTime: p.start === null ? (rescheduling.planningDay ?? today) : undefined }
                : { newSession: suggestSession(items, rescheduling.planningDay ?? today, p, i.estimateMinutes) },
            )
          }}
          move={(d, t, reminder) => {
            if (readClock(zone).day !== rescheduling.day) return notify('The day changed. Review the dates again.')
            move(rescheduling.i, rescheduling.p, d, t, undefined, { reminder, once: true })
          }}
        />
      )}
      {listed && (
        <ChecklistDialog
          key={listed.id}
          i={listed}
          edit={() => open(listed, undefined, { field: 'checklist' })}
          close={close}
        />
      )}
      {reminder && (
        <AlertOptions
          key={reminder.alarm.id + '@' + reminder.alarm.at}
          {...alertActions}
          {...reminder}
          zone={zone}
          close={() => remind(null)}
          snoozed={(when) => {
            if (latest.current.reminder !== reminder) return
            remind(null)
            notify('Snoozed until ' + when)
          }}
          dismissed={() => {
            if (latest.current.reminder !== reminder) return
            remind(null)
            notify('Reminder dismissed')
          }}
        />
      )}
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
              <button
                className="primary"
                onClick={() => {
                  if (!(edit?.fresh && editor.current?.retryUnchanged())) commit(warn)
                }}
              >
                Keep deadline and continue
              </button>
            </div>
          </div>
        </Dialog>
      )}
      <Alerts {...alertActions} />
    </ShellLayout>
  )
}
