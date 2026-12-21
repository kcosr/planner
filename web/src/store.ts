import { useSyncExternalStore } from 'react'
import { api, ApiError, endSession } from './api'
import { uid } from './calendar'
import { Coordinator, applyPull, type Feed, type Pull } from './feed'
import { commandsFor, type Library, type SaveOptions, type Snapshot } from './records'
export type { Library, Snapshot }

export type Alarm = { id: string; revision: number; at: number; title: string; body: string; item_id: string }
type Schedule = { alarm_seq: number; enabled: boolean; through: number; alarms: Alarm[] }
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
let feed: Feed
let coordinator: Coordinator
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
const committed = new Map<string, { value: unknown; seq: number }>()
function settings() {
  if (!pending.size && !committed.size) return feed.raw.settings
  const result = { ...feed.raw.settings }
  for (const [k, { value }] of [...committed, ...pending]) {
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
  coordinator?.stop()
  endSession()
  epoch++
  lastUndo = undefined
  loadingAlarms = undefined
  pending.clear()
  committed.clear()
  saves = Promise.resolve(true)
  state.deadline?.decide(false)
}
window.addEventListener('planner:unpaired', () => {
  window.PlannerAndroid?.refresh()
  stop()
  emit({ ...initial, status: 'unpaired', fault: undefined })
})

// Android owns background delivery. Avoid a second network loop from a WebView
// that is still in memory after the phone has left the Planner screen.
const suspended = () => Boolean(window.PlannerAndroid && document.hidden)
let loadingAlarms: { version: number; task: Promise<void> } | undefined
let extendAt = 0
function checkAlarms() {
  const current = epoch,
    version = feed.raw.alarm_seq
  if (loadingAlarms?.version === version) return loadingAlarms.task
  // Extend the window daily even if nobody edits the plan.
  if (state.alarms?.alarm_seq === version && Date.now() < extendAt) return
  async function load() {
    try {
      const alarms = await api<Schedule>('/api/alarms?from=' + (Date.now() - 30 * 60000))
      if (current !== epoch || feed.raw.alarm_seq !== version) return
      if (alarms.alarm_seq === version) {
        extendAt = Date.now() + 86400000
        emit({ alarms })
      } else if (alarms.alarm_seq > version) void catchUp(alarms.alarm_seq)
    } catch {
      // The next check retries even when the plan itself has not changed.
    } finally {
      if (current === epoch && loadingAlarms?.version === version) loadingAlarms = undefined
    }
  }
  const task = load()
  loadingAlarms = { version, task }
  return task
}
async function pull(full: boolean) {
  const current = epoch
  const previous = state.status === 'ready' ? feed : undefined
  const cursor = previous?.raw
  const query =
    !cursor || full
      ? ''
      : '?after=' + cursor.seq + '&epoch=' + encodeURIComponent(cursor.epoch) + '&format=' + cursor.format
  let delta: Pull
  try {
    delta = await api<Pull>('/api/sync/pull' + query)
  } catch (e) {
    if (current === epoch && e instanceof ApiError && ['wrong_epoch', 'rollback'].includes(e.problem.code))
      window.dispatchEvent(new Event('planner:unpaired'))
    throw e
  }
  if (current !== epoch) return -1
  if (cursor && (delta.device_id !== cursor.device_id || delta.epoch !== cursor.epoch)) {
    window.dispatchEvent(new Event('planner:unpaired'))
    return -1
  }
  if (cursor && delta.after !== null && (cursor.format !== delta.format || delta.after !== cursor.seq)) {
    if (full) throw Error('Could not load a complete Planner snapshot.')
    return pull(true)
  }
  const next = applyPull(previous, delta)
  const refresh = !cursor || cursor.alarm_seq !== next.raw.alarm_seq || cursor.format !== next.raw.format
  if (next !== previous) {
    feed = next
    for (const [key, ack] of committed) if (ack.seq <= feed.raw.seq) committed.delete(key)
    if (refresh && !document.hidden) window.PlannerAndroid?.refresh()
    if (refresh || previous?.library !== next.library || cursor?.settings !== next.raw.settings || state.offline)
      emit({
        status: 'ready',
        library: next.library,
        settings: settings(),
        offline: false,
        ...(refresh ? { alarms: null } : {}),
      })
  } else if (state.offline) emit({ offline: false })
  if (!suspended()) void checkAlarms()
  return next.raw.seq
}
async function catchUp(seq?: number, full = false) {
  const current = epoch
  try {
    await coordinator.reach(seq, full)
    return current === epoch
  } catch {
    if (current === epoch && !state.offline) emit({ offline: true })
    return false
  }
}
async function recover() {
  const before = feed.raw.seq
  if ((await catchUp()) && before === feed.raw.seq) await catchUp(undefined, true)
}
function revalidate() {
  if (state.status === 'ready' && !suspended()) void catchUp()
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
  const stream = new EventSource('/api/sync/events')
  source = stream
  stream.onmessage = ({ data }) => {
    if (source !== stream) return
    if (data === 'revoked') {
      window.dispatchEvent(new Event('planner:unpaired'))
      return
    }
    const seq = Number(data)
    void catchUp(!Number.isSafeInteger(seq) || state.offline ? undefined : seq)
  }
  stream.onerror = () => {
    if (source === stream && !state.offline) emit({ offline: true })
  }
  timer = window.setInterval(revalidate, 60000)
}
export async function start() {
  stop()
  coordinator = new Coordinator(pull)
  const current = epoch
  emit({ ...initial, fault: undefined })
  try {
    await coordinator.reach()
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
  const current = epoch
  try {
    return await api<T>(path, body)
  } catch (e) {
    if (current !== epoch || (e instanceof ApiError && !e.problem.retryable)) throw e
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
    await catchUp(result.seq)
    return current === epoch
  } catch (e) {
    if (current === epoch) {
      if (e instanceof ApiError && e.status === 409) void recover()
      fail(e, e instanceof ApiError && !e.problem.retryable ? undefined : () => void change(path, body))
    }
    return false
  } finally {
    if (current === epoch) emit({ busy: false })
  }
}
export function useLibrary() {
  const { library, busy, canUndo } = useStore()
  const { raw: base, byId } = feed
  const current = epoch
  return {
    library,
    catalog: { device_id: base.device_id, lists: base.lists, tags: base.tags, views: base.views },
    busy,
    canUndo,
    save: async (next: Library, _message: string, options: SaveOptions = {}) => {
      try {
        if (current !== epoch) return false
        const batch = commandsFor(base, next, options, byId)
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
    const previous = committed.has(key) ? committed.get(key)!.value : (feed.raw.settings[key] ?? null)
    try {
      const ack = await write<Receipt>('/api/preference', { operation_id: op, key, previous, value })
      if (current !== epoch) return false
      // A lost pull must not revert an acknowledged value, or cause the next
      // guarded write to compare against the value before the first edit.
      if (feed.raw.seq < ack.seq) committed.set(key, { seq: ack.seq, value })
      await catchUp(ack.seq)
      return true
    } catch (e) {
      if (current !== epoch) return false
      if (e instanceof ApiError && e.status === 409) await recover()
      else await catchUp()
      if (current === epoch && pending.get(key)?.op === op)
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
export async function actOnAlarm(alarm: Alarm, minutes?: number) {
  const current = epoch
  if (!state.alarms) await checkAlarms()
  if (current !== epoch) return false
  const trigger = state.alarms?.alarms.find((a) => a.id === alarm.id && a.at === alarm.at)
  const item = feed.byId.get(alarm.item_id)
  if (!trigger || !item) {
    fail(Error('This reminder changed. Check the current schedule.'))
    return false
  }
  try {
    const result = await write<{ alarm_revision: number }>(
      '/api/ops/' + (minutes ? 'snooze_reminder' : 'dismiss_reminder'),
      {
        id: alarm.id,
        operation_id: uid(),
        expected_revision: Math.max(trigger.revision, item.revision),
        until: minutes ? Date.now() + minutes * 60000 : undefined,
      },
    )
    if (current !== epoch) return false
    await catchUp(result.alarm_revision)
    return true
  } catch (e) {
    if (current === epoch) {
      if (e instanceof ApiError && e.status === 409) void recover()
      fail(e)
    }
    return false
  }
}
