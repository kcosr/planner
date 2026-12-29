import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { firstDate, lastDate, uid } from './calendar'
import { shortcuts } from './catalogNames'
import { openTasks, type DayFilter, type Destination, type Organize, type TaskFilter } from './organizer'
import type { RawFilter, Snapshot } from './records'

export type Mode = 'Day' | '5 days' | 'Week'
export type Route = {
  main: Destination
  listFilter: string
  tag: string
  viewId: string
  focus: boolean
  custom?: RawFilter
  dayFilter: DayFilter
  agendaDate: number | null
  calendarDate: number | null
  mode: Mode
  phoneMode: Mode
}
type Catalog = Pick<Snapshot, 'device_id' | 'lists' | 'tags'>
type ListState = Organize['listState']['current']
const emptyList = (): ListState => ({ key: '', query: '', status: 'Open', top: 0, task: '' })
// The shared browser profile only remembers identifiers and view choices.
// Each history entry owns its own filter text, focused row and scroll offsets.
type Saved = Omit<Route, 'dayFilter' | 'custom'> & { device: string; pinned: boolean }
type WindowFilters = { list: ListState; dayFilter: DayFilter }
type Scroll = Record<string, [number, number]>
// An explicit display starts a new group of ordinary visits. Only crossing
// that boundary restores the saved view as well as the list and filters.
type Entry = WindowFilters & {
  custom?: RawFilter
  id: string
  saved: Saved
  depth: number
  group?: string
  scroll?: Scroll
}
type TabScroll = Partial<Record<Destination, Scroll>>
type Details = WindowFilters & { id: string; scroll: Scroll; tabs?: TabScroll }
const key = 'planner-place'
function savedPlace(c: Catalog, r: Route, pinned: boolean): Saved {
  return {
    device: c.device_id,
    main: r.main,
    pinned,
    listFilter: r.listFilter,
    tag: c.tags.find((x) => x.name === r.tag)?.id ?? '',
    focus: r.focus,
    viewId: r.custom ? 'Everything' : r.viewId,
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
  const listFilter = saved?.listFilter ?? 'All tasks'
  const name = listName(c, listFilter)
  const tag = c.tags.find((x) => x.id === saved?.tag)?.name ?? ''
  const main = saved?.main
  const route: Route = {
    main: main === 'Day' || main === 'Calendar' ? main : 'Lists',
    listFilter: name ? listFilter : 'All tasks',
    tag,
    dayFilter: details?.dayFilter ?? entry?.dayFilter ?? openTasks,
    focus: saved?.focus === true,
    viewId: saved?.viewId ?? 'Everything',
    custom: entry?.custom,
    agendaDate: date(saved?.agendaDate),
    calendarDate: date(saved?.calendarDate),
    mode: saved?.mode === 'Day' || saved?.mode === '5 days' ? saved.mode : 'Week',
    phoneMode: saved?.phoneMode === 'Week' ? 'Week' : 'Day',
  }
  const prior = details?.list ?? entry?.list
  const list: ListState =
    prior && saved?.listFilter && name && (!saved.tag || tag)
      ? { ...prior, key: JSON.stringify([listFilter, saved.tag]) }
      : emptyList()
  return {
    route,
    list,
    depth: entry?.depth ?? 0,
    group: entry?.group,
    pinned: saved?.pinned !== false,
    scroll: details?.scroll ?? entry?.scroll,
    tabs: details?.tabs,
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
  if (r.main === 'Lists') return JSON.stringify([r.main, r.listFilter, r.tag])
  if (r.main === 'Day') return JSON.stringify([r.main, r.agendaDate])
  return JSON.stringify([r.main, r.calendarDate, r.mode, r.phoneMode])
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
  sidebar: 'overlay' | 'pinned' | null,
  toggleSidebar: () => void,
  endMode: (() => void) | undefined,
  restore: (r: Route, restoreView: boolean) => void,
) {
  const previous = useRef<Entry | null>(null)
  const returning = useRef(false)
  const [group, setGroup] = useState(start.group)
  const departing = useRef<{ list: ListState; scroll: Scroll }>(undefined)
  const android = !!window.PlannerAndroid
  const tabs = useRef<TabScroll>(start.tabs ?? {})
  const pendingScroll = useRef(start.scroll)
  // TaskLists updates its ref when it mounts. Capture the outgoing view before that happens.
  const departingList = { ...list.current }
  useLayoutEffect(() => {
    const prior = previous.current
    const outgoing = departing.current
    departing.current = undefined
    const saved = savedPlace(catalog, route, pinned)
    // A list switch from Day or Calendar happens while TaskLists is unmounted.
    // Don't attach the previous list's text or scroll to the new list on reload.
    if (
      prior &&
      !returning.current &&
      route.main !== 'Lists' &&
      (prior.saved.listFilter !== saved.listFilter || prior.saved.tag !== saved.tag)
    )
      list.current = emptyList()
    // Don't add a visit for an automatic fallback or a tag cleared by a view
    // change. An explicit search jump may change both the list and the view.
    const fallback =
      prior &&
      prior.saved.main === 'Lists' &&
      saved.main === 'Lists' &&
      ((saved.listFilter === 'All tasks' &&
        !shortcuts.includes(prior.saved.listFilter) &&
        !eligible.includes(prior.saved.listFilter)) ||
        ((saved.viewId !== prior.saved.viewId || route.custom !== prior.custom) &&
          saved.listFilter === prior.saved.listFilter &&
          !saved.tag))
    const newGroup = prior?.group !== group
    const change = prior && !returning.current && (newGroup || (!fallback && place(prior.saved) !== place(saved)))
    const changed =
      newGroup || !prior || prior.custom !== route.custom || JSON.stringify(saved) !== JSON.stringify(prior.saved)
    const depth = android
      ? 0
      : returning.current
        ? (history.state?.depth ?? 0)
        : (prior?.depth ?? start.depth) + (change ? 1 : 0)
    const current: Entry = {
      id: changed || returning.current ? uid() : prior.id,
      saved,
      custom: route.custom,
      list: { ...list.current },
      dayFilter: route.dayFilter,
      depth,
      group,
    }
    if (change && !android) {
      history.replaceState({ ...prior, list: departingList, ...outgoing }, '')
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
    // At pagehide the browser has already picked the next history entry.
    // Keep the final scroll and filter in this tab, tied to this exact visit.
    function remember() {
      const details: Details = {
        id: current.id,
        list: list.current,
        dayFilter: current.dayFilter,
        scroll: scrollPositions(),
        tabs: android ? tabs.current : undefined,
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
      } else if (endMode) endMode()
      else if (sidebar) {
        if (android) {
          // Android can background this WebView as soon as we return false.
          if (sidebar === 'overlay') flushSync(toggleSidebar)
          return false
        }
        if (depth === 0) return false
        toggleSidebar()
      } else if (depth > 0) history.back()
      else toggleSidebar()
      return true
    }
    function pop(e: PopStateEvent) {
      const snapshot = e.state as Entry | null
      if (snapshot?.saved?.device !== catalog.device_id) return
      if (document.querySelector('dialog[open]') || sidebar || endMode) {
        // Preserve the current destination while dismissing the top layer.
        history.pushState(current, '')
        back()
        return
      }
      returning.current = true
      const restored = resume(catalog, snapshot.saved, snapshot)
      list.current = restored.list
      setGroup(restored.group)
      pendingScroll.current = restored.scroll
      restore(restored.route, restored.group !== group)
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

  // Android tabs are peers. Capture the outgoing panes before they unmount,
  // and only restore them on a tab switch, never over an explicit jump.
  function rememberScroll(dest: Destination, tab: boolean) {
    if (!android || dest === route.main) return
    tabs.current[route.main] = scrollPositions()
    pendingScroll.current = tab ? tabs.current[dest] : undefined
  }

  function display(next: Route, filter: TaskFilter) {
    // Preserve the outgoing list before seeding a fresh visit, even when
    // the request only changes the filters of the already visible list.
    if (!android) departing.current = { list: { ...list.current }, scroll: scrollPositions() }
    rememberScroll(next.main, false)
    if (next.main === 'Lists') {
      const tag = catalog.tags.find((t) => t.name === next.tag)?.id ?? ''
      list.current = { ...emptyList(), ...filter, key: JSON.stringify([next.listFilter, tag]) }
    }
    setGroup(uid())
    restore(next, true)
  }
  return { rememberScroll, display, group }
}
