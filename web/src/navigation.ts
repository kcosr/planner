import { useLayoutEffect, useRef } from 'react'
import { firstDate, lastDate, uid } from './calendar'
import { shortcuts } from './catalogNames'
import { openTasks, type Destination, type Organize, type TaskFilter } from './organizer'
import type { Snapshot } from './records'

export type Mode = 'Day' | '5 days' | 'Week'
type Route = {
  main: Destination
  selected: string
  tag: string
  highlight: string
  viewId: string
  planListId: string
  dayFilter: TaskFilter
  agendaDate: number | null
  calendarDate: number | null
  mode: Mode
  phoneMode: Mode
}
type Catalog = Pick<Snapshot, 'device_id' | 'lists' | 'tags'>
type ListState = Organize['listState']['current']
// The shared browser profile only remembers identifiers and view choices.
// Each history entry owns its own filter text, focused row and scroll offsets.
type Saved = Omit<Route, 'highlight' | 'dayFilter'> & { device: string; pinned: boolean }
type WindowFilters = { list: ListState; dayFilter: TaskFilter }
type Scroll = Record<string, [number, number]>
type Visit =
  | { main: 'Lists'; scope: string; tag: string; list: ListState }
  | { main: 'Day'; date: number | null; filter: TaskFilter; scroll: Scroll }
  | { main: 'Calendar'; date: number | null; mode: Mode; phoneMode: Mode; scroll: Scroll }
type Entry = WindowFilters & { id: string; saved: Saved; depth: number; highlight: string; recent?: Visit[] }
type Details = WindowFilters & { id: string; scroll: Scroll }
const key = 'planner-place'
function savedPlace(c: Catalog, r: Route, pinned: boolean): Saved {
  return {
    device: c.device_id,
    main: r.main,
    pinned,
    selected: r.selected,
    tag: c.tags.find((x) => x.name === r.tag)?.id ?? '',
    viewId: r.viewId,
    planListId: r.planListId,
    agendaDate: r.agendaDate,
    calendarDate: r.calendarDate,
    mode: r.mode,
    phoneMode: r.phoneMode,
  }
}

function readPlace(c: Catalog) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (stored?.device === c.device_id) return stored as Saved
  } catch {
    // A blocked or corrupt browser store must not prevent opening Planner.
  }
}

function date(value: number | null | undefined) {
  return value != null && Number.isInteger(value) && value >= firstDate && value <= lastDate ? value : null
}

export function listName(c: Catalog, id: string) {
  if (shortcuts.includes(id)) return id
  return c.lists.find((x) => x.id === id)?.name
}

function resume(c: Catalog, saved?: Saved, entry?: Entry, details?: Details) {
  const selected = saved?.selected ?? c.lists[0]?.id
  const name = listName(c, selected)
  const tag = c.tags.find((x) => x.id === saved?.tag)?.name ?? ''
  const main = saved?.main
  const route: Route = {
    main: main === 'Day' || main === 'Calendar' ? main : 'Lists',
    selected: name ? selected : 'All tasks',
    tag,
    highlight: entry?.highlight ?? '',
    planListId: saved?.planListId ?? '',
    dayFilter: details?.dayFilter ?? entry?.dayFilter ?? openTasks,
    viewId: saved?.viewId ?? 'Everything',
    agendaDate: date(saved?.agendaDate),
    calendarDate: date(saved?.calendarDate),
    mode: saved?.mode === 'Day' || saved?.mode === '5 days' ? saved.mode : 'Week',
    phoneMode: saved?.phoneMode === 'Week' ? 'Week' : 'Day',
  }
  const prior = details?.list ?? entry?.list
  const list: ListState =
    prior && name && (!saved?.tag || tag)
      ? { ...prior, key: JSON.stringify([name, tag]) }
      : { key: '', query: '', status: 'Open', top: 0, task: '' }
  return {
    route,
    list,
    depth: entry?.depth ?? 0,
    recent: entry?.recent ?? [],
    pinned: saved?.pinned !== false,
    scroll: details?.scroll,
  }
}

export function initialNavigation(c: Catalog) {
  const entry = history.state as Entry | null
  if (entry?.saved?.device === c.device_id && entry.saved.viewId) {
    let details: Details | undefined
    try {
      const last = JSON.parse(sessionStorage.getItem(key) ?? 'null')
      if (last?.id === entry.id) details = last
    } catch {
      // The history entry also works if session storage is disabled.
    }
    return resume(c, entry.saved, entry, details)
  }
  const start = resume(c, readPlace(c))
  if (location.hash === '#calendar') start.route.main = 'Calendar'
  if (location.hash === '#day') start.route.main = 'Day'
  return start
}

function place(r: Saved) {
  if (r.main === 'Lists') return JSON.stringify([r.main, r.selected, r.tag])
  if (r.main === 'Day') return JSON.stringify([r.main, r.agendaDate])
  return JSON.stringify([r.main, r.calendarDate, r.mode, r.phoneMode])
}

// The Android wrapper owns Back. Store just two earlier destinations beside the
// current one in this WebView's history entry, so reload keeps them in this window.
function leaving({ saved: r, dayFilter }: Entry, list: ListState, scroll: Scroll): Visit {
  const { main } = r
  if (main === 'Lists') return { main, scope: r.selected, tag: r.tag, list }
  if (main === 'Day') return { main, date: r.agendaDate, filter: dayFilter, scroll }
  return { main, date: r.calendarDate, mode: r.mode, phoneMode: r.phoneMode, scroll }
}

// Applying a saved view is independent of Back. Drop destinations that
// no longer exist or would lead to a list outside the current view.
function earlierVisits(current: Saved, visits: Visit[], eligible: string[]) {
  return visits
    .filter((v) => {
      if (v.main !== 'Lists') return v.main !== current.main
      return (
        (current.main !== 'Lists' || v.scope !== current.selected) &&
        (shortcuts.includes(v.scope) || eligible.includes(v.scope))
      )
    })
    .slice(0, 2)
}

const panes = () => document.querySelectorAll<HTMLElement>('main [data-remember-scroll]')
function scrollPositions(): Scroll {
  return Object.fromEntries(
    Array.from(panes(), (el) => [el.dataset.rememberScroll!, [el.scrollLeft, el.scrollTop]]),
  )
}

// Browser history holds only view state. Going Back never rolls back a data edit.
export function useNavigation(
  catalog: Catalog,
  start: ReturnType<typeof initialNavigation>,
  pinned: boolean,
  route: Route,
  eligible: string[],
  list: Organize['listState'],
  sidebar: boolean,
  toggleSidebar: () => void,
  restore: (r: Route) => void,
) {
  const previous = useRef<Entry | null>(null)
  const returning = useRef(false)
  const android = !!window.PlannerAndroid
  const recent = useRef(start.recent)
  const pendingScroll = useRef(start.scroll)
  const offsets = useRef<Scroll>({})
  // The outgoing Day and Calendar panes have unmounted by the time the next
  // layout runs. Track their offsets locally without writing history on scroll.
  useLayoutEffect(() => {
    if (!android) return
    function scrolled(e: Event) {
      const el = e.target
      if (el instanceof HTMLElement && el.dataset.rememberScroll)
        offsets.current[el.dataset.rememberScroll] = [el.scrollLeft, el.scrollTop]
    }
    document.addEventListener('scroll', scrolled, true)
    return () => document.removeEventListener('scroll', scrolled, true)
  }, [android])
  // TaskLists updates its ref when it mounts. Capture the outgoing view before that happens.
  const departingList = { ...list.current }
  useLayoutEffect(() => {
    const prior = previous.current
    const saved = savedPlace(catalog, route, pinned)
    // Don't add a visit for an automatic fallback or a tag cleared by a view
    // change. An explicit search jump may change both the list and the view.
    const fallback =
      prior &&
      prior.saved.main === 'Lists' &&
      saved.main === 'Lists' &&
      ((saved.selected === 'All tasks' &&
        !shortcuts.includes(prior.saved.selected) &&
        !eligible.includes(prior.saved.selected)) ||
        (saved.viewId !== prior.saved.viewId && saved.selected === prior.saved.selected && !saved.tag))
    const change = prior && !returning.current && !fallback && place(prior.saved) !== place(saved)
    const changed = !prior || JSON.stringify(saved) !== JSON.stringify(prior.saved)
    if (android) {
      const moved =
        change &&
        (prior.saved.main !== saved.main || (saved.main === 'Lists' && prior.saved.selected !== saved.selected))
      const visits = moved ? [leaving(prior, departingList, offsets.current), ...recent.current] : recent.current
      recent.current = earlierVisits(saved, visits, eligible)
    }
    const depth = android
      ? recent.current.length
      : returning.current
        ? (history.state?.depth ?? 0)
        : (prior?.depth ?? start.depth) + (change ? 1 : 0)
    const current: Entry = {
      id: changed || returning.current ? uid() : prior.id,
      saved,
      list: { ...list.current },
      dayFilter: route.dayFilter,
      depth,
      highlight: route.highlight,
      recent: android ? recent.current : undefined,
    }
    if (change && !android) {
      history.replaceState({ ...prior, list: departingList }, '')
      history.pushState(current, '')
    } else if (changed || returning.current || depth !== prior?.depth) history.replaceState(current, '')
    if (changed) {
      try {
        localStorage.setItem(key, JSON.stringify(saved))
      } catch {
        // Reload and Back still work with browser history alone.
      }
    }
    const scroll = pendingScroll.current
    if (scroll) {
      // A different day or layout should keep the calendar's own initial position.
      panes().forEach((el) => {
        const offset = scroll[el.dataset.rememberScroll!]
        if (offset) el.scrollTo(offset[0], offset[1])
      })
      pendingScroll.current = undefined
    }
    if (android && (changed || returning.current)) offsets.current = scrollPositions()
    // At pagehide the browser has already picked the next history entry.
    // Keep the final scroll and filter in this tab, tied to this exact visit.
    function remember() {
      const details: Details = {
        id: current.id,
        list: list.current,
        dayFilter: current.dayFilter,
        scroll: scrollPositions(),
      }
      try {
        sessionStorage.setItem(key, JSON.stringify(details))
      } catch {
        // The view itself is already in browser history.
      }
    }
    const suspend = () => {
      if (document.hidden) remember()
    }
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
      } else if (android && depth > 0) {
        if (returning.current) return true
        const [visit, ...rest] = recent.current
        recent.current = rest
        returning.current = true
        const main = visit.main
        if (visit.main === 'Lists') {
          const tag = catalog.tags.find((t) => t.id === visit.tag)?.name ?? ''
          list.current = { ...visit.list, key: JSON.stringify([listName(catalog, visit.scope), tag]) }
          restore({ ...route, main, selected: visit.scope, tag, highlight: '' })
        } else {
          pendingScroll.current = visit.scroll
          if (visit.main === 'Day') restore({ ...route, main, agendaDate: visit.date, dayFilter: visit.filter })
          else
            restore({
              ...route,
              main,
              calendarDate: visit.date,
              mode: visit.mode,
              phoneMode: visit.phoneMode,
            })
        }
      } else if (depth > 0) history.back()
      else toggleSidebar()
      return true
    }
    function pop(e: PopStateEvent) {
      const snapshot = e.state as Entry | null
      if (snapshot?.saved?.device !== catalog.device_id) return
      if (document.querySelector('dialog[open]') || sidebar) {
        // Preserve the current destination while dismissing the top layer.
        history.pushState(current, '')
        back()
        return
      }
      returning.current = true
      const restored = resume(catalog, snapshot.saved, snapshot)
      list.current = restored.list
      restore(restored.route)
    }
    window.plannerBack = back
    if (!android) window.addEventListener('popstate', pop)
    window.addEventListener('pagehide', remember)
    document.addEventListener('visibilitychange', suspend)
    return () => {
      if (window.plannerBack === back) delete window.plannerBack
      window.removeEventListener('popstate', pop)
      window.removeEventListener('pagehide', remember)
      document.removeEventListener('visibilitychange', suspend)
    }
  })
}
