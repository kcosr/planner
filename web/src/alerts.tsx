import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { AlarmClock, CheckCheck, Pencil, X } from 'lucide-react'
import { Dialog, IconButton } from './app/ui'
import {
  clock,
  dateLabel,
  fromISO,
  isRoutine,
  iso,
  lastDate,
  name,
  occurrences,
  range,
  readClock,
  time,
  today,
  type Item,
  type Plan,
} from './calendar'
import { finished, sameRule, settled } from './deadlines'
import { bundled, onAlarm } from './offline'
import { choiceLabels, resolve, snoozeChoices, suggestSnooze } from './snooze'
import { actOnAlarm, routineExpired, trackAlerts, useStore, type Alarm } from './store'

export type AlertRequest = Pick<Alarm, 'id' | 'at'> & { view?: 'snooze' | 'reschedule' }
export type AlertActions = {
  items: Item[]
  busy: boolean
  open: (alarm: Alarm) => void
  /**
   * Finish this occurrence of a session or Day routine, or complete the whole task. Pass the
   * work as described on screen unless the alarm's own text described it.
   */
  finish: (alarm: Alarm, choice?: { whole?: boolean; described?: AlertWork }) => Promise<void>
  reschedule: (alarm: Alarm) => void
  more: (alarm: Alarm) => void
}

/** The task, appointment and exact occurrence behind an alert. */
export function alertWork(items: Item[], alarm: Alarm) {
  const i = items.find((x) => x.id === alarm.item_id)
  if (!i) return
  const day = fromISO(alarm.day)
  const root = i.plans.find((p) => p.id === alarm.plan_id)
  const p: Plan | undefined = root && occurrences(root, day, day)[0]
  // The current deadline comes first. A later one needs its details, and so
  // does a planned day that an older occurrence would leave open.
  const routine = !!p && isRoutine(p)
  const after = i.event || routine ? undefined : finished(i)
  const completes =
    alarm.kind === 'due'
      ? i.due === day
      : alarm.kind === 'day' && (routine || (!!after && (after.done || settled(after, day))))
  const primary =
    alarm.kind === 'session' ? (p ? 'Finish session' : undefined) : completes ? 'Complete' : undefined
  const nextDue = after && !after.done ? after.due : null
  return { i, p, day, primary, nextDue, routine }
}
export type AlertWork = NonNullable<ReturnType<typeof alertWork>>
/**
 * An alert with a fixed clock survives a move of its session, and a deadline
 * alert survives a change to its repeat. A repeat counted from an early
 * completion can return to the same date. Only finish work as it was shown.
 */
export const sameWork = (a: AlertWork, b: AlertWork) =>
  a.routine === b.routine &&
  a.p?.start === b.p?.start &&
  a.p?.minutes === b.p?.minutes &&
  a.i.due === b.i.due &&
  sameRule(a.i.dueRepeat, b.i.dueRepeat) &&
  a.i.completions.at(-1)?.id === b.i.completions.at(-1)?.id

// A reload, event stream update or second tab can see the same 30-day
// schedule. Keep just trigger keys for the short delivery grace period.
// Match Android's grace period on a delayed wakeup. A paused client
// independently excludes every trigger that preceded resumption.
const lateWindow = 30 * 60 * 1000
const seen = new Map<string, number>()
function firstDelivery(a: Alarm, now: number) {
  if (routineExpired(a, now)) return false
  // Multiple leads can snooze to the same instant. Their representative
  // trigger ID can change when another device handles one of those leads.
  const key = [a.item_id, a.plan_id, a.day, a.at].join('|')
  if (seen.has(key)) return false
  for (const [k, t] of seen) if (t < now - lateWindow) seen.delete(k)
  seen.set(key, a.at)
  try {
    const stored: [string, number][] = JSON.parse(localStorage.getItem('planner-deliveries') ?? '[]')
    if (stored.some(([k]) => k === key)) return false
    localStorage.setItem(
      'planner-deliveries',
      JSON.stringify([...stored.filter(([, t]) => t >= now - lateWindow), [key, a.at]]),
    )
  } catch {
    // Storage can be disabled. The in-memory keys still cover this tab.
  }
  return true
}

export function Alerts({ items, busy, open, finish, more }: AlertActions) {
  const { alarms, alarmPending, settings } = useStore()
  const paused = useRef(false)
  // The grace window is for delayed timers on this visit. A fresh tab must
  // not replay reminders that expired while notifications were paused.
  const earliest = useRef(Date.now())
  const [visible, show] = useState<Alarm[]>([])
  const [pending, setPending] = useState<string[]>([])
  async function perform(key: string, action: () => Promise<void>) {
    setPending((keys) => [...keys, key])
    try {
      await action()
    } finally {
      setPending((keys) => keys.filter((k) => k !== key))
    }
  }
  const hide = (a: Alarm) => show((active) => active.filter((v) => v.id !== a.id || v.at !== a.at))
  useLayoutEffect(() => {
    // The calendar clock ticks on each local day change and on waking a tab,
    // even when there has been no edit to refresh the reminder schedule.
    if (visible.some((a) => routineExpired(a))) {
      show((active) => active.filter((a) => !routineExpired(a)))
      return
    }
    return trackAlerts(visible)
  }, [visible, today, settings.zone])
  useEffect(() => {
    if (bundled)
      return onAlarm((a) => {
        // Native delivery has already consumed this alarm, even if the phone
        // went to sleep in the interval before this message arrived.
        if (settings.enabled === false || !firstDelivery(a, Date.now())) return
        show((active) => [...active.filter((v) => v.id !== a.id), a])
      })
  }, [settings.enabled])
  useEffect(() => {
    if (settings.enabled === false || alarms?.enabled === false) {
      paused.current = true
      show([])
      return
    }
    if (!alarms || alarmPending) return
    // A remote Snooze keeps its trigger ID but moves the effective instant.
    show((active) => active.flatMap((a) => alarms.alarms.find((b) => a.id === b.id && a.at === b.at) ?? []))
    // On a bundled phone the native queue alone decides when to deliver.
    if (bundled) return
    if (paused.current) {
      earliest.current = Date.now()
      paused.current = false
    }
    let timer: number
    const queue = alarms.alarms.slice()
    const nativeResume = () => {
      if (!window.PlannerAndroid) return
      window.clearTimeout(timer)
      if (document.hidden) return
      const now = Date.now()
      while (queue.length && queue[0].at <= now) queue.shift()
      next()
    }
    document.addEventListener('visibilitychange', nativeResume)
    window.addEventListener('pageshow', nativeResume)
    function next() {
      if (window.PlannerAndroid && document.hidden) return
      const now = Date.now()
      const firing: Alarm[] = []
      while (queue.length && queue[0].at <= now) {
        const alert = queue.shift()!
        if (alert.at >= earliest.current && alert.at >= now - lateWindow && firstDelivery(alert, now))
          firing.push(alert)
      }
      if (firing.length)
        show((active) => [...active, ...firing.filter((x) => !active.some((a) => a.id === x.id && a.at === x.at))])
      if (queue.length) timer = window.setTimeout(next, Math.min(queue[0].at - now, 86400000))
    }
    next()
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', nativeResume)
      window.removeEventListener('pageshow', nativeResume)
    }
  }, [alarms, alarmPending, settings.enabled])
  if (!visible.length) return null
  return (
    <aside className="plannerAlerts" aria-label="Reminders due" aria-live="polite">
      {visible.map((a) => {
        const primary = alertWork(items, a)?.primary
        const key = a.id + '@' + a.at
        const locked = pending.includes(key)
        const respond = (until?: number) =>
          perform(key, async () => {
            if (await actOnAlarm(a, until)) hide(a)
          })
        return (
          <article key={key} aria-label={a.title}>
            <AlarmClock size={18} />
            <button
              className="alertTitle"
              disabled={locked}
              onClick={() => {
                open(a)
                hide(a)
              }}
            >
              <strong>{a.title}</strong>
              <small>{a.body}</small>
            </button>
            <IconButton label="Dismiss" disabled={locked} onClick={() => respond()}>
              <X />
            </IconButton>
            <div className="actions">
              {primary && (
                <button className="border" disabled={busy || locked} onClick={() => perform(key, () => finish(a))}>
                  {primary}
                </button>
              )}
              <button className="border" disabled={locked} onClick={() => respond(Date.now() + 10 * 60000)}>
                Snooze 10 min
              </button>
              <button className="border" aria-haspopup="dialog" disabled={locked} onClick={() => more(a)}>
                More…
              </button>
            </div>
          </article>
        )
      })}
    </aside>
  )
}

/** Android opens one of these after the owner picks it on a notification. */
export function useAlertRequests(receive: (request: AlertRequest) => void) {
  const handle = useEffectEvent(receive)
  useEffect(() => {
    const listen = (event: Event) => handle((event as CustomEvent<AlertRequest>).detail)
    window.addEventListener('planner:alert', listen)
    const query = new URL(location.href).searchParams
    const id = query.get('alert')
    if (id) {
      const view = query.get('view')
      history.replaceState(history.state, '', location.pathname + location.hash)
      handle({
        id,
        at: Number(query.get('at')),
        view: view === 'snooze' || view === 'reschedule' ? view : undefined,
      })
    }
    return () => window.removeEventListener('planner:alert', listen)
  }, [])
}

export function AlertOptions({
  alarm: opened,
  pick,
  zone,
  items,
  busy,
  open,
  finish,
  reschedule,
  close,
  snoozed,
  dismissed,
}: Omit<AlertActions, 'more'> & {
  alarm: Alarm
  /** Start at the date and time fields. */
  pick: boolean
  zone: string
  close: () => void
  snoozed: (when: string) => void
  dismissed: () => void
}) {
  const { alarms, alarmPending } = useStore()
  const [saving, setSaving] = useState(false)
  const note = useId()
  const dateField = useRef<HTMLInputElement>(null)
  const now = Date.now()
  const { day: today } = readClock(zone, new Date(now))
  // An upcoming reminder can only move later than its own time.
  const [draft, change] = useState(() => {
    const { day, minute } = suggestSnooze(zone, Math.max(now, opened.at))
    return { date: iso(day), time: clock(minute) }
  })
  useEffect(() => trackAlerts([opened]), [opened])
  // A fixed clock keeps its alert when its session moves. Follow the edit.
  const alarm = alarms?.alarms.find((a) => a.id === opened.id && a.at === opened.at) ?? opened
  useEffect(() => {
    if (pick) dateField.current?.focus()
  }, [])
  const work = alertWork(items, alarm)
  const stale =
    !work ||
    routineExpired(alarm, now) ||
    (!!alarms && !alarmPending && !alarms.alarms.some((a) => a.id === alarm.id && a.at === alarm.at))
  const label = (at: number) => {
    const c = readClock(zone, new Date(at))
    const day = c.day === today ? '' : c.day === today + 1 ? 'Tomorrow, ' : name(c.day) + ', '
    return day + time(c.minute)
  }
  const locked = saving || busy || stale
  async function snooze(until: number) {
    setSaving(true)
    const saved = await actOnAlarm(alarm, until)
    setSaving(false)
    if (saved) snoozed(label(until))
  }
  const { i, p, routine, nextDue = null } = work ?? {}
  // Beyond this schedule we cannot rule out an existing start alert.
  const start =
    p?.start != null && alarms && resolve(zone, p.day, p.start) <= alarms.through
      ? { day: p.day, minute: p.start }
      : undefined
  const rings = alarms?.alarms.filter((a) => a.plan_id === alarm.plan_id && a.day === alarm.day).map((a) => a.at)
  const picked = fromISO(draft.date)
  const [hours, minutes] = draft.time.split(':').map(Number)
  const valid = picked >= today && picked <= lastDate && Number.isInteger(hours) && Number.isInteger(minutes)
  const target = valid ? resolve(zone, picked, hours * 60 + minutes) : undefined
  const earliest = Math.max(now, alarm.at)
  const shifted = target !== undefined && readClock(zone, new Date(target)).minute !== hours * 60 + minutes
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone
  return (
    <Dialog title="Reminder" close={close} locked={saving || busy} dismissOnBackdrop>
      <div className="stack compact reschedule reminderOptions">
        <div className="row">
          <div className="grow">
            <b>{alarm.title}</b>
            <small>
              {p
                ? dateLabel(p.day) + ' · ' + (p.start === null ? 'Day list' : range(p.start, p.minutes, p.day))
                : 'Due ' + dateLabel(fromISO(alarm.day))}
              {alarm.at > now && ' · Reminds ' + label(alarm.at)}
            </small>
          </div>
          <button type="button" disabled={!work || busy || saving} onClick={() => open(alarm)}>
            <Pencil /> Open
          </button>
        </div>
        {stale ? (
          <p className="danger" role="alert">
            This reminder changed. Open the item to see its current plan.
          </p>
        ) : (
          <>
            <h3>
              <AlarmClock />
              Snooze
            </h3>
            <div className="dayOptions">
              {snoozeChoices({ zone, now, at: alarm.at, start, rings }).map((c) => (
                <button
                  key={c.choice}
                  type="button"
                  className="border"
                  disabled={locked}
                  onClick={() => void snooze(c.minutes ? Date.now() + c.minutes * 60000 : c.at)}
                >
                  <span>{choiceLabels[c.choice]}</span>
                  <small>{label(c.at)}</small>
                </button>
              ))}
            </div>
            <form
              className="snoozeUntil"
              onSubmit={(e) => {
                e.preventDefault()
                if (!locked && target !== undefined && target > Math.max(Date.now(), alarm.at)) void snooze(target)
              }}
            >
              <label>
                Date
                <input
                  ref={dateField}
                  type="date"
                  required
                  aria-describedby={note}
                  min={iso(today)}
                  max={iso(lastDate)}
                  value={draft.date}
                  onChange={(e) => change({ ...draft, date: e.target.value })}
                />
              </label>
              <label>
                Time
                <input
                  type="time"
                  required
                  aria-describedby={note}
                  value={draft.time}
                  onChange={(e) => change({ ...draft, time: e.target.value })}
                />
              </label>
              <button className="border" disabled={locked || target === undefined || target <= earliest}>
                Snooze
              </button>
              <small id={note} role="status">
                {target !== undefined && target <= earliest
                  ? 'Choose a time after ' + label(earliest) + '.'
                  : shifted
                    ? 'Clocks skip ' +
                      time(hours * 60 + minutes) +
                      ' that day. This will remind you at ' +
                      label(target!) +
                      '.'
                    : local !== zone && 'Times are in ' + zone + '.'}
              </small>
            </form>
            <h3>
              <CheckCheck />
              {i!.event ? 'Appointment' : 'Work'}
            </h3>
            <div className="timeOptions">
              {(alarm.kind === 'session' || routine) && p && (
                <button
                  type="button"
                  className="border"
                  disabled={locked}
                  onClick={() => finish(alarm, { described: work })}
                >
                  <span>{routine ? 'Complete Day entry' : 'Finish session'}</span>
                  <small>{routine || p.repeat ? 'Only this one · Task stays open' : 'Task stays open'}</small>
                </button>
              )}
              {!i!.event && !routine && (
                <button
                  type="button"
                  className="border"
                  disabled={locked}
                  onClick={() => finish(alarm, { whole: true, described: work })}
                >
                  <span>Complete task</span>
                  <small>
                    {nextDue !== null
                      ? 'For ' + dateLabel(i!.due!) + ' · Next due ' + dateLabel(nextDue)
                      : i!.plans.some((x) => !x.finished && (x.id !== alarm.plan_id || x.repeat)) &&
                        'Also stops its other reminders'}
                  </small>
                </button>
              )}
              <button type="button" className="border" disabled={locked} onClick={() => reschedule(alarm)}>
                <span>{alarm.kind === 'due' ? 'Plan time for this…' : 'Reschedule…'}</span>
                <small>{i!.due !== null && 'Deadline stays ' + dateLabel(i!.due)}</small>
              </button>
              <button
                type="button"
                className="border"
                disabled={locked}
                onClick={async () => {
                  setSaving(true)
                  const saved = await actOnAlarm(alarm)
                  setSaving(false)
                  if (saved) dismissed()
                }}
              >
                <span>Dismiss reminder</span>
                <small>Nothing else changes</small>
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
