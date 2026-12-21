import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { X, AlarmClock } from 'lucide-react'
import App from './planner'
import { Confirm } from './app/ui'
import { Pairing } from './access'
import { start, useStore, dismissError, actOnAlarm } from './store'
import './service.css'

type Schedule = NonNullable<ReturnType<typeof useStore>['alarms']>
type Alarm = Schedule['alarms'][number]
function openItem(id: string) {
  window.dispatchEvent(new CustomEvent('planner:open', { detail: id }))
}
// A reload, event stream update or second tab can see the same 30-day
// schedule. Keep just trigger keys for the short delivery grace period.
// Match Android's grace period on a delayed wakeup. A paused client
// independently excludes every trigger that preceded resumption.
const lateWindow = 30 * 60 * 1000
const seen = new Map<string, number>()
function firstDelivery(a: Alarm, now: number) {
  const key = a.id + '@' + a.at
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
function Alerts() {
  const { alarms, settings } = useStore()
  const paused = useRef(false)
  const earliest = useRef(0)
  const [visible, show] = useState<Alarm[]>([])
  useEffect(() => {
    const item = new URL(location.href).searchParams.get('item')
    if (item) {
      openItem(item)
      history.replaceState(history.state, '', location.pathname + location.hash)
    }
  }, [])
  useEffect(() => {
    if (!alarms) return
    if (!alarms.enabled || settings.enabled === false) {
      paused.current = true
      show([])
      return
    }
    // A remote Snooze keeps its trigger ID but moves the effective instant.
    show((active) => active.flatMap((a) => alarms.alarms.find((b) => a.id === b.id && a.at === b.at) ?? []))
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
  }, [alarms, settings.enabled])
  if (!visible.length) return null
  return (
    <aside className="plannerAlerts" aria-label="Reminders due" aria-live="polite">
      {visible.map((a) => (
        <article key={a.id}>
          <AlarmClock size={18} />
          <div>
            <strong>{a.title}</strong>
            <p>{a.body}</p>
            <div className="actions">
              <button
                onClick={() => {
                  openItem(a.item_id)
                  show((items) => items.filter((i) => i.id !== a.id || i.at !== a.at))
                }}
              >
                Open
              </button>
              <button
                onClick={async () => {
                  if (await actOnAlarm(a, 10)) show((items) => items.filter((i) => i.id !== a.id || i.at !== a.at))
                }}
              >
                Snooze 10 min
              </button>
              <button
                onClick={async () => {
                  if (await actOnAlarm(a)) show((items) => items.filter((i) => i.id !== a.id || i.at !== a.at))
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        </article>
      ))}
    </aside>
  )
}
function Bootstrap() {
  const { status, fault, offline, deadline } = useStore()
  useEffect(() => {
    void start()
  }, [])
  if (status === 'loading')
    return (
      <div role="status" className="serviceStatus">
        Opening Planner…
      </div>
    )
  if (status === 'unpaired' && window.PlannerAndroid)
    return (
      <div className="serviceStatus">
        <strong>This phone is no longer paired</strong>
        <a href="/android/settings">Open connection settings</a>
      </div>
    )
  if (status === 'unpaired') return <Pairing onPaired={start} />
  if (status === 'error')
    return (
      <div className="serviceStatus" role="alert">
        {fault?.message}
        <button onClick={start}>Retry</button>
      </div>
    )
  const target = document.querySelectorAll('dialog[open]')
  return (
    <>
      <App />
      <Alerts />
      {deadline && (
        <Confirm
          title="Work past the deadline"
          body={deadline.message}
          action="Schedule anyway"
          onAccept={() => deadline.decide(true)}
          close={() => deadline.decide(false)}
        />
      )}
      {(fault || offline) &&
        createPortal(
          <div className="plannerFault" role="alert">
            <span>{fault?.message ?? 'Reconnecting to Planner…'}</span>
            {fault?.retry && <button onClick={fault.retry}>Retry</button>}
            {fault && (
              <button aria-label="Dismiss error" onClick={dismissError}>
                <X size={16} />
              </button>
            )}
          </div>,
          target[target.length - 1] ?? document.body,
        )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<Bootstrap />)
