import { useId, useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { Dialog } from './app/ui'
import { finishedAs, finishTasks, moveTasks, tagKey, tagTasks } from './bulk'
import { datedLabel, dateLabel, iso, readClock, today, uid, type Entry, type Item } from './calendar'
import { doneOn, recorded, settled } from './deadlines'
import { usePreferences } from './preferences'
import type { SaveOptions } from './records'
import { covered, DateChoice, dayEffect, destination, validDay } from './reschedule'
import { useLibrary } from './store'

export type SaveGroup = (message: string, options: SaveOptions) => Promise<boolean>
export const counted = (n: number) => (n === 1 ? '1 task' : n + ' tasks')
type Shared = { tasks: Item[]; items: Item[]; busy: boolean; close: () => void; save: SaveGroup }
type Effect = { text: string; change: boolean }

// Keep the exact versions shown here. An edit elsewhere has to be reviewed
// before anything is saved, and the whole group is saved or refused together.
function useReview({ tasks: given, items, save }: Shared, changed = false) {
  const [tasks, setTasks] = useState(given)
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set())
  const [refused, setRefused] = useState(changed)
  const [gone, setGone] = useState(0)
  const live = new Map(items.map((i) => [i.id, i]))
  const stale = tasks.some((i) => live.get(i.id)?.revision !== i.revision)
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
      const latest = tasks.flatMap((i) => live.get(i.id) ?? [])
      setGone(gone + tasks.length - latest.length)
      setTasks(latest)
      setRefused(false)
    },
    submit: (message: string, options: SaveOptions) =>
      save(message, { ...options, conflict: () => setRefused(true) }),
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
            <span className="grow">{blocked ?? 'Some of these tasks changed elsewhere. Nothing was saved.'}</span>
            {!blocked && (
              <button type="button" className="border" disabled={busy} onClick={review.refresh}>
                Review latest
              </button>
            )}
          </div>
        ) : refused ? (
          <p role="alert">Something changed elsewhere and nothing was saved. Check these tasks and try again.</p>
        ) : !tasks.length ? (
          <p role="status">These tasks are no longer available.</p>
        ) : (
          <small role="status">
            {gone > 0 && <b>{counted(gone)} no longer available. </b>}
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
  const review = useReview(shared)
  const [started] = useState(today)
  const [expired, expire] = useState(false)
  const [date, choose] = useState(iso(shown === today ? today + 1 : today))
  const [moving, setMoving] = useState(false)
  const day = validDay(date)
  const entry = (i: Item): Entry => ({
    i,
    p: moving ? i.plans.find((p) => p.start === null && p.day === shown) : undefined,
  })
  function effect(i: Item): Effect {
    if (i.done) return { text: 'Completed · No changes', change: false }
    if (day === undefined) return { text: 'Choose a date', change: true }
    const e = entry(i)
    if (e.p?.day === day || covered(e, day)) return { text: 'Already planned · No changes', change: false }
    const late = i.due !== null && i.due < day
    // A completed deadline can already cover this date, where the entry will read as done.
    const covers = settled(i, day)
    return {
      text:
        dayEffect(e, settings.defaults, day) +
        (late ? ' · After its deadline' : '') +
        (covers ? ' · Already completed for that date' : ''),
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
        void review.submit(counted(tasks.length) + (moving ? ' moved to ' : ' added to ') + destination(day!), {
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

export function MoveTasks({ lists, ...shared }: Shared & { lists: string[] }) {
  const review = useReview(shared)
  const [to, choose] = useState('')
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
      blocked={to && !lists.includes(to) ? 'This list changed. Go back and choose again.' : undefined}
      note="Tasks keep their order, plans and tags."
      ready={!!to && tasks.length > 0}
      action={to ? 'Move ' + tasks.length + ' to ' + to : 'Choose a list'}
      submit={() => void review.submit(counted(tasks.length) + ' moved to ' + to, { build: moveTasks(tasks, to) })}
    >
      <label>
        Move to list
        <select value={to} disabled={shared.busy} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>
            Choose a list
          </option>
          {lists.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
      </label>
      <Choices review={review} effect={effect} busy={shared.busy} />
    </Review>
  )
}

export function TagTasks(shared: Shared) {
  const review = useReview(shared)
  const { catalog } = useLibrary()
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [created, create] = useState<string[]>([])
  const [q, find] = useState('')
  const { tasks } = review
  const names = [...created, ...catalog.tags.map((t) => t.name).sort((a, b) => a.localeCompare(b))]
  const typed = q.trim().replace(/^#/, '').trim()
  const exact = names.find((name) => tagKey(name) === tagKey(typed))
  const having = (name: string) => tasks.filter((i) => i.tags.includes(name)).length
  function set(name: string, value?: boolean) {
    const next = new Map(changes)
    const n = having(name)
    // Returning to what every task already has is not a change.
    if (value === undefined || n === (value ? tasks.length : 0)) next.delete(name)
    else next.set(name, value)
    setChanges(next)
  }
  function toggle(name: string) {
    const n = having(name)
    const change = changes.get(name)
    // Some of the tasks have it: add to all, remove from all, then leave as is.
    if (n > 0 && n < tasks.length) set(name, change === undefined ? true : change ? false : undefined)
    else set(name, !(change ?? n > 0))
  }
  function enter() {
    if (!typed) return
    if (!exact) create([typed, ...created])
    set(exact ?? typed, true)
    find('')
  }
  const add = [...changes].filter(([, on]) => on).map(([name]) => name)
  const remove = [...changes].filter(([, on]) => !on).map(([name]) => name)
  const changed = tasks.filter(
    (i) => add.some((name) => !i.tags.includes(name)) || remove.some((name) => i.tags.includes(name)),
  )
  const missing = remove.some((name) => !names.includes(name))
  const message =
    add.length + remove.length === 1
      ? '#' + (add[0] ?? remove[0]) + (add.length ? ' added to ' : ' removed from ') + counted(changed.length)
      : 'Tags updated on ' + counted(changed.length)
  return (
    <Review
      title="Change tags"
      review={review}
      busy={shared.busy}
      close={shared.close}
      blocked={missing ? 'A tag changed elsewhere. Go back and choose the tags again.' : undefined}
      note="Tags you don’t change stay as they are."
      ready={changed.length > 0}
      action={changed.length ? 'Update ' + counted(changed.length) : 'Choose tags'}
      submit={() => void review.submit(message, { build: tagTasks(changed, { add, remove }, uid) })}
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
        {names
          .filter((name) => tagKey(name).includes(tagKey(typed)))
          .map((name) => {
            const n = having(name)
            const change = changes.get(name)
            const mixed = change === undefined && n > 0 && n < tasks.length
            return (
              <label key={name} className="check">
                <input
                  type="checkbox"
                  aria-label={'#' + name}
                  aria-describedby={'tagged-' + name}
                  ref={(el) => {
                    if (el) el.indeterminate = mixed
                  }}
                  checked={change ?? n === tasks.length}
                  disabled={shared.busy}
                  onChange={() => toggle(name)}
                />
                <span>
                  <b>#{name}</b>
                  <small id={'tagged-' + name}>
                    {change === true
                      ? 'Add to ' + counted(tasks.length - n)
                      : change === false
                        ? 'Remove from ' + counted(n)
                        : n
                          ? 'On ' + n + ' of ' + tasks.length
                          : 'Not used here'}
                  </small>
                </span>
              </label>
            )
          })}
        {!names.length && <p className="muted">No tags yet. Create one above.</p>}
      </div>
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
  const review = useReview(shared, changed)
  function effect(i: Item): Effect {
    if (doneOn(i, day === undefined ? undefined : { day }) === done)
      return {
        text: !done ? 'Already open' : i.done ? 'Already completed' : 'Already completed for ' + dateLabel(day!),
        change: false,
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
        tasks.some((i) => i.dueRepeat && !i.done) &&
        (done
          ? 'Repeating tasks stay open with their next deadline.'
          : 'Earlier completions stay in each task’s history.')
      }
      ready={tasks.length > 0}
      action={(done ? 'Complete ' : 'Reopen ') + tasks.length}
      submit={() =>
        void review.submit(counted(tasks.length) + (done ? ' completed' : ' reopened'), {
          build: finishTasks(tasks, done, day),
        })
      }
    >
      <Choices review={review} effect={effect} busy={shared.busy} />
    </Review>
  )
}
