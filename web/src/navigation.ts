import { useLayoutEffect, useRef } from 'react'
import type { Destination, Organize } from './organizer'

type Mode = 'Day' | '5 days' | 'Week'
type Route = {
  main: Destination
  selected: string
  tag: string
  highlight: string
  view: string
  dayView: string
  agendaDate: number | null
  day: number
  mode: Mode
  phoneMode: Mode
}
type Snapshot = { route: Route; list: Organize['listState']['current']; depth: number }
function place(r: Route) {
  if (r.main === 'Lists') return JSON.stringify([r.main, r.selected, r.tag])
  if (r.main === 'Day') return JSON.stringify([r.main, r.dayView, r.agendaDate])
  return JSON.stringify([r.main, r.view, r.day, r.mode, r.phoneMode])
}

// Browser history holds only view state. Going Back never rolls back a data edit.
export function useNavigation(
  route: Route,
  list: Organize['listState'],
  sidebar: boolean,
  toggleSidebar: () => void,
  restore: (r: Route) => void,
) {
  const previous = useRef<Snapshot | null>(null)
  const returning = useRef(false)
  // TaskLists updates its ref when it mounts. Capture the outgoing view before that happens.
  const departingList = { ...list.current }
  useLayoutEffect(() => {
    const prior = previous.current
    const change = prior && place(prior.route) !== place(route) && !returning.current
    const depth = returning.current ? (history.state?.depth ?? 0) : (prior?.depth ?? 0) + (change ? 1 : 0)
    const current = { route, list: { ...list.current }, depth }
    if (change) {
      history.replaceState({ ...prior, list: departingList }, '')
      history.pushState(current, '')
    } else if (!prior || returning.current) history.replaceState(current, '')
    previous.current = current
    returning.current = false
    function back() {
      const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]')
      const modal = dialogs.item(dialogs.length - 1)
      if (modal) {
        modal.dispatchEvent(new Event('cancel', { cancelable: true }))
      } else if (sidebar) {
        // The first Back at the root exposes navigation. A second Back hands
        // control to Android, which can leave the app normally.
        if (depth === 0) return false
        toggleSidebar()
      } else if (depth > 0) history.back()
      else toggleSidebar()
      return true
    }
    function pop(e: PopStateEvent) {
      const snapshot = e.state as Snapshot | null
      if (!snapshot?.route) return
      if (document.querySelector('dialog[open]') || sidebar) {
        // Preserve the current destination while dismissing the top layer.
        history.pushState(current, '')
        back()
        return
      }
      returning.current = true
      list.current = { ...snapshot.list }
      restore(snapshot.route)
    }
    window.plannerBack = back
    window.addEventListener('popstate', pop)
    return () => {
      if (window.plannerBack === back) delete window.plannerBack
      window.removeEventListener('popstate', pop)
    }
  })
}
