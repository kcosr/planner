import { useEffect, useState } from 'react'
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
function Alerts() {
  const { alarms, settings } = useStore()
  const [visible, show] = useState<Alarm[]>([])
  useEffect(() => {
    const item = new URL(location.href).searchParams.get('item')
    if (item) {
      openItem(item)
      history.replaceState(history.state, '', location.pathname + location.hash)
    }
  }, [])
  useEffect(() => {
    if (!alarms?.enabled || settings.enabled === false) {
      show([])
      return
    }
    let timer: number
    const queue = alarms.alarms.slice()
    const nativeResume = () => {
      if (!window.PlannerAndroid || document.hidden) return
      const now = Date.now()
      while (queue.length && queue[0].at <= now) queue.shift()
    }
    document.addEventListener('visibilitychange', nativeResume)
    window.addEventListener('pageshow', nativeResume)
    function next() {
      const now = Date.now()
      const firing: Alarm[] = []
      while (queue.length && queue[0].at <= now) {
        const alert = queue.shift()!
        if ((!window.PlannerAndroid || !document.hidden) && alert.at >= now - 60000) firing.push(alert)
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
                  show((items) => items.filter((i) => i !== a))
                }}
              >
                Open
              </button>
              <button
                onClick={async () => {
                  if (await actOnAlarm(a.id, 10, a.revision)) show((items) => items.filter((i) => i !== a))
                }}
              >
                Snooze 10 min
              </button>
              <button
                onClick={async () => {
                  if (await actOnAlarm(a.id, undefined, a.revision)) show((items) => items.filter((i) => i !== a))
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
