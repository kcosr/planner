import { useId, useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { Dialog } from './app/ui'
import { useAttempt, type Sent } from './attempt'
import { finishedAs, finishTasks, moveTasks, selectionStatus, tagTasks, type NewTag } from './bulk'
import { datedLabel, dateLabel, dayEntry, iso, readClock, today, uid, type Entry, type Item } from './calendar'
import { tagKey, tagName } from './catalogNames'
import { recorded } from './deadlines'
import { usePreferences } from './preferences'
import type { SaveOptions } from './records'
import { DateChoice, dayBlockReason, dayEffect, destination, validDay } from './reschedule'
import { useLibrary } from './store'

export type SaveGroup = (message: string, options: SaveOptions, sent: Sent) => void
export const counted = (n: number) => (n === 1 ? '1 task' : n + ' tasks')
export function completionMessage(tasks: Item[], done: boolean, day?: number) {
  const entries = tasks.filter((i) => selectionStatus(i, day).entry).length
  const count = tasks.length - entries
  return (
    [count && counted(count), entries && (entries === 1 ? '1 Day entry' : entries + ' Day entries')]
      .filter(Boolean)
      .join(' and ') + (done ? ' completed' : ' reopened')
  )
}
/** The tasks are the selected ones shown right now, which can change under an open review. */
type Shared = { tasks: Item[]; busy: boolean; close: () => void; save: SaveGroup }
type Effect = { text: string; change: boolean }
export const version = (i: Item) => [i.id, i.revision]

// Keep the exact versions shown here. An edit elsewhere has to be reviewed
// before anything is saved, and the whole group is saved or refused together.
function useReview({ tasks: selected, save }: Shared, choices: unknown, changed = false) {
  const [reviewed, setTasks] = useState(selected)
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set())
  const [refused, setRefused] = useState(changed)
  const [gone, setGone] = useState(0)
  const attempt = useAttempt(choices, [...skipped].sort())
  const shown = new Map(selected.map((i) => [i.id, i]))
  // Renaming a list or tag leaves the task's revision alone. Show the new name.
  const tasks = reviewed.map((i): Item => {
    const latest = shown.get(i.id)
    return latest && latest.revision === i.revision ? latest : i
  })
  // Midnight or an edit to the view can hide a task that hasn't changed itself.
  const stale = tasks.some((i) => shown.get(i.id) !== i)
  return {
    tasks,
    skipped,
    stale,
    refused,
    gone,
    toggle(id: string) {
      const next = new Set(skipped)
      if (!next.delete(id)) next.add(id)
      setSkipped(next)
    },
    refresh() {
      const latest = tasks.flatMap((i) => shown.get(i.id) ?? [])
      setGone(gone + tasks.length - latest.length)
      setTasks(latest)
      setRefused(false)
    },
    /** Repeats the original request if these exact versions and this choice were already sent. */
    submit: (message: string, tasks: Item[], choice: unknown, options: SaveOptions) =>
      save(message, { ...options, conflict: () => setRefused(true) }, attempt(tasks.map(version), choice)),
  }
}
type Reviewed = ReturnType<typeof useReview>

function Review({
  title,
  review,
  busy,
  close,
  note,
  blocked,
  action,
  ready,
  submit,
  children,
}: {
  title: string
  review: Reviewed
  busy: boolean
  close: () => void
  note?: ReactNode
  /** Something other than an edited task prevents saving this review. */
  blocked?: string
  action: string
  ready: boolean
  submit: () => void
  children: ReactNode
}) {
  const { tasks, stale, refused, gone } = review
  return (
    <Dialog title={title} close={close} locked={busy}>
      <form
        className="stack compact dayReview"
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !stale && !blocked && !busy) submit()
        }}
      >
        {children}
        {blocked || stale ? (
          <div className="row wrap danger" role="alert">
            <span className="grow">
              {blocked ??
                'Some of these tasks changed or are no longer shown here. Review the latest before saving.'}
            </span>
            {!blocked && (
              <button type="button" className="border" disabled={busy} onClick={review.refresh}>
                Review latest
              </button>
            )}
          </div>
        ) : refused ? (
          <p role="alert">Something changed elsewhere and nothing was saved. Check these tasks and try again.</p>
        ) : !tasks.length ? (
          <p role="status">These tasks are no longer shown here.</p>
        ) : (
          <small role="status">
            {gone > 0 && <b>{counted(gone)} no longer shown here. </b>}
            {note}
          </small>
        )}
        <div className="actions">
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={busy || stale || !!blocked || !ready}>
            {action}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Choices({ review, effect, busy }: { review: Reviewed; effect: (i: Item) => Effect; busy: boolean }) {
  const prefix = useId()
  return (
    <div className="bringChoices">
      {review.tasks.map((i) => {
        const { text, change } = effect(i)
        return (
          <label key={i.id} className="check">
            <input
              type="checkbox"
              aria-label={i.title}
              aria-describedby={prefix + i.id}
              checked={change && !review.skipped.has(i.id)}
              disabled={busy || !change}
              onChange={() => review.toggle(i.id)}
            />
            <span>
              <b>{i.title}</b>
              <small id={prefix + i.id}>
                {i.list}
                {i.due !== null && ' · Due ' + dateLabel(i.due)}
                <br />
                {text}
              </small>
            </span>
          </label>
        )
      })}
    </div>
  )
}
const included = (review: Reviewed, effect: (i: Item) => Effect) =>
  review.tasks.filter((i) => effect(i).change && !review.skipped.has(i.id))

export function PlanTasks({ day: shown, zone, ...shared }: Shared & { day?: number; zone: string }) {
  const { settings } = usePreferences()
  const [started] = useState(today)
  const [expired, expire] = useState(false)
  const [date, choose] = useState(iso(shown === today ? today + 1 : today))
  const [moving, setMoving] = useState(false)
  const review = useReview(shared, [date, moving])
  const day = validDay(date)
  const entry = (i: Item): Entry => ({
    i,
    p: moving && shown !== undefined ? dayEntry(i, shown) : undefined,
  })
  function effect(i: Item): Effect {
    if (i.done) return { text: 'Completed · No changes', change: false }
    if (day === undefined) return { text: 'Choose a date', change: true }
    const e = entry(i)
    if (e.p?.finished) return { text: 'Reopen this Day entry before moving it', change: false }
    const reason = dayBlockReason(e, day) ?? (e.p?.day === day ? 'Already planned' : undefined)
    if (reason) return { text: reason + ' · No changes', change: false }
    const late = i.due !== null && i.due < day
    return {
      text: dayEffect(e, settings.defaults, day) + (late ? ' · After its deadline' : ''),
      change: true,
    }
  }
  const tasks = included(review, effect)
  const late = day !== undefined && tasks.some((i) => i.due !== null && i.due < day)
  const verb = moving ? 'Move ' : 'Add '
  return (
    <Review
      title="Add to day"
      review={review}
      busy={shared.busy}
      close={shared.close}
      blocked={expired || today !== started ? 'The day changed. Go back and choose the date again.' : undefined}
      note={
        day === undefined ? (
          'Choose today or a future date.'
        ) : (
          <>
            {late && <b>Some work will fall after its deadline. </b>}
            Deadlines, due reminders and other plans stay unchanged.
          </>
        )
      }
      ready={day !== undefined && tasks.length > 0}
      action={day === undefined ? 'Choose a date' : verb + tasks.length + ' to ' + destination(day)}
      submit={() => {
        if (started !== readClock(zone).day) return expire(true)
        const message = counted(tasks.length) + (moving ? ' moved to ' : ' added to ') + destination(day!)
        review.submit(message, tasks, [day, moving, settings.addToTop], {
          dayList: { day: day!, tasks: tasks.map(entry) },
          addToTop: settings.addToTop ? 'day_entry' : undefined,
        })
      }}
    >
      <DateChoice value={date} change={choose} disabled={shared.busy} />
      {shown !== undefined && (
        <label className="check">
          <input
            type="checkbox"
            checked={moving}
            disabled={shared.busy}
            onChange={(e) => setMoving(e.target.checked)}
          />
          Remove from {destination(shown)}
        </label>
      )}
      <Choices review={review} effect={effect} busy={shared.busy} />
    </Review>
  )
}

export function MoveTasks(shared: Shared) {
  const { lists } = useLibrary().catalog
  const [chosen, choose] = useState('')
  const review = useReview(shared, chosen)
  const target = lists.find((l) => l.id === chosen)
  const to = target?.name
  const effect = (i: Item): Effect =>
    to === i.list
      ? { text: 'Already in this list · No changes', change: false }
      : { text: to ? 'Moves to ' + to : 'Choose a list', change: true }
  const tasks = included(review, effect)
  return (
    <Review
      title="Move tasks"
      review={review}
      busy={shared.busy}
      close={shared.close}
      blocked={chosen && !target ? 'This list is no longer available. Choose another.' : undefined}
      note="Tasks keep their order, plans and tags."
      ready={!!to && tasks.length > 0}
      action={to ? 'Move ' + tasks.length + ' to ' + to : 'Choose a list'}
      submit={() =>
        review.submit(counted(tasks.length) + ' moved to ' + to, tasks, chosen, {
          build: moveTasks(tasks, chosen),
        })
      }
    >
      <label>
        Move to list
        <select value={target?.id ?? ''} disabled={shared.busy} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>
            Choose a list
          </option>
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      <Choices review={review} effect={effect} busy={shared.busy} />
    </Review>
  )
}

export function TagTasks(shared: Shared) {
  const { catalog } = useLibrary()
  // Changes follow a tag by ID, so a rename elsewhere keeps the same choice.
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [created, create] = useState<NewTag[]>([])
  const [q, find] = useState('')
  const review = useReview(shared, [[...changes].sort(), q])
  const { tasks } = review
  // If a typed tag now exists, follow its ID through later renames. An
  // explicit choice for that existing tag wins over the typed suggestion.
  const names = new Map(catalog.tags.map((t) => [tagKey(t.name), t]))
  const fresh = created.filter((t) => !names.has(tagKey(t.name)))
  if (fresh.length !== created.length) {
    const next = new Map(changes)
    for (const tag of created) {
      const existing = names.get(tagKey(tag.name))
      if (existing && existing.id !== tag.id && next.delete(tag.id) && !next.has(existing.id))
        next.set(existing.id, true)
    }
    setChanges(next)
    create(fresh)
  }
  const tags: NewTag[] = [...fresh, ...catalog.tags.slice().sort((a, b) => a.name.localeCompare(b.name))]
  const typed = tagName(q)
  const exact = tags.find((t) => tagKey(t.name) === tagKey(typed))
  const has = (i: Item, tag: NewTag) => i.tags.some((name) => tagKey(name) === tagKey(tag.name))
  const counts = new Map<string, number>()
  for (const i of tasks)
    for (const name of i.tags) {
      const key = tagKey(name)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  const having = (tag: NewTag) => counts.get(tagKey(tag.name)) ?? 0
  // A refresh can make an edit redundant. Drop it so another later change
  // cannot silently reactivate it.
  const redundant = tags.filter((t) => changes.has(t.id) && having(t) === (changes.get(t.id) ? tasks.length : 0))
  if (fresh.length === created.length && redundant.length) {
    const next = new Map(changes)
    for (const tag of redundant) next.delete(tag.id)
    setChanges(next)
  }
  function set(tag: NewTag, value?: boolean) {
    const next = new Map(changes)
    const n = having(tag)
    // Returning to what every task already has is not a change.
    if (value === undefined || n === (value ? tasks.length : 0)) next.delete(tag.id)
    else next.set(tag.id, value)
    setChanges(next)
  }
  function toggle(tag: NewTag) {
    const n = having(tag)
    const change = changes.get(tag.id)
    // Some of the tasks have it: add to all, remove from all, then leave as is.
    if (n > 0 && n < tasks.length) set(tag, change === undefined ? true : change ? false : undefined)
    else set(tag, !(change ?? n > 0))
  }
  function enter() {
    if (!typed) return
    const tag = exact ?? { id: uid(), name: typed }
    if (!exact) create([tag, ...created])
    set(tag, true)
    find('')
  }
  const add = tags.filter((t) => changes.get(t.id) === true)
  const remove = tags.filter((t) => changes.get(t.id) === false)
  function effect(i: Item): Effect {
    const edits = [
      ...add.filter((tag) => !has(i, tag)).map((tag) => 'Add #' + tag.name),
      ...remove.filter((tag) => has(i, tag)).map((tag) => 'Remove #' + tag.name),
    ]
    return { change: !!edits.length, text: edits.join(' · ') || 'No changes' }
  }
  const changed = included(review, effect)
  const missing = add.length + remove.length < changes.size
  const message =
    changes.size === 1
      ? '#' +
        [...add, ...remove][0]?.name +
        (add.length ? ' added to ' : ' removed from ') +
        counted(changed.length)
      : 'Tags updated on ' + counted(changed.length)
  const choice = { add: add.map((t) => t.id), remove: remove.map((t) => t.id), create: fresh }
  return (
    <Review
      title="Change tags"
      review={review}
      busy={shared.busy}
      close={shared.close}
      blocked={missing ? 'A tag you chose is no longer available. Go back and choose again.' : undefined}
      note="Tags you don’t change stay as they are."
      ready={changed.length > 0}
      action={changed.length ? 'Update ' + counted(changed.length) : 'Choose tags'}
      submit={() => review.submit(message, changed, choice, { build: tagTasks(changed, choice) })}
    >
      <div className="row tagEntry">
        <input
          className="grow"
          aria-label="Find or create a tag"
          placeholder="Find or create a tag"
          value={q}
          disabled={shared.busy}
          onChange={(e) => find(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || !typed) return
            e.preventDefault()
            enter()
          }}
        />
        {typed && !exact && (
          <button type="button" className="border" disabled={shared.busy} onClick={enter}>
            <Plus />
            <span className="clip">Create #{typed}</span>
          </button>
        )}
      </div>
      <div className="bringChoices">
        {tags
          .filter((tag) => tagKey(tag.name).includes(tagKey(typed)))
          .map((tag) => {
            const n = having(tag)
            const change = changes.get(tag.id)
            const mixed = change === undefined && n > 0 && n < tasks.length
            const changing = change !== undefined && changed.filter((i) => has(i, tag) !== change).length
            return (
              <label key={tag.id} className="check">
                <input
                  type="checkbox"
                  aria-label={'#' + tag.name}
                  aria-describedby={'tagged-' + tag.id}
                  ref={(el) => {
                    if (el) el.indeterminate = mixed
                  }}
                  checked={change ?? n === tasks.length}
                  disabled={shared.busy}
                  onChange={() => toggle(tag)}
                />
                <span>
                  <b>#{tag.name}</b>
                  <small id={'tagged-' + tag.id}>
                    {change === true
                      ? 'Add to ' + counted(changing || 0)
                      : change === false
                        ? 'Remove from ' + counted(changing || 0)
                        : n
                          ? 'On ' + n + ' of ' + tasks.length
                          : 'Not used here'}
                  </small>
                </span>
              </label>
            )
          })}
        {!tags.length && <p className="muted">No tags yet. Create one above.</p>}
      </div>
      {changes.size > 0 && <Choices review={review} effect={effect} busy={shared.busy} />}
    </Review>
  )
}

/** Shown when a deadline moves on, or when the tasks changed before they were saved. */
export function CompleteTasks({
  done,
  day,
  changed,
  ...shared
}: Shared & { done: boolean; day?: number; changed: boolean }) {
  const review = useReview(shared, done, changed)
  function effect(i: Item): Effect {
    const status = selectionStatus(i, day)
    if (status.done === done)
      return {
        text: !done ? 'Already open' : i.done ? 'Already completed' : 'Already completed for ' + dateLabel(day!),
        change: false,
      }
    if (status.entry)
      return {
        text: (done ? 'Complete' : 'Reopen') + ' only the ' + datedLabel(status.entry.day) + ' Day entry',
        change: true,
      }
    const next = finishedAs(i, done, day)
    if (!done) {
      if (!next) return { text: 'Completed earlier · Change it in its completion history', change: false }
      if (i.done) return { text: 'Reopen', change: true }
      const { completedOn } = i.completions.at(-1)!
      return {
        text:
          'Remove the completion from ' +
          datedLabel(completedOn) +
          (next.due === null ? '' : ' · Due ' + datedLabel(next.due)),
        change: true,
      }
    }
    if (!i.dueRepeat || i.due === null) return { text: 'Complete', change: true }
    if (!next)
      return recorded(i, today)
        ? { text: 'Already completed today · Due ' + datedLabel(i.due), change: false }
        : { text: 'The next deadline is outside the supported dates', change: false }
    return {
      text:
        'Complete ' +
        datedLabel(i.due) +
        (next.due! < today ? ' · Still due ' : ' · Next due ') +
        datedLabel(next.due!),
      change: true,
    }
  }
  const tasks = included(review, effect)
  return (
    <Review
      title={done ? 'Complete tasks' : 'Reopen tasks'}
      review={review}
      busy={shared.busy}
      close={shared.close}
      note={
        tasks.some((i) => i.dueRepeat && selectionStatus(i, day).review) &&
        (done
          ? 'Repeating tasks stay open with their next deadline.'
          : 'Earlier completions stay in each task’s history.')
      }
      ready={tasks.length > 0}
      action={(done ? 'Complete ' : 'Reopen ') + tasks.length}
      submit={() =>
        review.submit(completionMessage(tasks, done, day), tasks, [done, day], {
          build: finishTasks(tasks, done, day),
        })
      }
    >
      <Choices review={review} effect={effect} busy={shared.busy} />
    </Review>
  )
}
