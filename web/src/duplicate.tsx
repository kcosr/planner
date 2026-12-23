import { useState } from 'react'
import { Bell, CalendarDays, Clock3, Flag, Repeat } from 'lucide-react'
import { Dialog } from './app/ui'
import { useAttempt, type Sent } from './attempt'
import { copiedPlans, copyOf } from './bulk'
import {
  clockLabel,
  dateLabel,
  name,
  occurrences,
  range,
  seriesKey,
  today,
  type Item,
  type Plan,
} from './calendar'
import { repeatSummary } from './deadlines'
import { focusTitleOnOpen } from './editor'
import { timingLabel } from './preferences'
import { useStore } from './store'
import './duplicate.css'

export type Copy = { title: string; schedule: boolean; allowLate: boolean; reviewedDay: number }

function pastDue(i: Item, p: Plan) {
  return (
    i.due !== null &&
    occurrences(p, i.due + 1, Math.max(i.due, p.day) + 32 * ((p.skip?.length ?? 0) + 2)).length > 0
  )
}
/** Dates the copy leaves out because the original already completed them. */
function settledDates(i: Item, p: Plan) {
  const skipped = i.plans.find((x) => x.id === seriesKey(p))?.skip ?? []
  const dates = (p.skip ?? []).filter((d) => !skipped.includes(d))
  return dates.length > 0 && 'Without ' + dates.map((d) => dateLabel(d)).join(', ') + ', already completed'
}
function reminder(value: string) {
  return value === 'off'
    ? 'Reminder off'
    : value.includes(':')
      ? 'Reminder at ' + clockLabel(value)
      : value && 'Reminder ' + timingLabel(value).toLowerCase()
}

function Details({ i, plans }: { i: Item; plans: Plan[] }) {
  return (
    <ul className="copyDetails" aria-label="Schedule details">
      {i.due !== null && (
        <li>
          <Flag />
          <span>
            Due {name(i.due)}
            <small>
              {[
                repeatSummary(i),
                i.dueAlert && 'Reminder ' + (i.dueAlert === 'before' ? 'the day before' : 'on the due date'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </span>
        </li>
      )}
      {plans.map((p) => (
        <li key={p.id}>
          {p.start === null ? <CalendarDays /> : p.repeat ? <Repeat /> : <Clock3 />}
          <span>
            {p.day === today ? 'Today' : name(p.day)} ·{' '}
            {p.start === null ? 'Day list' : range(p.start, p.minutes, p.day)}
            <small>
              {[
                p.repeat && 'Repeats ' + p.repeat + (p.until != null ? ' until ' + dateLabel(p.until) : ''),
                settledDates(i, p),
                p.carry && p.alert === 'off' ? 'Relative reminders off' : reminder(p.alert),
                p.carry && 'Fixed reminder at ' + clockLabel(p.carry),
                pastDue(i, p) && 'After the deadline',
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </span>
        </li>
      ))}
      {i.timing && (
        <li>
          <Bell />
          <span>
            {i.timing === 'off'
              ? 'Session reminders off'
              : 'Session reminders ' + timingLabel(i.timing).toLowerCase()}
          </span>
        </li>
      )}
    </ul>
  )
}

/** Shows the latest version of the task, which is also the version that gets copied. */
export function DuplicateTask({
  item,
  hiddenHere,
  close,
  save,
}: {
  item?: Item
  /** Why the active view would hide the copy. */
  hiddenHere: (copy: Item) => string | undefined
  close: () => void
  save: (item: Item, copy: Copy, sent: Sent, conflict: () => void) => void
}) {
  const [title, rename] = useState<string>()
  const [schedule, include] = useState(false)
  const [refused, refuse] = useState(false)
  const { busy } = useStore()
  // While a reply is missing, only an edit here should start another copy.
  const attempt = useAttempt(title, schedule)
  if (!item)
    return (
      <Dialog title="Duplicate task" close={close}>
        <div className="stack">
          <p role="status">This task is no longer available.</p>
          <div className="actions">
            <button type="button" onClick={close}>
              Close
            </button>
          </div>
        </div>
      </Dialog>
    )
  const i = item
  const reviewedDay = today
  const plans = copiedPlans(i)
  const planned = i.due !== null || !!i.timing || plans.length > 0
  const copying = planned && schedule
  const value = title ?? i.title
  const kept = [
    i.notes && 'notes',
    i.url && 'link',
    i.tags.length > 0 && 'tags',
    i.focus && 'star',
    i.estimateMinutes && 'estimated effort',
    i.checklist.length > 0 && 'checklist',
    i.keepOnList && 'Keep on list setting',
  ].filter(Boolean)
  const hidden = hiddenHere(copyOf(i, { title: value, schedule: copying }))
  return (
    <Dialog title="Duplicate task" close={close} locked={busy}>
      <form
        className="stack"
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault()
          if (busy || !value.trim()) return
          refuse(false)
          const copy = {
            title: value.trim() === i.title.trim() ? i.title : value.trim(),
            schedule: copying,
            reviewedDay,
            // The plans past the deadline are listed above.
            allowLate: copying && plans.some((p) => pastDue(i, p)),
          }
          save(i, copy, attempt(i.id, title, schedule), () => refuse(true))
        }}
      >
        <label>
          Title
          <input
            ref={focusTitleOnOpen}
            value={value}
            disabled={busy}
            onChange={(e) => rename(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
        <small>
          Creates an open task in {i.list}
          {kept.length > 0 && ' with the same ' + new Intl.ListFormat('en-US').format(kept as string[])}.{' '}
          {i.checklist.length > 0 && 'Every checklist step starts unchecked. '}
          {i.completions.length > 0
            ? 'Finished work, past plans and completion history aren’t copied.'
            : 'Finished work and past plans aren’t copied.'}
        </small>
        {planned && (
          <div className="stack compact">
            <label className="check">
              <input
                type="checkbox"
                checked={schedule}
                disabled={busy}
                onChange={(e) => include(e.target.checked)}
              />
              Include schedule details
            </label>
            {schedule && (
              <>
                <Details i={i} plans={plans} />
                {plans.some((p) => p.start !== null) && (
                  <small>Copied sessions overlap the original until you move them.</small>
                )}
              </>
            )}
          </div>
        )}
        {hidden && <small role="status">{hidden}</small>}
        {refused && (
          <p role="alert">
            The task or calendar date changed elsewhere and nothing was saved. Check the details and try again.
          </p>
        )}
        <div className="actions">
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !value.trim()}>
            Duplicate
          </button>
        </div>
      </form>
    </Dialog>
  )
}
