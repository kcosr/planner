import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'
import { flushSync } from 'react-dom'
import {
  Bell,
  Ellipsis,
  ChevronDown,
  ChevronUp,
  Pencil,
  CalendarClock,
  Check,
  Clock3,
  Flag,
  ListTodo,
  Plus,
  Repeat,
  Star,
  CalendarMinus,
  Users,
} from 'lucide-react'
import { Confirm, Dialog, IconButton } from './app/ui'
import { missingText, progress, tidy, written } from './checklist'
import { ChecklistField } from './checklistField'
import { useDuplicateLinks, type DuplicateActions } from './duplicateLink'
import { ItemLink, LinkedTitle } from './itemLink'
import { joinNote, trimUrl, webLink } from './links'
import { useFormDraft, useLibrary, type FormDraft } from './store'
import { estimateChoices, validMinutes } from './estimates'
import { tagKey } from './catalogNames'
import { ItemTags } from './itemTags'
import { DayShortcuts, dayEffect, type Shortcuts } from './reschedule'
import type { SaveOptions } from './records'
import { useKeptLists } from './keepOnList'
import { TagChoices } from './views'
import { DeadlineField } from './recurrence'
import {
  complete,
  completedMessage,
  corrected,
  doneOn,
  historyChanged,
  recorded,
  repeatSummary,
  settled,
  validRepeat,
  type Correction,
} from './deadlines'
import {
  usePreferences,
  type Field,
  type ScheduleField,
  fields,
  FieldSettings,
  PinField,
  Customize,
  Timing,
  timingLabel,
} from './preferences'
import {
  overlaps,
  clock,
  clockLabel,
  dateLabel,
  dayCollision,
  replacementClash,
  dayEntry,
  freeTime,
  firstDate,
  fromISO,
  lastDate,
  iso,
  isMissed,
  isRoutine,
  name,
  now,
  occurrences,
  overdue,
  plan,
  range,
  reviseSeries,
  sessionMinutes,
  suggestSession,
  time,
  today,
  uid,
  type Item,
  type Plan,
} from './calendar'

export function State({ i, p }: { i: Item; p?: Plan }) {
  return (
    <>
      {overdue(i) && (
        <span className="state red">
          <Flag />
          Overdue · {dateLabel(i.due!)}
        </span>
      )}
      {p && !i.event && !i.done && doneOn(i, p) && (
        <span className="state green">
          <Check />
          Completed for {dateLabel(p.day)}
        </span>
      )}
      {p && isMissed(i, p) && (
        <span className="state amber">
          <Clock3 />
          {p.start === null ? 'Unfinished' : 'Missed session'}
        </span>
      )}
    </>
  )
}
function Later({ later, timed }: { later: (week: boolean) => void; timed: boolean }) {
  return (
    <div className="quicktimes">
      <button
        className="border"
        type="button"
        title={timed ? 'Find the next open time today' : 'Keep this untimed and remind me later today'}
        onClick={() => later(false)}
      >
        <Clock3 />
        Later today
      </button>
      <button
        className="border"
        type="button"
        title="Keep the weekday and time next week"
        onClick={() => later(true)}
      >
        <CalendarClock />
        Next week
      </button>
    </div>
  )
}

const FormattedNote = lazy(() => import('./markdown'))
class Preview extends Component<{ value: string }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    // If an update removed the old chunk, retain the original text and the user's edits.
    const text = <pre>{this.props.value}</pre>
    if (this.state.failed)
      return (
        <>
          <small>Formatted preview unavailable. Showing the original text.</small>
          {text}
        </>
      )
    return (
      <Suspense fallback={text}>
        <FormattedNote value={this.props.value} />
      </Suspense>
    )
  }
}

function inputDay(value: string) {
  const day = fromISO(value)
  return day >= firstDate && day <= lastDate ? day : undefined
}

export function RepeatRule({ p, change }: { p: Plan; change: (fields: Partial<Plan>) => void }) {
  const label = p.start === null ? 'Repeat on Day list' : 'Repeat'
  return (
    <div className="fields recurring">
      <label>
        {label}
        <select
          aria-label={label}
          value={p.repeat ?? ''}
          onChange={(e) =>
            change({
              repeat: (e.target.value as Plan['repeat']) || undefined,
              until: undefined,
              skip: undefined,
              monthAnchor: undefined,
            })
          }
        >
          <option value="">Doesn’t repeat</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly · {name(p.day, { weekday: 'short' })}</option>
          <option value="monthly">Monthly on {name(p.day, { day: 'numeric' })}</option>
        </select>
      </label>
      {p.repeat ? (
        <label>
          Ends on (optional)
          <input
            aria-label="Repeat until"
            type="date"
            min={iso(p.day)}
            max={iso(lastDate)}
            value={p.until == null ? '' : iso(p.until)}
            onChange={(e) => {
              if (e.target.validity.badInput) return
              const until = inputDay(e.target.value)
              if (!e.target.value || until !== undefined) change({ until })
            }}
          />
        </label>
      ) : (
        <small>One time</small>
      )}
    </div>
  )
}

export function Overlap({ items, i, p }: { items: Item[]; i: Item; p: Plan }) {
  const all = overlaps(items, i, p)
  return all.length ? (
    <div className="overlapNote" role="status">
      <Clock3 />
      <span>
        Overlaps{' '}
        {all
          .map(
            (x) =>
              x.i.title +
              ' (' +
              (x.p.day === p.day ? '' : dateLabel(x.p.day) + ' · ') +
              range(x.p.start!, x.p.minutes, x.p.day) +
              ')',
          )
          .join(', ')}
        . Both can stay.
      </span>
    </div>
  ) : null
}
function Note({ value, change, editing }: { value: string; change: (text: string) => void; editing?: boolean }) {
  const [preview, toggle] = useState(!!value && !editing)
  return (
    <div className="note">
      <div className="row">
        <b className="grow">Notes</b>
        <div className="segment">
          <button type="button" aria-pressed={!preview} onClick={() => toggle(false)}>
            Edit
          </button>
          <button type="button" aria-pressed={preview} onClick={() => toggle(true)}>
            Preview
          </button>
        </div>
      </div>
      {preview ? (
        <div className="renderNote" tabIndex={0}>
          {value ? <Preview value={value} /> : <small>Nothing to preview yet.</small>}
        </div>
      ) : (
        <textarea
          aria-label="Notes"
          rows={3}
          placeholder="Add notes or paste Markdown…"
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </div>
  )
}
// Keep post-submit corrections and removals keyed by the occurrence they
// edit. A newly confirmed completion was never in the original draft.
function resumeChanges(sent: Item, draft: Item, saved: Item) {
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
  const later: Partial<Item> = Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => !same(value, sent[key as keyof Item])),
  )
  for (const key of ['plans', 'checklist'] as const) if (later[key] && !same(saved[key], sent[key])) return
  const deadline = (i: Item) => [i.due, i.dueRepeat, i.done]
  if (!same(deadline(draft), deadline(sent)) && !same(deadline(saved), deadline(sent))) return
  if (later.completions && historyChanged(saved, sent)) {
    const before = new Map(sent.completions.map((c) => [c.id, c]))
    const wanted = new Map(draft.completions.map((c) => [c.id, c]))
    const confirmed = new Map(saved.completions.map((c) => [c.id, c]))
    for (const [id, c] of before) {
      if (same(wanted.get(id), c)) continue
      if (!same(confirmed.get(id), c)) return
      const edit = wanted.get(id)
      if (edit) confirmed.set(id, edit)
      else confirmed.delete(id)
    }
    later.completions = [...confirmed.values()]
  }
  return { ...saved, ...later }
}

// Tag order is incidental. Toggling a tag twice must still match a pending Add.
function draftValue(item: Item) {
  return JSON.stringify({ ...item, tags: [...item.tags].sort() })
}

// Keep a proposed session within the chosen day, including late grid slots.
function estimatedSlot(start: number, minutes: number) {
  return { start: Math.min(start, 1440 - minutes), minutes }
}

export type EditorDraft = FormDraft & {
  item?: Item
  tagIds?: ReadonlyMap<string, string | undefined>
  resume?: (sent: Item, saved: Item) => boolean
}
type Props = {
  ref: Ref<EditorDraft>
  shared?: boolean
  duplicates?: DuplicateActions
  newSession?: Plan
  /** Date to propose a time block for an existing untimed entry. */
  suggestTime?: number
  shortcuts: Shortcuts
  showPlan?: boolean
  /** Start in this field, whether or not it is pinned. */
  field?: Field
  showHistory?: boolean
  addAt: (day: number, time: number) => void
  item: Item
  items: Item[]
  candidates: Item[]
  chooseTags?: string[]
  /** Why the active view would hide this new item. */
  hiddenHere?: (i: Item) => string | undefined
  lists: string[]
  unschedule: (i: Item, p: Plan) => void
  sessionActions?: () => void
  selected?: string
  fresh: boolean
  day: number
  close: () => void
  save: (item: Item, message: string, show?: Plan, addToTop?: SaveOptions['addToTop']) => void
  defer: (item: Item, p: Plan | undefined, week: boolean) => void
}

// React's autoFocus runs while the dialog is still closed. Let showModal()
// focus the title natively when the new item editor becomes interactive.
export function focusTitleOnOpen(input: HTMLInputElement | null) {
  if (input) input.autofocus = true
}

export function Details({
  ref,
  item,
  shared,
  duplicates,
  newSession,
  suggestTime,
  shortcuts,
  showPlan,
  field: opened,
  showHistory,
  items,
  candidates,
  chooseTags,
  hiddenHere,
  addAt,
  selected,
  fresh,
  day,
  close,
  save,
  defer,
  lists,
  unschedule,
  sessionActions,
}: Props) {
  const { layout, schedulePins, settings, patch: setPreference } = usePreferences()
  // Schedule starts the same editor on a proposed block. Expanding keeps
  // the draft, including its reminder and repeat rule, in this one form.
  const [initial, resetInitial] = useState(() =>
    newSession ? { ...item, plans: [...item.plans, newSession] } : item,
  )
  const [quick, setQuick] = useState(!!newSession)
  const [proposal, resetProposal] = useState(() => {
    if (suggestTime === undefined) return initial
    return {
      ...initial,
      plans: initial.plans.map((p) => {
        if (p.id !== selected) return p
        const { day, start, minutes } = suggestSession(
          items,
          suggestTime,
          p,
          p.start === null ? item.estimateMinutes : undefined,
        )
        if (p.start !== null) return { ...p, day, start }
        return { ...p, day, start, minutes, carry: p.alert, alert: '' }
      }),
    }
  })
  const [draft, setDraft] = useState(proposal)
  const [customMinutes, setCustomMinutes] = useState<string>()
  const explicitDurations = useRef(new Set<string>())
  const originalSlots = useRef(new Map<string, { start: number; minutes: number }>())
  const form = useRef<HTMLFormElement>(null)
  const [question, ask] = useState<{ about: 'close' | 'add' } | { about: 'open'; task: Item } | null>(null)
  const [correction, typeCorrection] = useState<Correction>()
  const { busy, catalog } = useLibrary()
  // Keep the identity chosen in the form. An old name can be reused by
  // another record before the user presses Save.
  const [listId, selectList] = useState(() => catalog.lists.find((l) => l.name === draft.list)?.id)
  const labels = new Map(catalog.tags.map((t) => [tagKey(t.name), t]))
  const bind = (values: string[], previous?: Map<string, string | undefined>) =>
    new Map(values.map(tagKey).map((key) => [key, previous?.has(key) ? previous.get(key) : labels.get(key)?.id]))
  const [tagIds, bindTags] = useState(() => bind(draft.tags))
  const [tagSearch, searchTags] = useState<string | null>(null)
  const tagOpener = useRef<HTMLButtonElement>(null)
  function closeTags() {
    searchTags(null)
    tagOpener.current?.focus()
  }
  const keptLists = useKeptLists()
  const [draftPlan, pick] = useState(selected)
  const [anotherDay, chooseDay] = useState<string | null>(null)
  const [dateNotice, explainDate] = useState('')
  const [expanded, expand] = useState(false)
  const [revealed, showField] = useState<ScheduleField[]>([])
  const [customize, configure] = useState<typeof layout | null>(null)
  // Opening a calendar slot reveals it for this edit. A task can also have a
  // selected day just to keep the right placement ready under More options.
  const [extra, reveal] = useState<Field[]>(() => {
    if (showHistory) return ['deadline']
    if (!shared) return [...(showPlan ? (['schedule'] as const) : []), ...(opened ? [opened] : [])]
    const fields: Field[] = []
    if (item.url) fields.push('url')
    if (item.notes) fields.push('notes')
    return fields
  })
  // Keep only the placement being added. The task may change on another device.
  const [selection, select] = useState<{ taskId: string; plan: Plan }>()
  const [find, filter] = useState('')
  const [existingMode, choose] = useState(false)
  const initialPlan = item.plans[0]
  const alreadyPlanned = (task: Item) => {
    // Once the user changes the proposed date or time, a new entry on the
    // original Day list doesn't invalidate that choice.
    const target = selection?.taskId === task.id ? selection.plan : initialPlan
    return target?.start === null && !!dayEntry(task, target.day)
  }
  const matching = existingMode
    ? candidates.filter(
        (x) =>
          !x.event &&
          !x.done &&
          (x.id === selection?.taskId || (x.title + ' ' + x.list).toLowerCase().includes(find.toLowerCase())),
      )
    : []
  const available = matching.filter((task) => !alreadyPlanned(task))
  const picked = available.find((task) => task.id === selection?.taskId)
  const hasTarget = !existingMode || !!picked
  const history = corrected(draft, correction)
  const i = picked && selection ? { ...picked, plans: [...picked.plans, selection.plan] } : history.item
  const custom =
    customMinutes ??
    (i.estimateMinutes !== undefined && !estimateChoices.includes(i.estimateMinutes)
      ? String(i.estimateMinutes)
      : undefined)
  const invalidEstimate = !existingMode && !i.event && custom !== undefined && !validMinutes(+custom)
  const draftKey = draftValue(draft)
  const edited = invalidEstimate || history.changed || draftValue(initial) !== draftKey
  // Shortcuts such as Unschedule can save from the editor or a nested dialog.
  // Capture the same draft for every path that can close this editor.
  // Undoing a typing change before pressing Add again is still the same
  // request. Compare fresh drafts by value, including the chosen placement.
  const guard = useFormDraft(
    draftKey,
    invalidEstimate,
    JSON.stringify(correction),
    listId,
    JSON.stringify([...tagIds.keys()].sort().map((key) => [key, tagIds.get(key)])),
    tagSearch?.trim() || '',
    existingMode,
    JSON.stringify(selection),
    fresh && settings.addToTop,
    anotherDay,
    customize,
  )
  // The separate Add excludes an unfinished note. Saving just the note
  // must neither finish nor invalidate a still-unconfirmed Add.
  const duplicateLinks = useDuplicateLinks(draft, items, !!duplicates, edited || guard.unconfirmed)
  useImperativeHandle(ref, () => ({
    ...guard,
    current: () => guard.current() && duplicateLinks.canClose(),
    item: history.item,
    tagIds,
    resume(sent, saved) {
      // Replay only edits made after the submission. In particular a shortcut
      // can move the plan without ever changing the original editor draft.
      if (sent.id !== draft.id || sent.revision !== draft.revision) return false
      const merged = resumeChanges(sent, history.item, saved)
      if (!merged) return false
      resetInitial(saved)
      resetProposal(saved)
      setDraft(merged)
      bindTags(bind(merged.tags, tagIds))
      return true
    },
  }))
  function patch(fields: Partial<Item>) {
    if (fields.list) selectList(catalog.lists.find((l) => l.name === fields.list)?.id)
    if (fields.tags) bindTags(bind(fields.tags, tagIds))
    setDraft({ ...draft, ...fields })
  }
  const p = picked
    ? selection?.plan
    : (draft.plans.find((x) => x.id === draftPlan) ??
      draft.plans.find((x) => !x.routine || x.day >= today) ??
      draft.plans[0])
  const previous = existingMode ? undefined : item.plans.find((x) => x.id === p?.id)
  const saved = items.find((x) => x.id === i.id && x.revision === i.revision)
  const original = saved?.plans.find((x) => x.id === p?.id)
  const missed = original && p && isMissed(i, p) ? occurrences(original, p.day, p.day)[0] : undefined
  const daily = p?.start === null
  const dayEntries = i.plans.filter((x) => x.start === null)
  // The editor projects a stored series onto one selected date. Use its
  // real start when checking if another date is taken, including past dates.
  const stored = new Map(saved?.plans.map((x) => [x.id, x]))
  const projected = new Map(item.plans.map((x) => [x.id, x]))
  const schedule = {
    plans: dayEntries.map((x) => {
      const incoming = projected.get(x.id)
      return x.repeat && incoming?.day === x.day && incoming.repeat === x.repeat && incoming.until === x.until
        ? (stored.get(x.id) ?? x)
        : x
    }),
  }
  const occupied = new Set(dayEntries.map((x) => x.day))
  const dayTaken = !daily && p && !!dayEntry(schedule, p.day)
  const extraDay = anotherDay ? inputDay(anotherDay) : undefined
  const taken = extraDay !== undefined && !!dayEntry(schedule, extraDay)
  const tagKeys = i.tags.map(tagKey)
  const staleTag = existingMode
    ? undefined
    : i.tags.find((_, index) => {
        const key = tagKeys[index]
        return tagIds.get(key) && tagIds.get(key) !== labels.get(key)?.id
      })
  const needsTag =
    !existingMode &&
    chooseTags &&
    chooseTags.length > 0 &&
    !chooseTags.some((tag) => tagKeys.includes(tagKey(tag)))
  useEffect(() => explainDate(''), [i.id, p?.id, p?.day, daily])
  const reopenFirst = p?.finished || previous?.finished
  const scheduled = !!p && !daily
  // The New and Existing task drafts share a placeholder plan ID but
  // each has its own choice of duration.
  const durationKey = existingMode ? 'selection' : p?.id
  const keepDuration =
    (!fresh && previous?.start != null) ||
    (durationKey !== undefined && explicitDurations.current.has(durationKey))
  function editPlan(fields: Partial<Plan>) {
    if (picked && selection) return select({ ...selection, plan: { ...selection.plan, ...fields } })
    // A typed start or Find free time replaces the previous choice.
    if (p && fields.start !== undefined) originalSlots.current.delete(p.id)
    patch({ plans: draft.plans.map((x) => (x.id === p?.id ? { ...x, ...fields } : x)) })
  }
  function editDuration(fields: Partial<Plan>) {
    if (durationKey) explicitDurations.current.add(durationKey)
    editPlan(fields)
  }
  function changeEstimate(estimateMinutes?: number) {
    if (estimateMinutes !== undefined && !validMinutes(estimateMinutes)) return
    // Only the selected, unsaved proposal can follow the estimate. A saved
    // session or an explicit duration is independent of the task estimate.
    if (p?.start != null && !keepDuration) {
      // Fitting a long estimate before midnight must not replace the
      // owner's chosen slot when they shorten or clear that estimate.
      const original = originalSlots.current.get(p.id) ?? { start: p.start, minutes: p.minutes }
      originalSlots.current.set(p.id, original)
      const slot = estimatedSlot(original.start, estimateMinutes ?? original.minutes)
      patch({ estimateMinutes, plans: draft.plans.map((x) => (x.id === p.id ? { ...x, ...slot } : x)) })
    } else patch({ estimateMinutes })
  }
  const options = i.plans.slice().sort((a, b) => a.day - b.day || (a.start ?? -1) - (b.start ?? -1))
  const [showEarlier, revealEarlier] = useState(false)
  const earlier = (x: Plan) => !!x.routine && x.day < today && x.id !== p?.id
  const earlierCount = options.filter(earlier).length
  const availableDays = dayEntries.filter((x) => !earlier(x))
  const touched =
    !!picked || (!!selection && JSON.stringify(selection.plan) !== JSON.stringify(initialPlan)) || edited
  // A suggested time is an unsaved change to the plan, but closing its
  // editor should only warn after the user actually changes the proposal.
  const dirty =
    guard.unconfirmed ||
    !!duplicateLinks.warning ||
    (touched &&
      (suggestTime === undefined || invalidEstimate || history.changed || draftValue(proposal) !== draftKey))
  useEffect(() => {
    if (!dirty) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
  const dismiss = () => (dirty || busy ? ask({ about: 'close' }) : close())
  // The plan can change while the question waits for an answer. Leave the draft
  // only for a task that still has this link, and open its latest version.
  function openSaved(task: Item) {
    const current = duplicateLinks.find(task.id)
    ask(null)
    if (current) duplicates?.open(current)
    else duplicateLinks.miss(task.title)
  }
  function keepNote(note: string) {
    flushSync(() => {
      patch({ notes: joinNote(draft.notes ?? '', note) })
      reveal([...new Set<Field>([...extra, 'notes'])])
    })
    form.current?.querySelector<HTMLElement>('.note textarea, .renderNote')?.focus()
  }
  function changeType(event: boolean) {
    choose(false)
    if (event === draft.event) return
    const first = initialPlan
    if (first) {
      explicitDurations.current.delete(first.id)
      originalSlots.current.delete(first.id)
    }
    const changed = event ? { ...(first ?? plan(day, 540)), start: first?.start ?? 540 } : first
    setCustomMinutes(undefined)
    setDraft({
      ...draft,
      event,
      plans: changed ? [changed] : [],
      due: null,
      dueAlert: '',
      dueRepeat: undefined,
      keepOnList: false,
      estimateMinutes: undefined,
    })
    pick(changed?.id)
  }
  function withDraft() {
    return [...items.filter((x) => x.id !== i.id), i]
  }
  function add(entry: Plan) {
    chooseDay(null)
    patch({ plans: [...i.plans, entry] })
    pick(entry.id)
  }
  function addDay() {
    let date = p?.day ?? day
    if (!occupied.size) return add(plan(date))
    while (date < lastDate && occupied.has(date)) date++
    // A daily repeat may occupy every future date. Don't scan an endless
    // series looking for a free day. The owner can pick a different date.
    chooseDay(dayEntry(schedule, date) ? '' : iso(date))
  }
  function remove() {
    const keep = i.plans.filter((x) => x.id !== p?.id)
    patch({ plans: keep })
    pick(keep[0]?.id)
  }
  // The picker already checks a single new date on an existing task.
  // Its original series may share a start with a detached first occurrence.
  const duplicate = !existingMode && dayEntries.length !== occupied.size
  const clash = schedule.plans
    .filter((x) => x.start === null && x.repeat)
    .map((series) => {
      const root = stored.get(series.id)
      if (!root?.repeat) return dayCollision(series, schedule.plans)
      const at = projected.get(series.id)?.day
      if (at === undefined || (series.repeat === root.repeat && series.until === root.until)) return
      // Rule edits can start at the displayed occurrence or at the stored
      // start. Preserve skips and allow Save if either scope is still valid.
      const whole = reviseSeries(root, at, series, 'all')
      if (replacementClash(root, whole, schedule.plans) === undefined) return
      return replacementClash(root, reviseSeries(root, at, series, 'future'), schedule.plans)
    })
    .find((date) => date !== undefined)
  const invalid =
    duplicate ||
    clash !== undefined ||
    i.plans.some((x) => (x.start !== null && x.start + x.minutes > 1440) || (x.until != null && x.day > x.until))
  const past = hasTarget && i.due !== null && i.plans.some((x) => !x.finished && x.day > i.due!)
  // Another client can change the active view or remove a list while a draft is open.
  const needsList =
    !existingMode && (!lists.includes(i.list) || !catalog.lists.some((l) => l.id === listId && l.name === i.list))
  useLayoutEffect(() => {
    if (expanded) return
    const missing = (['list', 'tags'] as const).filter(
      (field) => !extra.includes(field) && (field === 'list' ? needsList : staleTag || tagSearch !== null),
    )
    if (missing.length) reveal([...extra, ...missing])
  }, [needsList, staleTag, tagSearch, expanded, extra])
  const link = webLink(i.url)
  const invalidUrl = !!i.url && !link
  // A shared layout can unpin this input mid-edit. Keep it open through
  // correction, even after the first keystroke that makes the URL valid.
  useLayoutEffect(() => {
    if (invalidUrl && !expanded && !extra.includes('url')) reveal([...extra, 'url'])
  }, [invalidUrl, expanded, extra])
  const emptyStep = !i.event && missingText(i.checklist)
  useLayoutEffect(() => {
    if (emptyStep && !expanded && !extra.includes('checklist')) reveal([...extra, 'checklist'])
  }, [emptyStep, expanded, extra])
  useLayoutEffect(() => {
    if (invalidEstimate && !expanded && !extra.includes('schedule')) reveal([...extra, 'schedule'])
  }, [invalidEstimate, expanded, extra])
  const invalidDeadline = !i.event && (!validRepeat(i) || !history.valid)
  useLayoutEffect(() => {
    if (invalidDeadline && !expanded && !extra.includes('deadline')) reveal([...extra, 'deadline'])
  }, [invalidDeadline, expanded, extra])
  const hiddenNotice = hasTarget && !needsTag && !needsList && hiddenHere?.(i)
  const canSave =
    hasTarget &&
    !!i.title.trim() &&
    !invalid &&
    !invalidUrl &&
    !emptyStep &&
    !invalidDeadline &&
    !invalidEstimate &&
    !tagSearch?.trim() &&
    !staleTag &&
    !needsTag &&
    !needsList
  const canSubmit = canSave && !guard.matches('complete')
  function submit() {
    if (!canSubmit) return
    if (guard.retryUnchanged()) return
    let value =
      quick || existingMode ? i : { ...i, title: i.title.trim(), checklist: tidy(i.checklist, item.checklist) }
    let target = p
    if (fresh) {
      // IDs in the form are placeholders. Each distinct Add needs its own
      // IDs even if an earlier request committed and both replies were lost.
      // When planning an existing task only the new placement is ours.
      const plans = value.plans.map((entry) => (existingMode && entry !== p ? entry : { ...entry, id: uid() }))
      target = p && plans[value.plans.indexOf(p)]
      value = existingMode
        ? { ...value, plans }
        : {
            ...value,
            id: uid(),
            plans,
            checklist: value.checklist.map((step) => ({ ...step, id: uid() })),
          }
    }
    save(
      value,
      existingMode || quick ? 'Scheduled · Still in ' + i.list : fresh ? 'Added to ' + i.list : 'Changes saved',
      target,
      settings.addToTop ? topTarget : undefined,
    )
  }
  // A dated visit to a routine checks that date only. Opening the task
  // without a date in Lists retains its ordinary task or deadline action.
  const repeating = !i.done && !!i.dueRepeat && i.due !== null
  const routine = !i.done && p && draftPlan === p.id && isRoutine(p)
  const routineChanged = routine && (!previous || JSON.stringify(previous) !== JSON.stringify(p))
  const already = repeating && recorded(i, today)
  const canComplete = repeating && canSave && !already && !!complete(i, '', today)
  const effective = i.timing || settings.defaults
  const summaries: Record<Field, string> = {
    addToTop: '',
    list: i.list + (i.keepOnList ? ' · Kept on list' : ''),
    deadline: i.due === null ? '' : 'Due ' + dateLabel(i.due) + (i.dueRepeat ? ' · ' + repeatSummary(i) : ''),
    notes: i.notes ? 'Notes' : '',
    checklist: written(i.checklist).length ? 'Checklist · ' + progress(i.checklist) : '',
    url: link?.host ?? '',
    tags: i.tags.map((t) => '#' + t).join(' '),
    timing: i.timing ? timingLabel(i.timing) : '',
    schedule: [
      i.estimateMinutes !== undefined ? 'Est. ' + i.estimateMinutes + ' min' : '',
      availableDays.length === 1
        ? 'Day list · ' +
          dateLabel(availableDays[0].day) +
          (availableDays[0].repeat ? ' · ' + availableDays[0].repeat : '')
        : availableDays.length
          ? availableDays.length + ' Day lists'
          : '',
      i.plans.some((x) => x.start != null) ? i.plans.filter((x) => x.start !== null).length + ' timed' : '',
    ]
      .filter(Boolean)
      .join(' · '),
  }
  // Keep the date and time in view when customizing a specific Calendar block.
  // Creation, quick scheduling and untimed Day entries retain their full controls.
  const compact = !fresh && !newSession && scheduled && previous?.start != null
  const fixed = !!i.event || quick || existingMode || (!!showPlan && (compact || extra.includes('schedule')))
  const shows = (field: ScheduleField) =>
    !compact || expanded || schedulePins.includes(field) || revealed.includes(field)
  const placement = !quick && !i.event && shows('placement')
  const additional = shows('additional') || invalid
  const reminder = shows('reminder')
  const repeat = shows('repeat') || (p?.until != null && p.day > p.until)
  const moreSchedule = compact && !expanded && (
    <div className="row wrap knownFields scheduleSummary">
      {!repeat && p.repeat && (
        <button type="button" aria-label="Show Repeat" onClick={() => showField([...revealed, 'repeat'])}>
          <Repeat />
          {p.repeat[0].toUpperCase() + p.repeat.slice(1)}
          {p.until != null && ' · Ends ' + dateLabel(p.until)}
        </button>
      )}
      {!reminder && (p.alert || p.carry) && (
        <button
          type="button"
          aria-label={i.event ? 'Show Appointment reminder' : 'Show Session reminder'}
          onClick={() => showField([...revealed, 'reminder'])}
        >
          <Bell />
          {p.alert === 'off' ? 'Reminder off' : p.alert ? timingLabel(p.alert) : ''}
          {p.carry && (p.alert ? ' · ' : '') + 'Day reminder ' + clockLabel(p.carry)}
        </button>
      )}
      {!additional && i.plans.length > 1 && (
        <button type="button" aria-label="Show other plans" onClick={() => showField([...revealed, 'additional'])}>
          <CalendarClock />
          {summaries.schedule}
        </button>
      )}
      {!shows('finished') && p.finished && (
        <button
          type="button"
          aria-label="Show Session finished"
          onClick={() => showField([...revealed, 'finished'])}
        >
          <Check />
          Session finished
        </button>
      )}
    </div>
  )
  const visible = (f: Field) =>
    layout.pinned.includes(f) ||
    extra.includes(f) ||
    (f === 'schedule' && (fixed || invalid)) ||
    (f === 'list' && (shared || needsList))
  // List capture orders the home list. A dated capture can only order new
  // untimed entries. Previously saved dates on a picked task do not count.
  const freshPlacement = fresh && !!item.plans.length
  let topTarget: SaveOptions['addToTop']
  if (fresh && !i.event) {
    if (!freshPlacement) topTarget = 'task'
    else if (existingMode ? hasTarget && daily : dayEntries.length > 0) topTarget = 'day_entry'
  }
  const allowed = layout.order.filter((f) => {
    if (f === 'addToTop') return !!topTarget
    return !existingMode && (!i.event || !['deadline', 'timing', 'checklist'].includes(f))
  })
  const fieldsToRender = allowed.filter((f) => visible(f) && !(fixed && f === 'schedule'))
  const hidden = allowed.filter((f) => !visible(f))
  const title = shared
    ? 'Add shared task'
    : quick
      ? 'Schedule a work session'
      : fresh
        ? existingMode
          ? 'Plan an existing task'
          : 'New item'
        : i.event
          ? 'Appointment'
          : p
            ? daily
              ? 'Day list task'
              : 'Work session'
            : 'Unscheduled task'
  const scheduleForm = (
    <div className="stack compact">
      {!quick && (!compact || (additional && !i.event)) && (
        <div className="row wrap">
          <h3 className="grow">{i.event ? 'Appointment time' : 'Planned work'}</h3>
          {!i.event && !existingMode && (
            <>
              <button type="button" className="addSession" onClick={addDay}>
                <Plus /> {occupied.size ? 'Another day' : 'Day list'}
              </button>
              <button
                type="button"
                className="addSession"
                onClick={() => add(suggestSession(withDraft(), p?.day ?? day, p, i.estimateMinutes))}
              >
                <Plus />
                Add session
              </button>
            </>
          )}
        </div>
      )}
      {!i.event && !quick && !existingMode && (
        <div className="stack compact">
          <div className={custom !== undefined ? 'fields' : ''}>
            <label>
              Estimated effort
              <select
                value={custom !== undefined ? 'custom' : (i.estimateMinutes ?? '')}
                onChange={(e) => {
                  const value = e.target.value
                  if (value === 'custom') return setCustomMinutes(String(i.estimateMinutes ?? ''))
                  setCustomMinutes(undefined)
                  changeEstimate(value ? +value : undefined)
                }}
              >
                <option value="">None</option>
                {estimateChoices.map((n) => (
                  <option key={n} value={n}>
                    {n} min
                  </option>
                ))}
                <option value="custom">Custom…</option>
              </select>
            </label>
            {custom !== undefined && (
              <label>
                Minutes
                <input
                  type="number"
                  inputMode="numeric"
                  required
                  min={1}
                  max={1440}
                  value={custom}
                  aria-invalid={invalidEstimate}
                  onChange={(e) => {
                    setCustomMinutes(e.target.value)
                    changeEstimate(e.target.valueAsNumber)
                  }}
                />
              </label>
            )}
          </div>
          {invalidEstimate ? (
            <small className="danger" role="alert">
              Enter a whole number from 1 to 1440 minutes.
            </small>
          ) : (
            <small>Sets the default duration for new work sessions.</small>
          )}
        </div>
      )}
      {!quick && additional && i.plans.length > 1 && !existingMode && (
        <div className="sessions row wrap">
          {options
            .filter((x) => showEarlier || !earlier(x))
            .map((x) => (
              <button
                key={x.id}
                type="button"
                aria-pressed={x.id === p?.id}
                onClick={() => pick(x.id)}
                title={name(x.day) + ' · ' + (x.start === null ? 'Day list' : range(x.start, x.minutes, x.day))}
              >
                {x.finished && <Check />}
                {x.repeat && <Repeat />}
                {dateLabel(x.day)} · {x.start === null ? 'Day list' : time(x.start)}
              </button>
            ))}
          {earlierCount > 0 && (
            <button type="button" aria-expanded={showEarlier} onClick={() => revealEarlier(!showEarlier)}>
              {showEarlier ? 'Hide' : 'Show'} earlier dates ({earlierCount})
            </button>
          )}
        </div>
      )}
      {p ? (
        <div className="stack compact planControls" key={p.id}>
          <div className={placement || i.event ? 'fields' : ''}>
            <label>
              {quick
                ? 'Date'
                : daily && !existingMode && (previous || occupied.size > 1)
                  ? 'Move to date'
                  : 'Planned date'}
              <input
                type="date"
                required
                disabled={daily && p.finished}
                min={iso(firstDate)}
                max={iso(lastDate)}
                value={iso(p.day)}
                onChange={(e) => {
                  const date = inputDay(e.target.value)
                  if (date === undefined) return
                  if (
                    daily &&
                    date !== p.day &&
                    dayEntry({ plans: schedule.plans.filter((entry) => entry.id !== p.id) }, date)
                  ) {
                    explainDate('Already on the ' + dateLabel(date) + ' Day list. Kept ' + dateLabel(p.day) + '.')
                    return
                  }
                  explainDate('')
                  editPlan({ day: date })
                }}
              />
            </label>
            {placement ? (
              <label>
                Placement
                <select
                  disabled={!!reopenFirst}
                  value={daily ? 'day' : 'slot'}
                  onChange={(e) => {
                    const slot = e.target.value === 'slot'
                    const minutes = keepDuration ? p.minutes : sessionMinutes(i, p)
                    editPlan({
                      ...(slot ? estimatedSlot(540, minutes) : { start: null }),
                      carry: slot ? p.alert : undefined,
                      alert: !slot && p.start != null ? p.carry || toClock(p.start, p.alert || effective) : '',
                      // A timed series converts only the selected occurrence.
                      ...(!slot &&
                        previous?.start != null &&
                        previous.repeat && {
                          repeat: undefined,
                          monthAnchor: undefined,
                          until: undefined,
                          skip: undefined,
                        }),
                      routine: slot ? undefined : previous?.routine,
                      finished: false,
                    })
                  }}
                >
                  <option value="day" disabled={dayTaken}>
                    {dayTaken ? 'Already on Day list' : 'Day list'}
                  </option>
                  <option value="slot">Time block</option>
                </select>
              </label>
            ) : i.event ? (
              <label>
                Duration
                <Length p={p} edit={editPlan} />
              </label>
            ) : null}
          </div>
          {dateNotice && <small role="status">{dateNotice}</small>}
          {placement && reopenFirst && (
            <small>
              {daily
                ? 'Reopen this date before moving it or scheduling a time block.'
                : 'Reopen this session and save before moving it to the Day list.'}
            </small>
          )}
          {daily && previous?.start != null && (
            <small>
              Moving to the Day list removes session alerts.{' '}
              {p.alert
                ? (p.alert === previous.carry ? 'Restores the original reminder at ' : 'Keeps one reminder at ') +
                  p.alert +
                  '.'
                : 'No Day list reminder is set.'}
            </small>
          )}
          {scheduled && (
            <>
              <div className="fields">
                <label>
                  {quick ? 'Start time' : 'Starts'}
                  <input
                    type="time"
                    required
                    value={clock(p.start!)}
                    onChange={(e) => e.target.value && editPlan({ start: e.target.valueAsNumber / 60000 })}
                  />
                </label>
                {i.event ? (
                  <label>
                    Ends<output>{time(p.start! + p.minutes)}</output>
                  </label>
                ) : (
                  <label>
                    Duration
                    <Length p={p} estimate={i.estimateMinutes} edit={editDuration} />
                  </label>
                )}
              </div>
              {!i.event && shows('freeTime') && (
                <div className="row wrap">
                  <button
                    type="button"
                    className="border"
                    onClick={() => {
                      const start = freeTime(withDraft(), p.day, p.minutes, p.id)
                      explainDate(start === null ? 'No open time from 9 AM to 5 PM. Choose a time manually.' : '')
                      if (start !== null) editPlan({ start })
                    }}
                  >
                    <Clock3 /> Find free time
                  </button>
                  <small>{range(p.start!, p.minutes, p.day)}</small>
                </div>
              )}
              {moreSchedule}
              {repeat && <RepeatRule p={p} change={editPlan} />}
              <Overlap items={items} i={i} p={p} />
              {additional && !newSession && !touched && !fresh && (
                <button type="button" className="bookMore" onClick={() => addAt(p.day, p.start!)}>
                  <Plus />
                  Add another at {time(p.start!)}
                </button>
              )}
              {reminder && p.carry && (
                <label>
                  Kept Day list reminder
                  <input
                    type="time"
                    aria-label="Kept Day list reminder"
                    value={p.carry}
                    onChange={(e) => editPlan({ carry: e.target.value })}
                  />
                </label>
              )}
              {reminder && (
                <Timing
                  key={p.id}
                  label={i.event ? 'Appointment reminder' : 'Session reminder'}
                  value={p.alert}
                  inherit={effective}
                  change={(alert) => editPlan({ alert })}
                />
              )}
            </>
          )}
          {daily && !p.finished && !(previous?.start != null && previous.repeat) && (
            <>
              <RepeatRule p={p} change={editPlan} />
              {p.repeat && <small>Check off each date separately. Unfinished dates won’t appear in Missed.</small>}
            </>
          )}
          {daily && (
            <label>
              Day list reminder
              <input
                aria-label="Day list reminder"
                type="time"
                value={p.alert}
                onChange={(e) => editPlan({ alert: e.target.value })}
              />
            </label>
          )}
          {!settings.enabled && <small>Notifications paused. Reminder times are saved.</small>}
          {invalid && (
            <small className="danger">
              {clash !== undefined
                ? 'Already on the ' + name(clash) + ' Day list.'
                : duplicate
                  ? 'Already on that Day list.'
                  : daily
                    ? 'Choose an end date on or after the first date.'
                    : 'Check the end date and choose a time ending by midnight.'}
            </small>
          )}
          {shows('defer') &&
            !newSession &&
            !i.event &&
            !fresh &&
            !i.done &&
            !p.finished &&
            !isRoutine(p) &&
            !settled(i, p.day) &&
            !touched &&
            saved &&
            (missed ? (
              <>
                <small>{dayEffect({ i: saved, p: missed }, settings.defaults)}</small>
                <DayShortcuts entry={{ i: saved, p: missed }} actions={shortcuts} />
              </>
            ) : (
              <>
                <Later timed={!daily} later={(week) => defer(i, p, week)} />
                <small>
                  {daily
                    ? 'Later today keeps this untimed and sets a reminder for ' +
                      time(Math.min(1439, now + 120)) +
                      '.'
                    : 'Later today finds a free ' + p.minutes + '-minute slot. Other sessions stay put.'}
                </small>
              </>
            ))}
          {shows('finished') && !i.event && previous?.start != null && scheduled && (
            <label className="check">
              <input
                type="checkbox"
                checked={p.finished}
                onChange={(e) => editPlan({ finished: e.target.checked })}
              />{' '}
              Session finished
            </label>
          )}
          {(!compact || expanded) && !quick && !existingMode && (!i.event || !fresh) && (
            <div className="detach">
              <button
                className="border"
                type="button"
                onClick={() => {
                  if (!i.event) return fresh || touched || newSession ? remove() : unschedule(i, p)
                  const original = fresh ? p : item.plans.find((x) => x.id === p.id)
                  if (original) unschedule(item, original)
                }}
              >
                <CalendarMinus />
                {i.event
                  ? 'Delete appointment'
                  : daily
                    ? p.day === today
                      ? 'Remove from Today'
                      : 'Remove from Day list'
                    : 'Unschedule'}
              </button>
              {i.event && touched && <small>Deleting this appointment discards unsaved edits.</small>}
              {!i.event && (
                <small>
                  Keep the task in <b>{i.list}</b>
                  {i.plans.length > 1 ? ' and all other plans' : ''}.
                  {fresh || touched || newSession ? ' Save to apply.' : ''}
                </small>
              )}
            </div>
          )}
        </div>
      ) : (
        <small>This task stays in {i.list} with or without a schedule.</small>
      )}
    </div>
  )
  function render(field: Field) {
    const body: Record<Field, ReactNode> = {
      addToTop: (
        <label className="check">
          <input
            type="checkbox"
            checked={settings.addToTop}
            onChange={(e) => setPreference({ addToTop: e.target.checked })}
          />
          Add to top
        </label>
      ),
      list: (
        <div className="stack compact">
          <label>
            List
            <select
              aria-label="List"
              value={needsList ? '' : i.list}
              onChange={(e) => patch({ list: e.target.value })}
            >
              {needsList && (
                <option disabled value="">
                  {lists.length ? 'Choose a list' : 'No available lists'}
                </option>
              )}
              {lists.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
            {needsList && (
              <small role="alert">
                {lists.length
                  ? 'The selected list is no longer available in this view. Choose another list.'
                  : 'This view no longer includes any lists.'}
              </small>
            )}
          </label>
          {/* Rarely needed, so it waits under More options until it is on. */}
          {!i.event && (expanded || item.keepOnList || i.keepOnList) && (
            <div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={i.keepOnList}
                  onChange={(e) => patch({ keepOnList: e.target.checked })}
                />
                Keep on list
              </label>
              <small>
                {keptLists.has(i.list)
                  ? i.list + ' keeps all of its tasks out of Unscheduled in Calendar.'
                  : 'Leaves this task out of Unscheduled in Calendar.'}
              </small>
            </div>
          )}
        </div>
      ),
      tags: (
        <ItemTags
          tags={i.tags}
          labels={labels}
          search={tagSearch}
          find={searchTags}
          opener={tagOpener}
          change={(tags) => patch({ tags })}
          stale={staleTag}
        />
      ),
      notes: <Note value={i.notes ?? ''} change={(notes) => patch({ notes })} editing={shared} />,
      checklist: (
        <ChecklistField
          steps={i.checklist}
          change={(checklist) => patch({ checklist })}
          opened={opened === 'checklist'}
        />
      ),
      url: (
        <label>
          URL
          <input
            type="url"
            placeholder="https://…"
            autoCapitalize="none"
            spellCheck={false}
            value={i.url ?? ''}
            aria-label="URL"
            aria-invalid={invalidUrl}
            aria-describedby={invalidUrl ? 'urlError' : undefined}
            onChange={(e) => patch({ url: trimUrl(e.target.value) })}
          />
          {invalidUrl && (
            <small className="danger" id="urlError">
              Enter a web address starting with https:// or http://.
            </small>
          )}
        </label>
      ),
      timing: (
        <Timing
          label="Task reminders"
          value={i.timing ?? ''}
          inherit={settings.defaults}
          change={(timing) => patch({ timing })}
        />
      ),
      schedule: scheduleForm,
      deadline: (
        <DeadlineField
          i={i}
          saved={item}
          dueTime={settings.due_time}
          change={patch}
          showHistory={showHistory}
          correction={correction}
          validCorrection={history.valid}
          type={typeCorrection}
        />
      ),
    }
    return (
      <section
        data-field={field}
        key={field}
        className={'editorField ' + (field === 'schedule' && !quick ? 'section' : '')}
      >
        {body[field]}
        {expanded && !((i.event || (compact && fixed)) && field === 'schedule') && <PinField field={field} />}
      </section>
    )
  }
  return (
    <>
      <Dialog
        title={title}
        close={dismiss}
        onBack={tagSearch !== null ? closeTags : dismiss}
        headerAction={
          sessionActions &&
          compact &&
          !touched &&
          p.id === selected && (
            <IconButton
              label={'Actions for ' + i.title}
              aria-haspopup="menu"
              disabled={busy}
              onClick={sessionActions}
            >
              <Ellipsis />
            </IconButton>
          )
        }
      >
        <form
          className="stack details"
          inert={busy}
          aria-busy={busy}
          ref={form}
          onSubmit={(e) => {
            e.preventDefault()
            if (!canSubmit) return
            if (duplicateLinks.warning) ask({ about: 'add' })
            else submit()
          }}
        >
          {duplicates &&
            duplicateLinks.panel((task) => (dirty ? ask({ about: 'open', task }) : openSaved(task)), keepNote)}
          {fresh && !shared && (
            <div className="segment kind">
              <button type="button" aria-pressed={!i.event && !existingMode} onClick={() => changeType(false)}>
                <ListTodo />
                Task
              </button>
              {freshPlacement && (
                <button
                  type="button"
                  aria-pressed={existingMode}
                  onClick={() => {
                    searchTags(null)
                    choose(true)
                  }}
                >
                  Existing task
                </button>
              )}
              <button type="button" aria-pressed={i.event && !existingMode} onClick={() => changeType(true)}>
                <Users />
                Appointment
              </button>
            </div>
          )}
          {quick ? (
            <div className="sessionTask">
              <h3>
                <LinkedTitle item={i}>{i.title}</LinkedTitle>
              </h3>
              <small>
                {i.list}
                {i.due !== null ? ' · Due ' + name(i.due) : ''}
              </small>
            </div>
          ) : existingMode ? (
            <div className="stack compact">
              {(available.length > 0 || find) && (
                <label>
                  Find task{!picked && initialPlan && ' for ' + name(initialPlan.day)}
                  <input
                    type="search"
                    value={find}
                    onChange={(e) => filter(e.target.value)}
                    placeholder="Search tasks"
                  />
                </label>
              )}
              {available.length > 0 ? (
                <select
                  aria-label="Existing task"
                  value={picked?.id ?? ''}
                  onChange={(e) => {
                    const taskId = e.target.value
                    explicitDurations.current.delete('selection')
                    const minutes = available.find((task) => task.id === taskId)?.estimateMinutes
                    const proposed =
                      initialPlan?.start != null && minutes !== undefined
                        ? { ...initialPlan, ...estimatedSlot(initialPlan.start, minutes) }
                        : initialPlan
                    select(taskId && proposed ? { taskId, plan: proposed } : undefined)
                  }}
                >
                  <option value="">Choose a task…</option>
                  {available.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.title} · {x.list}
                    </option>
                  ))}
                </select>
              ) : !matching.length ? (
                <small role="status">{find ? 'No matching open tasks.' : 'No open tasks in this view.'}</small>
              ) : (
                <small role="status">
                  {find
                    ? 'All matching tasks are already on this Day list.'
                    : 'All open tasks in this view are already on this Day list.'}
                </small>
              )}
            </div>
          ) : (
            <>
              <div className="row">
                <input
                  className="grow titleField"
                  aria-label="Title"
                  placeholder={i.event ? 'Appointment title' : 'Task title'}
                  required
                  ref={fresh && !duplicateLinks.matched ? focusTitleOnOpen : undefined}
                  value={i.title}
                  onChange={(e) => patch({ title: e.target.value })}
                />
                <ItemLink item={i} />
                <IconButton
                  label={i.focus ? 'Remove from Focus' : 'Add to Focus'}
                  className={i.focus ? 'icon focused' : 'icon'}
                  onClick={() => patch({ focus: !i.focus })}
                >
                  <Star fill={i.focus ? 'currentColor' : 'none'} />
                </IconButton>
              </div>
              {needsTag && (
                <div className="stack compact">
                  <small>Choose a tag for this view</small>
                  <TagChoices choices={chooseTags} choose={(tag) => patch({ tags: [...i.tags, tag] })} />
                </div>
              )}
              {!i.event && (overdue(i) || i.done || (p && (isMissed(i, p) || doneOn(i, p)))) && (
                <div className="row wrap statebar">
                  <State i={i} p={p} />
                  {i.done && (
                    <span className="state green">
                      <Check />
                      Task complete
                    </span>
                  )}
                </div>
              )}
            </>
          )}
          {fixed && hasTarget && render('schedule')}
          {quick ? (
            <div className="row wrap">
              <button type="button" className="bookMore" onClick={() => setQuick(false)}>
                <Pencil /> Edit task details
              </button>
              {dayTaken && <small>Day list entry and reminders kept.</small>}
            </div>
          ) : (
            allowed.length > 0 && (
              <>
                {fieldsToRender.map(render)}
                {!expanded && hidden.some((f) => summaries[f]) && (
                  <div className="row wrap knownFields">
                    {hidden
                      .filter((f) => summaries[f])
                      .map((f) => {
                        const { Icon, label } = fields[f]
                        return (
                          <button
                            type="button"
                            key={f}
                            aria-label={'Show ' + label}
                            onClick={() => reveal([...extra, f])}
                          >
                            <Icon />
                            {summaries[f]}
                            <Pencil />
                          </button>
                        )
                      })}
                  </div>
                )}
                {(!existingMode || hidden.length > 0) && (
                  <div className="row fieldLinks">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => {
                        if (expanded && hidden.includes('tags')) searchTags(null)
                        expand(!expanded)
                      }}
                    >
                      {expanded ? <ChevronUp /> : <ChevronDown />}
                      {expanded ? 'Fewer options' : 'More options'}
                    </button>
                    <span className="grow" />
                    {!existingMode && <Customize open={() => configure(layout)} />}
                  </div>
                )}
                {expanded && hidden.map(render)}
              </>
            )
          )}
          {hiddenNotice && <small role="status">{hiddenNotice}</small>}
          {past && <small className="danger">Planned work extends past the {dateLabel(i.due!)} deadline.</small>}
          <div className="actions">
            {!newSession && !i.event && !fresh && (
              <button
                type="button"
                className="doneButton"
                disabled={
                  !canSave ||
                  guard.matches() ||
                  (routine ? routineChanged || settled(i, p.day) : repeating && !canComplete)
                }
                title={
                  routine
                    ? routineChanged
                      ? 'Save changes to planned work first'
                      : undefined
                    : already
                      ? 'Already completed today'
                      : undefined
                }
                onClick={() => {
                  if (guard.retryUnchanged('complete')) return
                  const checklist = tidy(i.checklist, item.checklist)
                  if (routine) {
                    const plans = i.plans.map((x) => (x.id === p.id ? { ...x, finished: !p.finished } : x))
                    return save(
                      { ...i, plans, checklist },
                      (p.finished ? 'Reopened ' : 'Completed ') + dateLabel(p.day),
                    )
                  }
                  const finished = canComplete && complete(i, uid(), today)
                  if (finished) save({ ...finished, checklist }, completedMessage(finished))
                  else save({ ...i, checklist, done: !i.done }, i.done ? 'Task reopened' : 'Task completed')
                }}
              >
                <Check />
                {routine
                  ? (p.finished ? 'Reopen ' : 'Complete ') + dateLabel(p.day)
                  : i.done
                    ? 'Reopen task'
                    : repeating
                      ? 'Complete · Due ' + dateLabel(i.due!)
                      : 'Complete task'}
              </button>
            )}
            <button type="button" onClick={dismiss}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!canSubmit}>
              {quick ? 'Add to Calendar' : duplicateLinks.matched ? 'Add separate task' : fresh ? 'Add' : 'Save'}
            </button>
          </div>
        </form>
      </Dialog>
      {duplicates && duplicateLinks.dialog(duplicates.append, busy)}
      {anotherDay !== null && (
        <Dialog title="Add to another Day list" close={() => chooseDay(null)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              if (extraDay !== undefined && !taken) add(plan(extraDay))
            }}
          >
            <p>Choose a date to add. This task will stay on its other Day lists.</p>
            <label>
              Another date
              <input
                type="date"
                required
                min={iso(firstDate)}
                max={iso(lastDate)}
                value={anotherDay}
                onChange={(e) => chooseDay(e.target.value)}
              />
            </label>
            {taken && <small role="status">This task is already on that Day list.</small>}
            <div className="actions">
              <button type="button" onClick={() => chooseDay(null)}>
                Cancel
              </button>
              <button className="primary" disabled={extraDay === undefined || taken}>
                Add day
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {question?.about === 'add' ? (
        <Confirm
          title="Add without this note?"
          body={duplicateLinks.warning + ' The new task will not include it.'}
          action="Add without note"
          onAccept={() => {
            ask(null)
            submit()
          }}
          close={() => ask(null)}
        />
      ) : (
        question && (
          <Confirm
            title={busy ? 'Leave while saving?' : 'Discard changes?'}
            body={
              busy
                ? 'The request has already been sent. Check the saved item after leaving.'
                : guard.unconfirmed
                  ? 'The last save could not be confirmed. Discarding this draft does not cancel that request.'
                  : duplicateLinks.warning
                    ? duplicateLinks.warning + ' This shared task has not been saved either.'
                    : 'The changes to this item have not been saved.'
            }
            action={busy ? 'Leave editor' : 'Discard changes'}
            onAccept={() => (question.about === 'open' ? openSaved(question.task) : close())}
            close={() => ask(null)}
          />
        )
      )}
      {customize && (
        <FieldSettings
          close={() => {
            configure(null)
            if (JSON.stringify(layout) === JSON.stringify(customize)) return
            // Return to the quick layout, including when a user unpinned a field
            // that was temporarily open via its summary or More options.
            expand(false)
            showField([])
            reveal([])
          }}
        />
      )}
    </>
  )
}
function Length({ p, estimate, edit }: { p: Plan; estimate?: number; edit: (v: Partial<Plan>) => void }) {
  return (
    <select aria-label="Duration" value={p.minutes} onChange={(e) => edit({ minutes: +e.target.value })}>
      {[...new Set([15, 30, 45, 60, 75, 90, 120, 150, 180, p.minutes, estimate ?? p.minutes])]
        .sort((a, b) => a - b)
        .map((n) => (
          <option key={n} value={n}>
            {n} min
          </option>
        ))}
    </select>
  )
}
export function toClock(start: number, alert: string) {
  if (!alert || alert === 'off') return ''
  return clock(Math.max(0, start - Math.max(...alert.split(',').map(Number))))
}
