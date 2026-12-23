import { useId, useState } from 'react'
import { AlarmClock, CalendarDays, CheckCheck, Clock3, Ellipsis, FastForward, Flag, Pencil } from 'lucide-react'
import { useFormDraft, type FormDraft } from './store'
import { Dialog } from './app/ui'
import {
  alertTimes,
  clock,
  clockLabel,
  dateLabel,
  datedLabel,
  freeTime,
  fromISO,
  iso,
  lastDate,
  monday,
  name,
  now,
  occurrences,
  range,
  readClock,
  time,
  today,
  type Entry,
  type Item,
  type Plan,
} from './calendar'

import { repeatSummary, settled, skipTo } from './deadlines'

export type DaySelection = { day: number; tasks: Entry[]; draft?: FormDraft }
export type Shortcuts = {
  defaults: string
  day: (entry: Entry, date: number) => void
  more: (entry: Entry) => void
  skip: (i: Item) => void
  busy: boolean
}

type Group = Entry & { older: Plan[] }

function groups(late: Item[], missed: { i: Item; p: Plan }[]) {
  const result = new Map<string, Group>()
  for (const i of late) result.set(i.id, { i, older: [] })
  // Missed is chronological. Only the newest missed placement is suggested
  // for a task. Earlier occurrences are still individually addressable.
  for (const { i, p } of missed) {
    const entry = result.get(i.id)
    if (!entry) result.set(i.id, { i, p, older: [] })
    else {
      if (entry.p) entry.older.push(entry.p)
      entry.p = p
    }
  }
  return [...result.values()]
}

// A settled Day entry would open under Done with its clock reminder silent.
// Timed sessions remain independent work and can still be moved to this date.
export function dayBlockReason({ i, p }: Entry, d: number) {
  if (settled(i, d)) return 'Already completed'
  // A missed block from this morning can itself become today's Day entry.
  if (i.plans.some((other) => occurrences(other, d, d).some((x) => x.id !== p?.id))) return 'Already planned'
}

export function destination(d: number) {
  return d === today ? 'Today' : d === today + 1 ? 'Tomorrow' : name(d)
}

function source(p: Plan) {
  return dateLabel(p.day) + ' · ' + (p.start === null ? 'Day list' : range(p.start, p.minutes, p.day))
}

export function dayEffect({ i, p }: Entry, defaults: string, day?: number) {
  if (!p) return 'Add to Day list'
  const reminder = p.start === null ? p.alert : p.carry
  const result =
    p.start === null
      ? 'Move Day entry'
      : 'Move to Day list' + (alertTimes(p, i, defaults).length ? ' · Remove session alerts' : '')
  if (!reminder) return result
  const passed = (day === undefined || day === today) && reminder < clock(now)
  return (
    result +
    ' · ' +
    (passed
      ? clockLabel(reminder) + ' reminder already passed today'
      : 'Keep ' + clockLabel(reminder) + ' reminder')
  )
}

export function DayShortcuts({ entry, actions }: { entry: Entry; actions: Shortcuts }) {
  const prefix = useId()
  return (
    <div className="dayShortcuts">
      {[today, today + 1].map((d) => {
        const reason = dayBlockReason(entry, d)
        const label = destination(d)
        return (
          <button
            key={d}
            type="button"
            className="border"
            aria-label={label}
            aria-describedby={prefix + d}
            disabled={!!reason || actions.busy}
            onClick={() => actions.day(entry, d)}
          >
            {label}
            <small>{reason ?? dateLabel(d)}</small>
            <span hidden id={prefix + d}>
              {name(d) + ' · ' + (reason ?? dayEffect(entry, actions.defaults, d))}
            </span>
          </button>
        )
      })}
      <button
        type="button"
        className="border"
        disabled={actions.busy}
        onClick={() => actions.more(entry)}
        aria-haspopup="dialog"
      >
        <Ellipsis /> More
      </button>
    </div>
  )
}

function dateOptions() {
  const next = monday(today) + 7
  return next === today + 1 ? [today, today + 1] : [today, today + 1, next]
}

export function DateChoice({
  value,
  change,
  disabled,
}: {
  value: string
  change: (s: string) => void
  disabled: boolean
}) {
  const dates = dateOptions()
  const [custom, setCustom] = useState(false)
  return (
    <div className="dayDestination">
      <select
        aria-label="Day list destination"
        disabled={disabled}
        value={custom ? 'custom' : value}
        onChange={(e) => {
          const pick = e.target.value === 'custom'
          setCustom(pick)
          change(pick ? '' : e.target.value)
        }}
      >
        {dates.map((d) => (
          <option key={d} value={iso(d)}>
            {d === today ? 'Today' : d === today + 1 ? 'Tomorrow' : 'Next Monday'} · {name(d)}
          </option>
        ))}
        <option value="custom">Pick a date</option>
      </select>
      {custom && (
        <input
          aria-label="Day list date"
          type="date"
          min={iso(today)}
          max={iso(lastDate)}
          disabled={disabled}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </div>
  )
}

export function validDay(value: string) {
  const day = fromISO(value)
  return day >= today && day <= lastDate ? day : undefined
}

function Bulk({
  entries,
  defaults,
  zone,
  busy,
  close,
  save,
}: {
  entries: Group[]
  defaults: string
  zone: string
  busy: boolean
  close: () => void
  save: (review: DaySelection) => void
}) {
  const [start] = useState(today)
  const [tasks] = useState(entries)
  const [date, choose] = useState(iso(today))
  const day = validDay(date)
  const [expired, setExpired] = useState(false)
  const [checked, setChecked] = useState(() => new Set(tasks.map(({ i }) => i.id)))
  const draft = useFormDraft(date, JSON.stringify([...checked].sort()))
  const reasons = new Map(tasks.map((e) => [e.i.id, day === undefined ? 'Choose a date' : dayBlockReason(e, day)]))
  const eligible = new Set(tasks.filter(({ i }) => !reasons.get(i.id)).map(({ i }) => i.id))
  const selected = tasks.filter(({ i }) => eligible.has(i.id) && checked.has(i.id))
  const current = new Map(entries.map((e) => [e.i.id, e]))
  const changedDay = expired || today !== start
  const stale =
    changedDay ||
    selected.some(({ i, p }) => {
      const live = current.get(i.id)
      return !live || live.i.revision !== i.revision || live.i.list !== i.list || live.p?.id !== p?.id
    })
  return (
    <Dialog title="Plan multiple tasks" close={close} locked={busy}>
      <div className="stack compact dayReview">
        <DateChoice value={date} change={choose} disabled={busy} />
        <div className="row">
          <b className="grow">
            {selected.length} of {eligible.size} selected
          </b>
          <button
            className="border"
            disabled={busy || !eligible.size}
            onClick={() => setChecked(selected.length ? new Set() : new Set(eligible))}
          >
            {selected.length ? 'Clear all' : 'Select all'}
          </button>
        </div>
        <div className="bringChoices">
          {tasks.map(({ i, p, older }) => {
            const enabled = eligible.has(i.id)
            return (
              <label key={i.id} className="check">
                <input
                  type="checkbox"
                  aria-label={i.title}
                  aria-describedby={'bring-' + i.id}
                  checked={enabled && checked.has(i.id)}
                  disabled={busy || !enabled}
                  onChange={(e) => {
                    const next = new Set(checked)
                    if (e.target.checked) next.add(i.id)
                    else next.delete(i.id)
                    setChecked(next)
                  }}
                />
                <span>
                  <b>{i.title}</b>
                  <small id={'bring-' + i.id}>
                    {i.list}
                    {i.due !== null && ' · Due ' + dateLabel(i.due)}
                    {p && <> · {source(p)}</>}
                    <br />
                    {day === undefined
                      ? 'Choose a date'
                      : !enabled
                        ? reasons.get(i.id) + ' · No changes'
                        : dayEffect({ i, p }, defaults, day)}
                    {enabled && older.length > 0 && ' · ' + older.length + ' older unchanged'}
                  </small>
                </span>
              </label>
            )
          })}
        </div>
        {stale ? (
          <p className="danger" role="alert">
            {changedDay ? 'The day changed.' : 'These tasks changed.'} Go back and review the latest list.
          </p>
        ) : day === undefined ? (
          <small>Choose today or a future date.</small>
        ) : (
          <small>
            {selected.some(({ i }) => i.due !== null && i.due < day) && (
              <b>Some work will fall after its deadline. </b>
            )}
            Deadlines, due reminders and other plans stay unchanged.
          </small>
        )}
        <div className="actions">
          <button onClick={close} disabled={busy}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={busy || (!draft.matches() && (stale || !selected.length || day === undefined))}
            onClick={() => {
              if (draft.retryUnchanged()) return
              if (start !== readClock(zone).day) return setExpired(true)
              if (day !== undefined) save({ day, tasks: selected, draft })
            }}
          >
            {day === undefined ? 'Choose a date' : 'Bring ' + selected.length + ' to ' + destination(day)}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function Attention({
  late,
  missed,
  zone,
  actions,
  edit,
  save,
}: {
  late: Item[]
  missed: { i: Item; p: Plan }[]
  zone: string
  actions: Shortcuts
  edit: (i: Item, p?: Plan) => void
  save: (review: DaySelection) => void
}) {
  const [bulk, review] = useState(false)
  const entries = groups(late, missed)
  return (
    <div className="stack attention">
      {entries.length ? (
        <>
          <button className="primary" disabled={actions.busy} onClick={() => review(true)}>
            <CheckCheck />
            Plan multiple tasks
          </button>
          <small>
            Today and Tomorrow put work on the Day list without booking time. Deadlines stay unchanged.
          </small>
        </>
      ) : (
        <small>Nothing needs attention.</small>
      )}
      {entries.map(({ i, p, older }, index) => (
        <div key={i.id} className="attentionGroup">
          {index === 0 && late.length > 0 && (
            <h3>
              <Flag />
              Overdue deadlines
            </h3>
          )}
          {index === late.length && (
            <h3>
              <AlarmClock />
              Missed work
            </h3>
          )}
          <div className="reminderRow" role="group" aria-label={i.title}>
            <button onClick={() => edit(i, p)}>
              <b>{i.title}</b>
              {i.due !== null && (
                <span className={'state ' + (i.due < today ? 'red' : '')}>Due {dateLabel(i.due)}</span>
              )}
              <Pencil />
            </button>
            {p && (
              <small className="sourceTime">
                {source(p)}
                {p.repeat ? ' · Repeating' : ''}
              </small>
            )}
            <small>{dayEffect({ i, p }, actions.defaults)}</small>
            <DayShortcuts entry={{ i, p }} actions={actions} />
            <SkipMissed i={i} actions={actions} />
            {older.length > 0 && <OlderPlans i={i} older={older} actions={actions} />}
          </div>
        </div>
      ))}
      {bulk && (
        <Bulk
          entries={entries}
          defaults={actions.defaults}
          zone={zone}
          busy={actions.busy}
          close={() => review(false)}
          save={save}
        />
      )}
    </div>
  )
}

// Only offer this for a fixed schedule. Nothing skips a deadline by itself.
function SkipMissed({ i, actions }: { i: Item; actions: Shortcuts }) {
  const next = skipTo(i)
  if (next === undefined) return null
  const date = next === today ? 'today' : datedLabel(next)
  return (
    <button
      type="button"
      className="border skipMissed"
      disabled={actions.busy}
      title={repeatSummary(i)}
      onClick={() => actions.skip(i)}
    >
      <FastForward /> Skip missed dates · Due {date}
    </button>
  )
}

function OlderPlans({ i, older, actions }: { i: Item; older: Plan[]; actions: Shortcuts }) {
  const [open, expand] = useState(false)
  return (
    <details onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        {older.length} older {older.length === 1 ? 'plan' : 'plans'}
      </summary>
      {open &&
        older
          .slice()
          .reverse()
          .map((old) => (
            <button key={old.id} type="button" disabled={actions.busy} onClick={() => actions.more({ i, p: old })}>
              {source(old)} <Ellipsis />
            </button>
          ))}
    </details>
  )
}

// Only an explicit selection can move a timed block. In particular a task
// with just a deadline must never borrow its next scheduled session.
export function Reschedule({
  entry,
  items,
  zone,
  actions,
  close,
  move,
  schedule,
  edit,
}: {
  entry: Entry & { day: number }
  items: Item[]
  zone: string
  actions: Shortcuts
  close: () => void
  move: (date: number, start: number | null, reminder?: number) => void
  schedule: () => void
  edit: () => void
}) {
  const { i, p } = entry
  const start = entry.day
  const [date, choose] = useState('')
  const [expired, setExpired] = useState(false)
  const timed = p?.start != null
  const opening = (minute: number) =>
    timed
      ? freeTime(items, today, p.minutes, p.id, minute + 1)
      : minute >= 1439
        ? null
        : Math.min(minute + 120, 1439)
  const [minute, show] = useState(now)
  const live = items.find((x) => x.id === i.id)
  const stale = live?.revision !== i.revision || live?.list !== i.list
  const dayChanged = expired || start !== today
  const locked = actions.busy || dayChanged || stale
  const nextMonday = monday(today) + 7
  const nextWeek = p ? nextMonday + p.day - monday(p.day) : undefined
  const chosen = validDay(date)
  const pickReason = chosen === undefined ? undefined : dayBlockReason(entry, chosen)
  const todayReason = dayBlockReason(entry, today)
  const takenAt = (d: number) =>
    i.plans.some((other) => occurrences(other, d, d).some((x) => x.id !== p?.id && x.start === p?.start))
  const later = opening(Math.max(minute, now))
  function laterToday() {
    const clock = readClock(zone)
    if (clock.day !== start) return setExpired(true)
    const actual = opening(clock.minute)
    if (actual !== later) return show(clock.minute)
    if (actual !== null) move(today, timed ? actual : null, timed ? undefined : actual)
  }
  function dayButton(label: string, d: number) {
    const reason = dayBlockReason(entry, d)
    return (
      <button type="button" className="border" disabled={locked || !!reason} onClick={() => actions.day(entry, d)}>
        <span>{label}</span>
        <small>{reason ?? name(d)}</small>
      </button>
    )
  }
  return (
    <Dialog title="Reschedule" close={close} locked={actions.busy} dismissOnBackdrop>
      <div className="stack compact reschedule">
        <div className="row">
          <div className="grow">
            <b>{i.title}</b>
            <small>
              {p ? source(p) : i.list}
              {i.due !== null && ' · Due ' + dateLabel(i.due)}
            </small>
          </div>
          <button type="button" disabled={locked} onClick={edit}>
            <Pencil /> Edit
          </button>
        </div>
        {dayChanged || stale ? (
          <p className="danger" role="alert">
            {dayChanged ? 'The day changed.' : 'This task changed.'} Reopen the choices.
          </p>
        ) : (
          <>
            <h3>
              <CalendarDays />
              Day list
            </h3>
            <small>
              {dayEffect(entry, actions.defaults)}
              {p?.repeat && ' · Only this occurrence'}
            </small>
            <div className="dayOptions">
              {dayButton('Today', today)}
              {dayButton('Tomorrow', today + 1)}
              {nextMonday !== today + 1 && dayButton('Next Monday', nextMonday)}
              {!timed && nextWeek && nextWeek !== nextMonday && dayButton('Next week', nextWeek)}
            </div>
            <div className="pickDay">
              <label>
                Pick a date
                <input
                  type="date"
                  min={iso(today)}
                  max={iso(lastDate)}
                  value={date}
                  onChange={(e) => choose(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="border"
                disabled={locked || chosen === undefined || !!pickReason}
                onClick={() => chosen !== undefined && actions.day(entry, chosen)}
              >
                {pickReason ?? 'Use date'}
              </button>
            </div>
            {p && (todayReason || dayBlockReason(entry, today + 1)) && (
              <small>Use Edit to finish or remove the original plan.</small>
            )}
            <h3>
              <Clock3 />
              {timed ? 'Move this session' : 'Other options'}
            </h3>
            {minute > now && <small role="status">The time changed. Review the new suggestion.</small>}
            <div className="timeOptions">
              <button
                type="button"
                className="border"
                disabled={locked || later === null || (!timed && !!todayReason)}
                onClick={laterToday}
              >
                <span>{timed ? 'Later today' : 'Remind me today'}</span>
                <small>
                  {!timed && todayReason
                    ? todayReason
                    : later === null
                      ? timed
                        ? 'No opening before 5 PM'
                        : 'No time left'
                      : timed
                        ? range(later, p.minutes, today)
                        : 'Day list · ' + time(later)}
                </small>
              </button>
              {timed && nextWeek && (
                <>
                  <button
                    type="button"
                    className="border"
                    disabled={locked || takenAt(today + 1)}
                    onClick={() => move(today + 1, p.start)}
                  >
                    <span>Tomorrow at {time(p.start!)}</span>
                    <small>{takenAt(today + 1) ? 'Already planned' : name(today + 1)}</small>
                  </button>
                  {nextWeek !== today + 1 && (
                    <button
                      type="button"
                      className="border"
                      disabled={locked || takenAt(nextWeek)}
                      onClick={() => move(nextWeek, p.start)}
                    >
                      <span>
                        Next {name(p.day, { weekday: 'long' })} at {time(p.start!)}
                      </span>
                      <small>{takenAt(nextWeek) ? 'Already planned' : name(nextWeek)}</small>
                    </button>
                  )}
                </>
              )}
              <button type="button" className="border" disabled={locked} onClick={schedule}>
                <span>Schedule…</span>
                <small>Choose date and time</small>
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
