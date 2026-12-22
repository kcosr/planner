import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { X } from 'lucide-react'
import App from './planner'
import { PlannerUpdated } from './feed'
import { bundled } from './offline'
import { PhoneSettings } from './SyncButton'
import { Confirm } from './app/ui'
import { Pairing } from './access'
import { start, useStore, dismissError } from './store'
import './service.css'

function Bootstrap() {
  const { status, fault: serviceFault, alarmFault, offline, deadline, updated } = useStore()
  const fault = serviceFault ?? alarmFault
  const reload = updated && (
    <>
      <span>{new PlannerUpdated().message}</span>
      <button className="retry" onClick={() => location.reload()}>
        Reload
      </button>
    </>
  )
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
        {bundled ? (
          <PhoneSettings label="Open phone settings" />
        ) : (
          <a href="/android/settings">Open connection settings</a>
        )}
      </div>
    )
  if (status === 'unpaired') return <Pairing onPaired={start} />
  if (status === 'error')
    return (
      <div className="serviceStatus" role="alert">
        {reload || (
          <>
            {fault?.message}
            <button onClick={start}>Retry</button>
          </>
        )}
        {bundled && <PhoneSettings label="Open phone settings" />}
      </div>
    )
  const dialogs = document.querySelectorAll('dialog[open]')
  const target = dialogs[dialogs.length - 1]
  const notice = (updated || fault || offline) && (
    <div className="plannerFault" role="alert">
      {reload || (
        <>
          <span>
            {fault?.message ?? (bundled ? 'Checking changes saved on this phone…' : 'Reconnecting to Planner…')}
          </span>
          {fault?.retry && (
            <button className="retry" onClick={fault.retry}>
              Retry
            </button>
          )}
          {fault && (
            <button aria-label="Dismiss error" onClick={dismissError}>
              <X size={16} />
            </button>
          )}
        </>
      )}
    </div>
  )
  return (
    <>
      <App notice={notice && target ? createPortal(notice, target) : notice} />
      {deadline && (
        <Confirm
          title="Work past the deadline"
          body={deadline.message}
          action="Schedule anyway"
          onAccept={() => deadline.decide(true)}
          close={() => deadline.decide(false)}
        />
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<Bootstrap />)
