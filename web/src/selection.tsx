import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Check, CheckCheck, CheckCircle2, FolderInput, Hash, Sun, Undo2, X } from 'lucide-react'
import { IconButton } from './app/ui'
import { useAttempt } from './attempt'
import { finishTasks, selectionStatus } from './bulk'
import { iso, type Item } from './calendar'
import { shareSelection, useFormDraft, useLibrary } from './store'
import {
  CompleteTasks,
  completionMessage,
  MoveTasks,
  PlanTasks,
  TagTasks,
  version,
  type SaveGroup,
} from './taskReview'
import './selection.css'

type Panel = 'day' | 'move' | 'tags' | 'complete' | 'reopen'
type State = { scope: string; ids: ReadonlySet<string>; anchor?: string; panel?: Panel }
export type Selection = {
  active: boolean
  ids: ReadonlySet<string>
  anchor?: string
  panel?: Panel
  show: (panel?: Panel) => void
  start: (id: string) => void
  toggle: (id: string) => void
  choose: (ids: string[], anchor?: string) => void
  clear: () => void
}
const none: ReadonlySet<string> = new Set()

/** A selection belongs to one list or date and ends when that view changes. */
export function useSelection(scope: string): Selection {
  const [state, set] = useState<State | null>(null)
  const current = state?.scope === scope ? state : null
  useEffect(() => set((s) => (s?.scope === scope ? s : null)), [scope])
  function update(change: (s: State) => State) {
    set((s) => change(s?.scope === scope ? s : { scope, ids: none }))
  }
  return {
    active: !!current,
    ids: current?.ids ?? none,
    anchor: current?.anchor,
    panel: current?.panel,
    // A save that fails after the view changed must not open a panel elsewhere.
    show: (panel) => set((s) => (s?.scope === scope ? { ...s, panel } : s)),
    start: (id) => update((s) => ({ ...s, ids: new Set([...s.ids, id]), anchor: id })),
    toggle: (id) =>
      update((s) => {
        const ids = new Set(s.ids)
        if (!ids.delete(id)) ids.add(id)
        return { ...s, ids, anchor: id }
      }),
    choose: (ids, anchor) => update((s) => ({ ...s, ids: new Set(ids), anchor: anchor ?? s.anchor })),
    clear: () => set(null),
  }
}

const rowId = (target: EventTarget) => {
  const row = (target as Element).closest<HTMLElement>('[data-task], [data-day-entry]')
  return row?.dataset.task ?? row?.dataset.dayEntry
}
// Hold long enough to tell a selection from a tap, and stop on any scroll.
const hold = 450
const slop = 10

/** Pointer, touch and keyboard behavior shared by Lists and the Day list. */
export function useSelectable(
  region: RefObject<HTMLElement | null>,
  selection: Selection,
  rows: Item[],
  singleKeys: boolean,
) {
  const pressing = useRef<(() => void) | undefined>(undefined)
  const held = useRef(false)
  useEffect(() => () => pressing.current?.(), [])
  const find = (selector: string) => region.current?.querySelector<HTMLElement>(selector)
  const rowOf = (id: string) => `:is([data-task="${CSS.escape(id)}"], [data-day-entry="${CSS.escape(id)}"])`
  const focusTitle = (id?: string) =>
    (id
      ? find(rowOf(id) + ' .listTitle')
      : (find('.listTitle[tabindex="0"]') ??
        find('.listTitle') ??
        // The whole group left this list. A button keeps a phone keyboard closed.
        region.current?.closest('.pageBody')?.querySelector<HTMLElement>('.taskFilters [aria-pressed="true"]'))
    )?.focus({ preventScroll: !selection.active })
  const was = useRef(selection.active)
  useLayoutEffect(() => {
    if (was.current === selection.active) return
    was.current = selection.active
    // A menu or the action bar held focus. Continue from the same place in the list.
    const lost = [null, document.body].includes(document.activeElement as HTMLElement | null)
    if (lost && !held.current) focusTitle(selection.active ? selection.anchor : undefined)
    // The action bar takes space from the bottom of the list.
    if (selection.active && selection.anchor) find(rowOf(selection.anchor))?.scrollIntoView({ block: 'nearest' })
  }, [selection.active])

  function range(to: string, from = selection.anchor) {
    const ids = rows.map((i) => i.id)
    const [a, b] = [ids.indexOf(from ?? to), ids.indexOf(to)]
    if (a < 0) selection.choose([to], to)
    else selection.choose(ids.slice(Math.min(a, b), Math.max(a, b) + 1), from ?? to)
  }
  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      pressing.current?.()
      held.current = false
      const id = rowId(e.target)
      const control = (e.target as Element).closest('button, a, .reorder')
      if (!id || selection.active || !e.isPrimary || e.pointerType === 'mouse') return
      if (control && !control.matches('.listTitle')) return
      const { clientX: x, clientY: y } = e
      const listeners = new AbortController()
      const { signal } = listeners
      const stop = () => {
        clearTimeout(timer)
        listeners.abort()
        pressing.current = undefined
      }
      const timer = window.setTimeout(() => {
        stop()
        held.current = true
        selection.start(id)
      }, hold)
      window.addEventListener(
        'pointermove',
        (m) => {
          if (Math.hypot(m.clientX - x, m.clientY - y) > slop) stop()
        },
        { signal },
      )
      for (const type of ['pointerup', 'pointercancel', 'scroll', 'blur'])
        window.addEventListener(type, stop, { signal, capture: true })
      pressing.current = stop
    },
    onContextMenu(e: MouseEvent<HTMLElement>) {
      // Android reports a long press as a context menu request too.
      if ((held.current || pressing.current) && rowId(e.target)) e.preventDefault()
    },
    onClickCapture(e: MouseEvent<HTMLElement>) {
      const id = rowId(e.target)
      if (!id) return
      const modified = e.shiftKey || e.ctrlKey || e.metaKey
      const control = (e.target as Element).closest('button, a')
      if (held.current)
        held.current = false // The end of the press that started this selection.
      else if (!selection.active && (!modified || (control && !control.matches('.listTitle')))) return
      else if (e.shiftKey) {
        range(id)
        getSelection()?.removeAllRanges()
      } else selection.toggle(id)
      e.preventDefault()
      e.stopPropagation()
    },
    onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
      const id = rowId(e.target)
      if (!id || e.nativeEvent.isComposing) return
      const key = e.key.toLowerCase()
      const command = e.ctrlKey || e.metaKey
      const plain = !command && !e.altKey
      const single = singleKeys && plain && !e.shiftKey
      const chosen = rows.some((i) => selection.ids.has(i.id))
      const step = key === 'arrowup' ? -1 : key === 'arrowdown' ? 1 : 0
      const moves = !!step || key === 'home' || key === 'end'
      if (step && e.shiftKey && plain) {
        const next = rows[rows.findIndex((i) => i.id === id) + step]
        if (next) {
          range(next.id, selection.anchor ?? id)
          focusTitle(next.id)
        }
      } else if (single && key === 'x') {
        if (!e.repeat) selection.toggle(id)
      } else if (!selection.active) return
      else if (command && key === 'a') selection.choose(rows.map((i) => i.id))
      else if (plain && key === ' ') {
        if (!e.repeat) selection.toggle(id)
      } else if (single && key === 'm' && chosen) selection.show('move')
      else if (single && key === 't' && chosen) selection.show('day')
      else if (moves && plain) return
      else if (command || ['tab', 'escape', 'enter', '?', '/', 'g', 'n'].includes(key)) return
      else {
        // Shortcuts for one task do nothing while selecting. Alt with a movement
        // key reorders one task, and Alt+Home would otherwise leave Planner.
        if (moves) e.preventDefault()
        e.stopPropagation()
        return
      }
      e.preventDefault()
      e.stopPropagation()
    },
  }
}

export function SelectMark({ checked }: { checked: boolean }) {
  return (
    <span className="selectMark" data-checked={checked || undefined} aria-hidden="true">
      {checked && <Check />}
    </span>
  )
}

/** Actions for the visible selected tasks. It takes the place of the phone tabs. */
export function SelectionBar({
  selection,
  rows,
  items,
  day,
  zone,
  busy,
  save,
}: {
  selection: Selection
  rows: Item[]
  items: Item[]
  /** The date on screen in Day, where the selected entries can also move. */
  day?: number
  zone: string
  busy: boolean
  save: SaveGroup
}) {
  // A filter can hide part of the selection. Never act on a hidden task.
  const tasks = rows.filter((i) => selection.ids.has(i.id))
  const count = tasks.length
  const hidden = items.filter((i) => selection.ids.has(i.id)).length - count
  const { sequence } = useLibrary()
  useLayoutEffect(() => {
    shareSelection({
      tasks: tasks.map((i) => i.id),
      day: day === undefined ? undefined : iso(day),
      hidden_count: hidden,
      generation: sequence,
    })
  })
  useLayoutEffect(() => () => shareSelection(), [])
  const statuses = tasks.map((i) => selectionStatus(i, day))
  const reopen = count > 0 && statuses.every((s) => s.done)
  const review = statuses.some((s) => s.done === reopen && s.review)
  const all = count === rows.length
  const [conflicted, setConflicted] = useState(false)
  const attempt = useAttempt(selection.panel)
  // Retry belongs to this selection, even after closing the review.
  const { remember } = useFormDraft()
  const live = useRef<Selection | undefined>(undefined)
  useLayoutEffect(() => {
    live.current = selection
    return () => {
      live.current = undefined
    }
  })
  // A confirmed save ends this selection unless it changed or another review
  // was opened in the meantime.
  const saveSelected: SaveGroup = (message, options, sent) => {
    const { ids } = selection
    const current = () => live.current?.ids === ids && (!live.current.panel || sent.current())
    save(message, options, {
      ...sent,
      current,
      remember(retry) {
        remember(retry)
        if (!retry) sent.remember?.()
      },
    })
  }
  const close = () => {
    setConflicted(false)
    selection.show()
  }
  function finish() {
    const panel = reopen ? 'reopen' : 'complete'
    // A repeating deadline moves instead of closing the task. Show the dates first.
    if (review) return selection.show(panel)
    const changed = tasks.filter((_, n) => statuses[n].done === reopen)
    const options = {
      build: finishTasks(changed, !reopen, day),
      conflict: () => {
        setConflicted(true)
        selection.show(panel)
      },
    }
    const message = completionMessage(changed, !reopen, day)
    saveSelected(message, options, attempt(panel, day, changed.map(version)))
  }
  const action = (label: string, icon: ReactNode, run: () => void, dialog = true) => (
    <button type="button" disabled={!count || busy} aria-haspopup={dialog ? 'dialog' : undefined} onClick={run}>
      {icon}
      {label}
    </button>
  )
  const shared = { tasks, busy, close, save: saveSelected }
  return (
    <>
      <div className="selectionBar" role="toolbar" aria-label="Selected tasks">
        <div className="row selectionCount">
          <IconButton label="Stop selecting" onClick={selection.clear}>
            <X />
          </IconButton>
          <span role="status">
            <b>{count} selected</b>
            {hidden > 0 && <small>{hidden} not shown here</small>}
          </span>
          <button
            type="button"
            className="subtle"
            disabled={!rows.length}
            onClick={() => selection.choose(all ? [] : rows.map((i) => i.id))}
          >
            <CheckCheck />
            {all && count ? 'Clear all' : 'Select all'}
          </button>
        </div>
        <div className="selectionActions">
          {action('Add to day', <Sun />, () => selection.show('day'))}
          {action('Move', <FolderInput />, () => selection.show('move'))}
          {action('Tags', <Hash />, () => selection.show('tags'))}
          {action(reopen ? 'Reopen' : 'Complete', reopen ? <Undo2 /> : <CheckCircle2 />, finish, review)}
        </div>
      </div>
      {selection.panel === 'day' && <PlanTasks {...shared} day={day} zone={zone} />}
      {selection.panel === 'move' && <MoveTasks {...shared} />}
      {selection.panel === 'tags' && <TagTasks {...shared} />}
      {(selection.panel === 'complete' || selection.panel === 'reopen') && (
        <CompleteTasks {...shared} day={day} done={selection.panel === 'complete'} changed={conflicted} />
      )}
    </>
  )
}
