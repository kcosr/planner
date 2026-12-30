import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { DialogNotice } from './app/ui'
import { firstDate, fromISO, lastDate, monday, today, type View } from './calendar'
import { customView, type RawFilter } from './records'
import type { Route } from './navigation'
import type { TaskFilter } from './organizer'
import type { Section } from './planning'
import { displayAction, onDisplay, type Snapshot } from './store'
import { customLabel, excludesTag, viewLists } from './viewRules'
import './display.css'

export type DisplayTarget = {
  seq: number
  screen: 'lists' | 'day' | 'calendar' | 'task' | 'checklist'
  focus?: boolean
  view_id?: string
  filter?: RawFilter
  list_id?: string
  tag_id?: string
  query?: string
  status?: 'open' | 'completed' | 'all'
  date?: string
  has_time_slot?: boolean
  mode?: 'day' | 'week'
  task_id?: string
  section?: Section['kind']
}

// Resolve IDs against this window's current copy. A deleted or excluded
// filter must never silently turn a narrow request into Everything.
export function displayPlace(
  target: DisplayTarget,
  current: Route,
  catalog: Pick<Snapshot, 'lists' | 'tags'>,
  views: View[],
  mobile: boolean,
) {
  const viewId = target.view_id ?? 'Everything'
  const scope = target.filter ? customView(target.filter, catalog) : views.find((v) => (v.id ?? v.name) === viewId)
  if (!scope) return
  if (scope.hasTimeSlot != null && target.has_time_slot != null && scope.hasTimeSlot !== target.has_time_slot)
    return
  const listFilter = target.list_id ?? 'All tasks'
  if (target.list_id && target.list_id !== 'Unscheduled') {
    const list = catalog.lists.find((l) => l.id === listFilter)
    if (!list || !viewLists(scope, [list.name]).length) return
  }
  const tag = catalog.tags.find((t) => t.id === target.tag_id)?.name ?? ''
  if (target.tag_id && (!tag || excludesTag(scope, tag))) return
  const filter: TaskFilter = {
    query: target.query ?? '',
    status: target.status === 'completed' ? 'Done' : target.status === 'all' ? 'All' : 'Open',
  }
  const route: Route = {
    ...current,
    viewId,
    focus: target.focus === true,
    custom: target.filter,
    listFilter,
    tag,
    dayFilter: { ...current.dayFilter, hasTimeSlot: undefined },
  }
  if (target.screen === 'lists') route.main = 'Lists'
  else {
    const day = target.date ? fromISO(target.date) : today
    if (!(day >= firstDate && day <= lastDate)) return
    const date = day === today ? null : day
    if (target.screen === 'day') {
      route.main = 'Day'
      route.dayFilter = { ...filter, hasTimeSlot: scope.hasTimeSlot == null ? target.has_time_slot : undefined }
      route.agendaDate = date
    } else if (target.screen === 'calendar') {
      route.main = 'Calendar'
      route.calendarDate = date
      const range = mobile ? 'phoneMode' : 'mode'
      if (target.mode) route[range] = target.mode === 'day' ? 'Day' : 'Week'
      else if (route[range] === '5 days' && day - monday(day) > 4) route[range] = 'Week'
    } else return
  }
  return { route, filter }
}

type Request = { id: string; expires: number }
type Offer = { request: Request; target: DisplayTarget; opening?: boolean; hint?: string }
export const slotLabel = (timed: boolean) => (timed ? 'Scheduled' : 'No time')
const screens = { lists: 'Lists', day: 'Day', calendar: 'Calendar', task: 'Task details', checklist: 'Checklist' }

function report(id: string, action: 'opened' | 'dismiss' | 'unavailable') {
  // Receipts are best effort. Never enqueue them in the plan's offline edits.
  void displayAction(id, action).catch(() => {})
}

export function DisplayRequests({
  catalog,
  busy,
  drawerOpen,
  visit,
  open,
  notify,
}: {
  catalog: Pick<Snapshot, 'lists' | 'tags'>
  busy: boolean
  drawerOpen: boolean
  visit: RefObject<number>
  open: (target: DisplayTarget) => boolean
  notify: (text: string) => void
}) {
  const [offer, setOffer] = useState<Offer>()
  const active = useRef<Request>(undefined)
  const activity = useRef(0)
  const timeout = useRef<number>(undefined)
  const latest = useRef({ busy, drawerOpen, open })
  useLayoutEffect(() => {
    latest.current = { busy, drawerOpen, open }
  })
  function clear() {
    clearTimeout(timeout.current)
    active.current = undefined
    setOffer(undefined)
  }
  function blocked(explicit: boolean) {
    if (document.querySelector('dialog')) return 'Finish the current dialog first.'
    if (document.querySelector<HTMLInputElement>('.entryInput input')?.value)
      return 'Add or clear the new task first.'
    // Offer while browsing the sidebar. An explicit Open may dismiss it.
    if (
      (!explicit && latest.current.drawerOpen) ||
      latest.current.busy ||
      document.querySelector('.dragGhost, [data-native-drag], .workspace :active')
    )
      return 'Finish the current action first.'
    if (!explicit && document.activeElement?.matches('input, textarea, select, .pickerTrigger, [contenteditable]'))
      return 'Finish editing first.'
  }
  async function requestDisplay(request: Request, action: 'open' | 'offer', explicit = false) {
    const before = visit.current
    const idle = activity.current
    const { id } = request
    const result = await displayAction(id, action).catch(() => null)
    if (active.current !== request || document.hidden || Date.now() >= request.expires) return
    const target = result?.target
    if (!target) {
      clear()
      if (explicit) notify('This display request is no longer available.')
      if (result) report(id, 'unavailable')
      return
    }
    if (action === 'offer') {
      setOffer({ request, target })
      return
    }
    // The owner may have opened a dialog, started typing or moved to
    // another screen while Planner refreshed and rechecked permission.
    if (idle !== activity.current || before !== visit.current || blocked(explicit)) {
      void requestDisplay(request, 'offer')
      return
    }
    let opened = false
    flushSync(() => {
      clear()
      opened = latest.current.open(target)
      if (!opened) notify('The requested task or view is no longer available.')
    })
    report(id, opened ? 'opened' : 'unavailable')
  }
  useLayoutEffect(() => {
    const stop = onDisplay((id) => {
      if (id === null) return clear()
      if (document.hidden || active.current?.id === id) return
      clear()
      const request = { id, expires: Date.now() + 60000 }
      active.current = request
      timeout.current = window.setTimeout(clear, 60000)
      void requestDisplay(request, blocked(false) ? 'offer' : 'open')
    })
    const suspend = () => {
      if (document.hidden) clear()
    }
    // A filter edit or pointer gesture can start and finish entirely
    // between the two checks, without changing the navigation state.
    const working = (e: Event) => {
      if (!active.current || (e.target instanceof Element && e.target.closest('.displayRequest'))) return
      activity.current++
      // Keep the layout stable until the pointer has completed its click.
      if (e.type !== 'pointerdown')
        setOffer((current) => (current?.hint ? { ...current, hint: undefined } : current))
    }
    const gestures = ['pointerdown', 'click', 'keydown', 'input']
    for (const event of gestures) document.addEventListener(event, working, true)
    document.addEventListener('visibilitychange', suspend)
    window.addEventListener('pagehide', clear)
    return () => {
      stop()
      clearTimeout(timeout.current)
      active.current = undefined
      for (const event of gestures) document.removeEventListener(event, working, true)
      document.removeEventListener('visibilitychange', suspend)
      window.removeEventListener('pagehide', clear)
    }
  }, [])

  if (!offer) return null
  const preview = offer.target.filter && customView(offer.target.filter, catalog)
  function accept(current: Offer) {
    if (current.request !== active.current) return
    const hint = blocked(true)
    if (hint) return setOffer({ ...current, hint })
    setOffer({ ...current, hint: undefined, opening: true })
    void requestDisplay(current.request, 'open', true)
  }
  return (
    <DialogNotice header>
      <section
        aria-label="Show on my device"
        aria-live="polite"
        className="displayRequest"
        onMouseDown={(e) => e.preventDefault()}
      >
        <span>
          Agent request · {screens[offer.target.screen]}
          {offer.target.has_time_slot !== undefined && ' · ' + slotLabel(offer.target.has_time_slot)}
          {offer.target.focus && ' · Focus'}
          {offer.target.filter && <small>{preview ? customLabel(preview) : 'Custom filter'}</small>}
          {offer.hint && <small>{offer.hint}</small>}
        </span>
        <button type="button" className="primary" disabled={offer.opening} onClick={() => accept(offer)}>
          Open
        </button>
        <button
          type="button"
          onClick={() => {
            if (offer.request !== active.current) return
            clear()
            report(offer.request.id, 'dismiss')
          }}
        >
          Dismiss
        </button>
      </section>
    </DialogNotice>
  )
}
