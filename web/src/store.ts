import { useSyncExternalStore } from 'react'
import { api, ApiError } from './api'
import { uid } from './calendar'
import { commandsFor, library, type Library, type SaveOptions, type Snapshot } from './records'
export type { Library, Snapshot }

type Alarm = { id: string; revision: number; at: number; title: string; body: string; item_id: string }
type Schedule = { enabled: boolean; through: number; alarms: Alarm[] }
type Fault = { message: string; retry?: () => void }
type State = {
  status: 'loading' | 'ready' | 'unpaired' | 'error'
  library: Library
  settings: Record<string, unknown>
  alarms: Schedule | null
  busy: boolean
  offline: boolean
  canUndo: boolean
  deadline?: { message: string; decide: (ok: boolean) => void }
  fault?: Fault
}
const initial: State = {
  status: 'loading',
  library: { items: [], lists: [], views: [] },
  settings: {},
  alarms: null,
  busy: false,
  offline: false,
  canUndo: false,
}
let state = initial
let raw: Snapshot
let epoch = 0
let lastUndo: string | undefined
let source: EventSource | undefined
let timer: number | undefined
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
function emit(patch: Partial<State>) {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}
export const useStore = () => useSyncExternalStore(subscribe, () => state)
const pending = new Map<string, { value: unknown; op: string }>()
function settings() {
  const result = { ...raw.settings }
  for (const [k, { value }] of pending) {
    if (value === null) delete result[k]
    else result[k] = value
  }
  return result
}
function fail(e: unknown, retry?: () => void) {
  if (state.status === 'unpaired') return
  const message = e instanceof Error ? e.message : 'Could not save. Check the connection and retry.'
  emit({ fault: { message, retry } })
}
export function dismissError() {
  emit({ fault: undefined })
}
function disconnect() {
  source?.close()
  window.clearInterval(timer)
  source = undefined
  timer = undefined
}
function stop() {
  disconnect()
  epoch++
  lastUndo = undefined
  pending.clear()
  state.deadline?.decide(false)
}
window.addEventListener('planner:unpaired', () => {
  window.PlannerAndroid?.refresh()
  stop()
  emit({ ...initial, status: 'unpaired', fault: undefined })
})
let alarmVersion = 0
export async function refreshAlarms() {
  const version = ++alarmVersion,
    current = epoch
  try {
    const alarms = await api<Schedule>('/api/alarms')
    if (current === epoch && version === alarmVersion) emit({ alarms })
  } catch {
    /* The next update or reconnect refreshes all occurrences. */
  }
}
async function refresh(force = false) {
  const current = epoch
  const next = await api<Snapshot>('/api/state')
  if (current !== epoch) return
  if (
    state.status === 'ready' &&
    raw.device_id === next.device_id &&
    raw.epoch === next.epoch &&
    raw.seq >= next.seq
  ) {
    if (state.offline) emit({ offline: false })
    if (force) void refreshAlarms()
    return
  }
  raw = next
  emit({ status: 'ready', library: library(next), settings: settings(), offline: false })
  void refreshAlarms()
  if (!document.hidden) window.PlannerAndroid?.refresh()
}
// Android owns background delivery. Avoid a second network loop from a WebView
// that is still in memory after the phone has left the Planner screen.
const suspended = () => Boolean(window.PlannerAndroid && document.hidden)
function revalidate() {
  if (state.status === 'ready' && !suspended()) void refresh(true).catch(() => emit({ offline: true }))
}
window.addEventListener('focus', revalidate)
window.addEventListener('online', revalidate)
document.addEventListener('visibilitychange', () => {
  if (suspended()) disconnect()
  else if (!document.hidden && state.status === 'ready') {
    connect()
    revalidate()
  }
})
function connect() {
  if (source || suspended()) return
  const stream = new EventSource('/api/changes')
  source = stream
  stream.onmessage = ({ data }) => {
    if (source !== stream) return
    if (data === 'revoked') {
      window.dispatchEvent(new Event('planner:unpaired'))
      return
    }
    if (Number(data) > raw.seq || state.offline) revalidate()
  }
  stream.onerror = () => {
    if (source === stream) {
      emit({ offline: true })
      revalidate()
    }
  }
  timer = window.setInterval(revalidate, 60000)
}
export async function start() {
  stop()
  const current = epoch
  emit({ ...initial, fault: undefined })
  try {
    await refresh()
    if (current !== epoch || state.status !== 'ready') return
    connect()
  } catch (e) {
    if (current === epoch) {
      emit({ status: 'error' })
      fail(e, start)
    }
  }
}
type Receipt = { seq: number; undoable: boolean }
// Retry a dropped response using the identical operation ID and body.
async function write<T>(path: string, body: unknown): Promise<T> {
  try {
    return await api<T>(path, body)
  } catch (e) {
    if (e instanceof ApiError && !e.problem.retryable) throw e
    return api<T>(path, body)
  }
}
async function change(path: string, body: Record<string, unknown>, approved = false): Promise<boolean> {
  if (state.busy || state.status !== 'ready') return false
  const current = epoch
  emit({ busy: true, fault: undefined })
  try {
    let result: Receipt
    for (;;) {
      try {
        result = await write<Receipt>(path, body)
        break
      } catch (e) {
        if (!(e instanceof ApiError && e.problem.code === 'deadline_warning')) throw e
        const warning = e.problem.details as { step: number; confirm_past_due: { day: string; due: string } }
        const step = (body.steps as ReturnType<typeof commandsFor>['steps'])[warning.step]
        if (!step || step.arguments.confirm_past_due) throw e
        if (!approved) {
          const go = await new Promise<boolean>((resolve) => {
            emit({
              deadline: {
                message:
                  'This schedule includes work after ' +
                  warning.confirm_past_due.due +
                  '. Keep the deadline and schedule anyway?',
                decide(ok) {
                  emit({ deadline: undefined })
                  resolve(ok)
                },
              },
            })
          })
          if (!go || current !== epoch) return false
        }
        step.arguments.confirm_past_due = warning.confirm_past_due
      }
    }
    if (current !== epoch) return false
    lastUndo = result.undoable ? String(body.operation_id) : undefined
    emit({ canUndo: !!lastUndo })
    await refresh().catch(() => emit({ offline: true }))
    return current === epoch
  } catch (e) {
    if (current === epoch) {
      if (e instanceof ApiError && e.status === 409) revalidate()
      fail(e, e instanceof ApiError && !e.problem.retryable ? undefined : () => void change(path, body))
    }
    return false
  } finally {
    if (current === epoch) emit({ busy: false })
  }
}
export function useLibrary() {
  const { library, busy, canUndo } = useStore()
  const base = raw
  return {
    library,
    catalog: { device_id: base.device_id, lists: base.lists, tags: base.tags, views: base.views },
    busy,
    canUndo,
    save: async (next: Library, _message: string, options: SaveOptions = {}) => {
      try {
        const batch = commandsFor(base, next, options)
        if (!batch.steps.length) return true
        return change('/api/batch', { operation_id: uid(), ...batch }, options.allowLate)
      } catch (e) {
        fail(e)
        return false
      }
    },
    undo: async () => (lastUndo ? change('/api/undo', { operation_id: uid(), undo_id: lastUndo }) : false),
  }
}
export const useSettingsData = () => useStore().settings
export const useAlarms = () => useStore().alarms
const preferenceLabels: Record<string, string> = {
  enabled: 'Notifications',
  defaults: 'Reminder defaults',
  zone: 'Calendar time zone',
  due_time: 'Due reminder time',
  appearance: 'Appearance',
  themes: 'Theme',
  shared: 'Editor layout',
  desktop: 'Desktop layout',
  phone: 'Phone layout',
  singleKeys: 'Keyboard shortcuts',
  addToTop: 'Add to top',
  confirmDayRemoval: 'Day list removal confirmation',
  confirmUnschedule: 'Unscheduling confirmation',
  calendarPane: 'Calendar display',
  compact: 'Hide empty hours',
}
let saves = Promise.resolve(true)
export function setPreference(key: string, next: unknown): Promise<boolean> {
  const current = epoch,
    op = uid(),
    value = next ?? null
  pending.set(key, { value, op })
  emit({ settings: settings() })
  saves = saves.then(async () => {
    if (current !== epoch || pending.get(key)?.op !== op) return false
    const req = { operation_id: op, key, previous: raw.settings[key] ?? null, value }
    try {
      const ack = await write<Receipt>('/api/preference', req)
      if (current !== epoch) return false
      // A committed preference survives a lost refresh. Retain the snapshot
      // cursor so any unrelated changes still arrive on the next read.
      if (raw.seq < ack.seq) {
        raw = { ...raw, settings: { ...raw.settings } }
        if (value === null) delete raw.settings[key]
        else raw.settings[key] = value
      }
      await refresh().catch(() => emit({ offline: true }))
      return true
    } catch (e) {
      if (current === epoch) {
        await refresh().catch(() => emit({ offline: true }))
        if (pending.get(key)?.op === op)
          fail(
            new Error(
              (preferenceLabels[key] ?? key) +
                ' could not be saved. ' +
                (e instanceof Error ? e.message : 'Try again.'),
            ),
            () => {
              dismissError()
              void setPreference(key, value)
            },
          )
      }
      return false
    } finally {
      if (current === epoch && pending.get(key)?.op === op) {
        pending.delete(key)
        emit({ settings: settings() })
      }
    }
  })
  return saves
}
export async function actOnAlarm(id: string, minutes?: number, revision?: number) {
  const rev = revision ?? state.alarms?.alarms.find((a) => a.id === id)?.revision
  if (rev == null) return false
  try {
    await write('/api/ops/' + (minutes ? 'snooze_reminder' : 'dismiss_reminder'), {
      id,
      operation_id: uid(),
      expected_revision: rev,
      until: minutes ? Date.now() + minutes * 60000 : undefined,
    })
    await refresh(true).catch(() => emit({ offline: true }))
    return true
  } catch (e) {
    fail(e)
    return false
  }
}
