import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, ApiError, endSession } from './api'
import { readClock, uid } from './calendar'
import { instantAt } from './zoneTime'
import type { DisplayTarget } from './display'
import { bundled, onChange, onPhoneDisplay, phoneGeneration, request } from './offline'
import { selectionSharing } from './selectionShare'
import { Coordinator, PlannerUpdated, applyPull, phoneSnapshot, syncProtocol, type Feed, type Pull } from './feed'
import { commandsFor, type Library, type SaveOptions, type SaveOutcome, type Snapshot } from './records'
export type { Library, Snapshot }

export type Alarm = {
  id: string
  revision: number
  at: number
  title: string
  body: string
  item_id: string
  plan_id: string | null
  /** Local date of the occurrence or deadline, not of a snoozed delivery. */
  day: string
  kind: 'session' | 'event' | 'day' | 'due'
}
type Schedule = { alarm_seq: number; enabled: boolean; through: number; alarms: Alarm[] }
type Fault = { message: string; retry?: () => void; preference?: { key: string; previous: unknown } }
type FocusEdit = { id: string; starred: boolean }
type State = {
  status: 'loading' | 'ready' | 'unpaired' | 'error'
  library: Library
  settings: Record<string, unknown>
  alarms: Schedule | null
  alarmPending: boolean
  alarmFault?: Fault
  selectionWarning: boolean
  busy: boolean
  focusEdits: readonly FocusEdit[]
  focusNotice: string
  offline: boolean
  updated: boolean
  canUndo: boolean
  deadline?: { message: string; decide: (ok: boolean) => void }
  fault?: Fault
}
const initial: State = {
  status: 'loading',
  library: { items: [], lists: [], views: [] },
  settings: {},
  alarms: null,
  alarmPending: false,
  selectionWarning: false,
  alarmFault: undefined,
  busy: false,
  focusEdits: [],
  focusNotice: '',
  offline: false,
  updated: false,
  canUndo: false,
}
let state = initial
let feed: Feed
let coordinator: Coordinator
let epoch = 0
let lastUndo: string | undefined
let undoSeq = -1
let source: EventSource | undefined
let timer: number | undefined
let reconnect: { timer: number; terminal: boolean } | undefined
let backoff = 1000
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
const sharing = selectionSharing(
  (selectionWarning) => {
    if (state.selectionWarning !== selectionWarning) emit({ selectionWarning })
  },
  () => state.offline || state.updated || state.busy,
)
export const shareSelection = sharing.update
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
function fail(e: unknown, retry?: () => void, preference?: Fault['preference']) {
  if (state.status === 'unpaired') return
  const message = e instanceof Error ? e.message : 'Could not save. Check the connection and retry.'
  emit({ fault: { message, retry, preference } })
}
export function dismissError() {
  if (state.fault) emit({ fault: undefined })
  else if (state.alarmFault) emit({ alarmFault: undefined })
  else emit({ selectionWarning: false })
}
/** Whether the plan still has an item just saved. Without a fresh copy, assume that it does. */
export const stillSaved = (id: string) => state.offline || feed.byId.has(id)
/** Withdraw the notice that offers this retry. Any other error stays. */
export function dismissRetry(retry?: () => void) {
  if (retry && state.fault?.retry === retry) dismissError()
}
/** A form owns its Retry until it closes. A reply may finish only the
 * original draft, even if the same form is still open with different edits. */
export function useFormDraft(...fields: unknown[]) {
  const shown = useRef<unknown[] | undefined>(undefined)
  const pendingRetry = useRef<{ retry: () => void; fields: unknown[]; intent: string } | undefined>(undefined)
  const [unconfirmed, hold] = useState(false)
  useLayoutEffect(() => {
    shown.current = fields
  })
  function discard() {
    dismissRetry(pendingRetry.current?.retry)
    pendingRetry.current = undefined
    if (shown.current) hold(false)
  }
  useLayoutEffect(
    () => () => {
      shown.current = undefined
      discard()
    },
    [],
  )
  function current() {
    const live = shown.current
    return !!live && fields.every((value, i) => Object.is(value, live[i]))
  }
  function matches(intent = 'save') {
    const held = pendingRetry.current
    return held?.intent === intent && held.fields.every((value, i) => Object.is(value, fields[i]))
  }
  return {
    discard,
    current,
    unconfirmed,
    matches,
    retryUnchanged(intent = 'save') {
      if (!matches(intent)) return false
      pendingRetry.current!.retry()
      return true
    },
    offerRetry(message: string) {
      const held = pendingRetry.current
      if (!held) return false
      emit({ fault: { message, retry: held.retry } })
      return true
    },
    remember(retry?: () => void, intent = 'save', title?: string) {
      if (pendingRetry.current?.retry !== retry) discard()
      if (!retry) return
      if (!shown.current) {
        // Leaving while the request was in flight withdraws the action,
        // but a late delivery failure must remain visible.
        if (state.fault?.retry === retry) {
          const item = title ? ' for “' + title + '”' : ''
          emit({
            fault: {
              message: 'Could not confirm the save' + item + '. Check the saved item before trying again.',
            },
          })
        }
      } else {
        pendingRetry.current = { retry, fields, intent }
        hold(true)
      }
    },
  }
}
export type FormDraft = ReturnType<typeof useFormDraft>

function disconnect() {
  source?.close()
  window.clearInterval(timer)
  window.clearTimeout(reconnect?.timer)
  reconnect = undefined
  source = undefined
  timer = undefined
}
function stop() {
  disconnect()
  sharing.reset()
  backoff = 1000
  coordinator?.stop()
  endSession()
  epoch++
  lastUndo = undefined
  undoSeq = -1
  loadingAlarms = undefined
  pending.clear()
  committed.clear()
  saves = Promise.resolve(true)
  state.deadline?.decide(false)
}
window.addEventListener('planner:unpaired', () => {
  if (!bundled) window.PlannerAndroid?.refresh()
  stop()
  emit({ ...initial, status: 'unpaired', fault: undefined })
})

// Android owns background delivery. Avoid a second network loop from a WebView
// that is still in memory after the phone has left the Planner screen.
const suspended = () => Boolean(window.PlannerAndroid && document.hidden)
let loadingAlarms: { version: number; task: Promise<void> } | undefined
let extendAt = 0
// Alerts on screen can be older than the delivery window. Keep asking for them.
type Shown = Pick<Alarm, 'id' | 'at'>
const tracked = new Set<Shown[]>()
export function trackAlerts(alerts: Shown[]) {
  const shown = alerts.map(({ id, at }) => ({ id, at }))
  tracked.add(shown)
  return () => {
    tracked.delete(shown)
  }
}
function checkAlarms(): Promise<void> | undefined {
  const current = epoch,
    version = feed.raw.alarm_seq
  if (loadingAlarms?.version === version) return loadingAlarms.task
  // Extend the window daily even if nobody edits the plan.
  if (!state.alarmPending && state.alarms?.alarm_seq === version && Date.now() < extendAt) return
  async function load() {
    try {
      const from = Date.now() - 30 * 60000
      const active = [...tracked].flat()
      const alarms = bundled
        ? await request<Schedule>('alarms', { from, active })
        : await api<Schedule>(
            '/api/alarms?from=' + from,
            active.length ? { active: [...new Set(active.map((a) => a.id))] } : undefined,
          )
      if (current !== epoch) return
      if (feed.raw.alarm_seq === version && alarms.alarm_seq > version) {
        if (!(await catchUp(alarms.alarm_seq))) throw Error('Could not refresh the plan')
        if (current !== epoch) return
      }
      // An explicit notification lookup must follow the newer feed even while
      // its WebView is hidden and automatic schedule refresh is suspended.
      if (feed.raw.alarm_seq !== version) return await checkAlarms()
      if (alarms.alarm_seq !== version) throw Error('Stale reminder schedule')
      extendAt = Date.now() + 86400000
      emit({ alarms, alarmPending: false, alarmFault: undefined })
    } catch {
      if (current === epoch && feed.raw.alarm_seq === version)
        emit({
          alarmFault: {
            message: 'Could not refresh reminders. The last schedule may be out of date.',
            retry: () => void checkAlarms(),
          },
        })
    } finally {
      if (current === epoch && loadingAlarms?.version === version) loadingAlarms = undefined
    }
  }
  const task = load()
  loadingAlarms = { version, task }
  return task
}
type LocalSnapshot = Snapshot & { alarm_seq: number; undo_id: string | null }
async function readPhone(previous?: Feed) {
  const current = epoch
  const cursor = previous?.raw
  const local = await request<LocalSnapshot | { unchanged: true; seq: number }>(
    'snapshot',
    cursor && {
      after: cursor.seq,
      epoch: cursor.epoch,
      device_id: cursor.device_id,
    },
  )
  if (current !== epoch) return
  if ('unchanged' in local) {
    if (!previous || previous.raw.seq !== local.seq) throw Error('Could not confirm the current phone plan.')
    return previous
  }
  if (cursor && (cursor.device_id !== local.device_id || cursor.epoch !== local.epoch)) {
    // Pairing or restoring a different local plan invalidates the whole visit.
    void start()
    return
  }
  const next = phoneSnapshot({ ...local, format: 1 }, previous)
  lastUndo = local.undo_id ?? undefined
  undoSeq = local.seq
  return next
}
async function readBrowser(full: boolean, previous?: Feed): Promise<Feed | undefined> {
  const current = epoch
  const cursor = previous?.raw
  const query =
    !cursor || full
      ? ''
      : '?after=' + cursor.seq + '&epoch=' + encodeURIComponent(cursor.epoch) + '&format=' + cursor.format
  let delta: Pull
  try {
    delta = await api<Pull>('/api/sync/pull' + query)
  } catch (e) {
    if (current === epoch && e instanceof ApiError) {
      if (cursor && e.problem.code === 'rollback') {
        // Discard obsolete cursors, Undo IDs and pending operations. The
        // authenticated bootstrap decides whether pairing is still valid.
        void start()
        return
      }
      if (e.problem.code === 'wrong_epoch') window.dispatchEvent(new Event('planner:unpaired'))
    }
    throw e
  }
  if (current !== epoch) return
  if (cursor && (delta.device_id !== cursor.device_id || delta.epoch !== cursor.epoch)) {
    window.dispatchEvent(new Event('planner:unpaired'))
    return
  }
  if (delta.protocol !== syncProtocol) throw new PlannerUpdated()
  if (cursor && delta.after !== null && (cursor.format !== delta.format || delta.after !== cursor.seq)) {
    if (full) throw Error('Could not load a complete Planner snapshot.')
    return readBrowser(true, previous)
  }
  return applyPull(previous, delta)
}
async function pull(full: boolean) {
  const current = epoch
  const previous = state.status === 'ready' ? feed : undefined
  const cursor = previous?.raw
  const next = bundled ? await readPhone(previous) : await readBrowser(full, previous)
  if (!next || current !== epoch) return -1
  const refresh = !cursor || cursor.alarm_seq !== next.raw.alarm_seq || cursor.format !== next.raw.format
  if (next !== previous) {
    feed = next
    for (const [key, ack] of committed) if (ack.seq <= feed.raw.seq) committed.delete(key)
    const failed = state.fault?.preference
    if (failed && !samePreference(failed.key, failed.previous)) dismissError()
    if (refresh && !bundled && !document.hidden) window.PlannerAndroid?.refresh()
    if (refresh || previous?.library !== next.library || cursor?.settings !== next.raw.settings || state.offline)
      emit({
        status: 'ready',
        canUndo: !!lastUndo,
        library: next.library,
        settings: settings(),
        offline: false,
        ...(refresh ? { alarmPending: true } : {}),
      })
  } else if (state.offline) emit({ offline: false })
  if (!suspended()) void checkAlarms()
  return next.raw.seq
}
async function catchUp(seq?: number, full = false) {
  const current = epoch
  try {
    await coordinator.reach(seq, full)
    if (current === epoch && state.status === 'ready') {
      // Keep the retry until every pull has succeeded. Only a terminal
      // stream failure still needs its backoff after a successful refresh.
      if (reconnect && !reconnect.terminal) {
        window.clearTimeout(reconnect.timer)
        reconnect = undefined
      }
      connect()
    }
    return current === epoch
  } catch (e) {
    if (current === epoch && e instanceof PlannerUpdated) emit({ updated: true })
    else if (current === epoch && !state.offline) emit({ offline: true })
    return false
  }
}
async function recover() {
  const before = feed.raw.seq
  if ((await catchUp()) && !bundled && before === feed.raw.seq) await catchUp(undefined, true)
}
function revalidate() {
  if (state.status === 'ready' && !suspended()) void catchUp()
}
if (bundled)
  onChange(() => {
    if (!suspended() && (state.status === 'ready' || state.status === 'loading')) void catchUp()
  })
window.addEventListener('focus', () => {
  const current = source
  sharing.focus(() => {
    if (state.status !== 'ready' || current !== source) return
    disconnect()
    connect()
  })
  revalidate()
})
window.addEventListener('online', revalidate)
// Keep syncing in background browser tabs, but only visible tabs are
// destinations. Switching streams never replays a display request.
document.addEventListener('visibilitychange', () => {
  if (!bundled || suspended()) disconnect()
  if (state.status === 'ready' && !suspended()) {
    connect()
    if (!document.hidden) revalidate()
  }
})

const displays = new Set<(id: string | null) => void>()
let phoneStream = new AbortController()
export function onDisplay(callback: (id: string | null) => void) {
  displays.add(callback)
  return () => {
    displays.delete(callback)
  }
}
function display(id: string | null) {
  if (id === null) {
    // The native stream ended. Drop its offers and any requests waiting
    // for permission or a newer snapshot, even if a new stream is active.
    phoneStream.abort()
    phoneStream = new AbortController()
  } else if (document.hidden || state.status !== 'ready' || state.updated) return
  for (const callback of displays) callback(id)
}
if (bundled) onPhoneDisplay(display)

export async function displayAction(
  id: string,
  action: 'offer' | 'open' | 'opened' | 'dismiss' | 'unavailable',
): Promise<{ target?: DisplayTarget | null }> {
  const body = { request_id: id, action }
  if (!bundled) {
    if (action === 'open' && !(await catchUp())) return { target: null }
    return api('/api/display', body)
  }
  const { signal } = phoneStream
  const send = () => request<{ target: DisplayTarget | null }>('display', body, signal)
  const current = epoch
  const reply = await send()
  if (action !== 'open' || !reply.target) return reply
  const phone = await phoneGeneration(reply.target.seq, signal)
  if (current !== epoch || !phone || document.hidden) return { target: null }
  if (!phone.refreshed && feed.raw.seq >= phone.seq) return reply
  if (!(await catchUp(phone.seq)) || feed.raw.seq < phone.seq || document.hidden) return { target: null }
  // Permission and foreground ownership may have changed during the pull.
  return send()
}

function connect() {
  if (bundled || source || reconnect != null || suspended()) return
  const claim = !document.hidden && sharing.canClaim()
  const query = document.hidden ? '' : claim ? '?display=5&selection=1' : '?display=5'
  const stream = new EventSource('/api/sync/events' + query)
  source = stream
  if (!document.hidden) sharing.connect(stream, claim, () => source === stream)
  stream.addEventListener('display', (event) => {
    if (source === stream) display((event as MessageEvent<string>).data)
  })
  stream.onmessage = ({ data }) => {
    if (source !== stream) return
    backoff = 1000
    if (data === 'revoked') {
      window.dispatchEvent(new Event('planner:unpaired'))
      return
    }
    const seq = Number(data)
    void catchUp(!Number.isSafeInteger(seq) || state.offline ? undefined : seq)
  }
  stream.onerror = () => {
    if (source !== stream) return
    if (!state.offline) emit({ offline: true })
    // EventSource's automatic retry would reuse a selection claim even
    // after a different window took focus. Retry those streams ourselves,
    // just as for terminal failures (such as a revoked cookie).
    const terminal = stream.readyState === EventSource.CLOSED
    if (claim || terminal) {
      source = undefined
      stream.close()
      const delay = terminal ? backoff : Math.min(backoff, 3000)
      const retry = window.setTimeout(() => {
        reconnect = undefined
        if (state.status === 'ready' && (!terminal || !state.offline)) connect()
      }, delay)
      reconnect = { timer: retry, terminal }
      backoff = Math.min(delay * 2, 60000)
      if (terminal) revalidate()
    }
  }
  timer ??= window.setInterval(revalidate, 60000)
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
      emit({ status: 'error', updated: e instanceof PlannerUpdated })
      fail(e, start)
    }
  }
}
type Receipt = { seq: number; undoable: boolean }
type Action = 'batch' | 'preference' | 'undo' | 'snooze_reminder' | 'dismiss_reminder'
// Only the browser addresses server URLs. A bundled phone always commits
// through its local SQLite owner, including when a network is available.
async function write(action: Action, data: Record<string, unknown>): Promise<Receipt> {
  async function send() {
    if (bundled) {
      const { operation_id, ...body } = data
      return request<Receipt>('edit', { operation_id, action, body })
    }
    if (action === 'snooze_reminder' || action === 'dismiss_reminder') {
      const ack = await api<{ alarm_revision: number }>('/api/ops/' + action, data)
      return { seq: ack.alarm_revision, undoable: false }
    }
    return api<Receipt>('/api/' + action, data)
  }
  // Retry a dropped response using the identical operation ID and body.
  const current = epoch
  try {
    return await send()
  } catch (e) {
    if (current !== epoch || (e instanceof ApiError && !e.problem.retryable)) throw e
    return send()
  }
}
// An ignored attempt sent nothing new, or its reply belongs to a closed plan.
async function change(
  action: Action,
  body: Record<string, unknown>,
  {
    allowLate,
    conflict,
    attempt,
    focusEdit,
  }: Pick<SaveOptions, 'allowLate' | 'conflict' | 'attempt'> & { focusEdit?: FocusEdit } = {},
  retry: () => void = () => void change(action, body),
): Promise<Receipt | Exclude<SaveOutcome, 'saved'> | 'ignored'> {
  // Hold busy across the whole queue. Quick Add and checklist saves start
  // as soon as the store is idle, even if the estimates editor has closed.
  const ownsQueue = focusEdit !== undefined && focusEdit === state.focusEdits[0]
  if (state.updated || (state.busy && !ownsQueue) || state.status !== 'ready') return 'ignored'
  const current = epoch
  emit({ busy: true, fault: undefined })
  try {
    let result: Receipt
    for (;;) {
      try {
        result = await write(action, body)
        break
      } catch (e) {
        if (!(e instanceof ApiError && e.problem.code === 'deadline_warning')) throw e
        // A copied task lists one decision for each plan past its deadline.
        type Decision = { day: string; due: string }
        const warning = e.problem.details as { step: number; confirm_past_due: Decision | Decision[] }
        const [{ due }] = [warning.confirm_past_due].flat()
        const step = (body.steps as ReturnType<typeof commandsFor>['steps'])[warning.step]
        if (!step || step.arguments.confirm_past_due) throw e
        if (!allowLate) {
          const go = await new Promise<boolean>((resolve) => {
            emit({
              deadline: {
                message: 'This schedule includes work after ' + due + '. Keep the deadline and schedule anyway?',
                decide(ok) {
                  emit({ deadline: undefined })
                  resolve(ok)
                },
              },
            })
          })
          if (current !== epoch) return 'ignored'
          if (!go) {
            if (attempt) attempt.batch = undefined
            return 'rejected'
          }
        }
        step.arguments.confirm_past_due = warning.confirm_past_due
      }
    }
    if (current !== epoch) return 'ignored'
    // A delayed receipt for an older save confirms it, but the server
    // retains only the latest reversible action for this device.
    if (result.seq > undoSeq && (result.undoable || action === 'undo')) {
      undoSeq = result.seq
      lastUndo = result.undoable ? String(body.operation_id) : undefined
      emit({ canUndo: !!lastUndo })
    }
    await catchUp(result.seq)
    return current === epoch ? result : 'ignored'
  } catch (e) {
    const final = e instanceof ApiError && !e.problem.retryable
    // A refusal means this request never took effect. Build the next one afresh.
    if (attempt && final) attempt.batch = undefined
    if (current !== epoch) return 'ignored'
    const code = e instanceof ApiError ? e.problem.code : undefined
    if (code === 'conflict' && conflict) {
      await recover()
      if (current === epoch) conflict()
      return 'rejected'
    }
    if (code === 'conflict' || code === 'stale_alert') void recover()
    if (code === 'stale_alert') alertChanged()
    else fail(e, final ? undefined : retry)
    return final ? 'rejected' : 'unknown'
  } finally {
    if (current === epoch && !ownsQueue) emit({ busy: false })
  }
}
// A star is a live task action. Keep rapid taps in order even after the
// estimates editor closes, without ever including the draft minutes.
export function toggleEstimateFocus(id: string) {
  const task = feed.byId.get(id)
  const queue = state.focusEdits
  if (!task || task.event || state.status !== 'ready' || state.updated || (state.busy && !queue.length)) return
  const starred = !(queue.findLast((edit) => edit.id === id)?.starred ?? task.focus)
  emit({ busy: true, focusEdits: [...queue, { id, starred }], focusNotice: '' })
  if (!queue.length) void writeFocus()
}

async function writeFocus(retryBody?: Record<string, unknown>) {
  const current = epoch
  const focusEdit = state.focusEdits[0]
  const { id, starred } = focusEdit
  // A preceding star may have advanced this same task's revision.
  const task = feed.byId.get(id)
  if (!task && !retryBody) {
    emit({
      busy: false,
      focusEdits: [],
      fault: { message: 'A task was deleted. Check your remaining Focus changes.' },
    })
    return
  }
  const body = retryBody ?? {
    operation_id: uid(),
    guard: [],
    steps: [{ name: 'set_starred', arguments: { id, expected_revision: task!.revision, starred } }],
  }
  // A lost reply must replay the same request before continuing later taps.
  let remaining = state.focusEdits
  const result = await change('batch', body, { focusEdit }, () => {
    if (current !== epoch || state.busy || state.focusEdits.length) return
    emit({ busy: true, focusEdits: remaining, focusNotice: '' })
    void writeFocus(body)
  })
  if (current !== epoch) return
  remaining = state.focusEdits
  if (typeof result !== 'object') {
    const fault = state.fault ?? { message: 'Could not save the Focus change. Try again.' }
    emit({
      busy: false,
      focusEdits: [],
      fault:
        remaining.length > 1
          ? { ...fault, message: 'Some Focus changes could not be saved. ' + fault.message }
          : fault,
    })
    return
  }
  const latest = feed.byId.get(id)
  const confirmed = latest && feed.raw.seq >= result.seq ? latest.focus : starred
  const focusNotice = latest ? latest.title + (confirmed ? ' added to Focus' : ' removed from Focus') : ''
  const next = remaining.slice(1)
  emit({ busy: next.length > 0, focusEdits: next, focusNotice })
  if (next.length) void writeFocus()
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
    sequence: base.seq,
    refresh: catchUp,
    save: async (next: Library, _message: string, options: SaveOptions & { verifyUnchanged?: boolean } = {}) => {
      try {
        if (current !== epoch) return false
        const { attempt } = options
        const batch = attempt?.batch ?? commandsFor(base, next, options, byId)
        if (attempt && batch.steps.length) attempt.batch = batch
        if (!batch.steps.length && options.verifyUnchanged) {
          // A reverted draft can match the old local snapshot even though
          // the first edit has already committed. Verify before closing.
          const refreshed = await catchUp()
          if (current !== epoch || !refreshed || feed.raw.seq !== base.seq) {
            if (current === epoch)
              emit({
                fault: {
                  message: 'Check the earlier save with Retry before saving these changes.',
                  retry: state.fault?.retry,
                },
              })
            return false
          }
        }
        const body = { operation_id: attempt?.operation ?? uid(), ...batch, alert: options.alert }
        const retry = () => {
          options.onRetry?.()
          void send()
        }
        const send = async () => {
          const result = batch.steps.length ? await change('batch', body, options, retry) : 'saved'
          if (typeof result === 'object') {
            options.settled?.('saved', retry, { seq: result.seq, library: feed.library, lists: feed.raw.lists })
            return true
          }
          if (result !== 'ignored') options.settled?.(result, retry)
          return result === 'saved'
        }
        return send()
      } catch (e) {
        fail(e)
        return false
      }
    },
    undo: async () =>
      !!lastUndo && typeof (await change('undo', { operation_id: uid(), undo_id: lastUndo })) === 'object',
  }
}
export const useSettingsData = () => useStore().settings
// Keep delivered triggers in the cache for active cards. The reminder
// schedule and its toolbar indicator only show future occurrences.
export function useAlarms() {
  const { alarms } = useStore()
  const now = Date.now()
  if (!alarms || !alarms.alarms.length || alarms.alarms[0].at >= now) return alarms
  return { ...alarms, alarms: alarms.alarms.filter((a) => a.at >= now) }
}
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
  showListNames: 'Show list names',
  showTags: 'Show tags',
  showEstimates: 'Show estimates',
  keepSidebarOpen: 'Keep sidebar open after selections',
  addToTop: 'Add to top',
  confirmDayRemoval: 'Day list removal confirmation',
  confirmUnschedule: 'Unscheduling confirmation',
  calendarPane: 'Calendar display',
  compact: 'Hide empty hours',
}
let saves = Promise.resolve(true)
function samePreference(key: string, previous: unknown) {
  return JSON.stringify(settings()[key] ?? null) === JSON.stringify(previous)
}
export function setPreference(key: string, next: unknown): Promise<boolean> {
  return savePreference(key, next)
}
function savePreference(key: string, next: unknown, retry?: { previous: unknown }): Promise<boolean> {
  if (state.updated || state.status !== 'ready') return Promise.resolve(false)
  const current = epoch,
    op = uid(),
    value = next ?? null
  if (state.fault?.preference?.key === key) dismissError()
  pending.set(key, { value, op })
  emit({ settings: settings() })
  saves = saves.then(async () => {
    if (current !== epoch || pending.get(key)?.op !== op) return false
    const previous = retry
      ? retry.previous
      : committed.has(key)
        ? committed.get(key)!.value
        : (feed.raw.settings[key] ?? null)
    try {
      const ack = await write('preference', { operation_id: op, key, previous, value })
      if (current !== epoch) return false
      // A lost pull must not revert an acknowledged value, or cause the next
      // guarded write to compare against the value before the first edit.
      if (feed.raw.seq < ack.seq) committed.set(key, { seq: ack.seq, value })
      await catchUp(ack.seq)
      return true
    } catch (e) {
      if (current !== epoch) return false
      if (e instanceof ApiError && e.problem.code === 'conflict') await recover()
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
            if (current === epoch && samePreference(key, previous)) void savePreference(key, value, { previous })
          },
          { key, previous },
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
// Android may deliver a tap before the WebView becomes visible again.
export async function refreshNotificationPlan() {
  if (state.updated || state.status !== 'ready') return false
  if (!bundled) return true
  const current = epoch
  if (await catchUp()) return current === epoch
  if (current === epoch) fail(Error('Could not open this notification. Check the plan and try again.'))
  return false
}
// A cached schedule can span midnight. Match the server's live delivery
// cutoff using the effective instant, since a snooze can cross the date.
export function routineExpired(a: Alarm, now = Date.now()) {
  if (a.kind !== 'day' || a.at >= now) return false
  const plan = feed.byId.get(a.item_id)?.plans.find((p) => p.id === a.plan_id)
  if (plan?.start !== null || !(plan.repeat || plan.routine)) return false
  const zone = typeof state.settings.zone === 'string' ? state.settings.zone : 'UTC'
  return a.at < instantAt(zone, readClock(zone, new Date(now)).day, 0)
}
// Confirm that an alert still exists as it was shown. One that arrived through
// a notification can be missing from the loaded schedule, so ask for it by ID.
export async function findAlarm(id: string, at: number, notification = false) {
  if (state.updated || state.status !== 'ready') return
  const current = epoch
  const find = () =>
    current === epoch && !state.alarmPending
      ? state.alarms?.alarms.find((a) => a.id === id && a.at === at)
      : undefined
  const release = trackAlerts([{ id, at }])
  try {
    if (notification && !(await refreshNotificationPlan())) return
    await loadingAlarms?.task
    let alarm = find()
    if (!alarm && current === epoch) {
      const before = state.alarms
      extendAt = 0
      await checkAlarms()
      alarm = find()
      // A failed refresh reports itself and proves nothing about this alert.
      if (!alarm && current === epoch && !state.alarmPending && state.alarms !== before) alertChanged()
    }
    if (alarm && routineExpired(alarm)) {
      alertChanged()
      return
    }
    return alarm
  } finally {
    release()
  }
}
export const alertChanged = () => fail(Error('This reminder changed. Check the current schedule.'))
/** Snooze to a time in UTC milliseconds, or dismiss without one. */
export async function actOnAlarm({ id, at }: Shown, until?: number) {
  const current = epoch
  const trigger = await findAlarm(id, at)
  if (!trigger || current !== epoch) return false
  const item = feed.byId.get(trigger.item_id)
  try {
    const result = await write(until === undefined ? 'dismiss_reminder' : 'snooze_reminder', {
      id,
      operation_id: uid(),
      expected_revision: Math.max(trigger.revision, item?.revision ?? 0),
      until,
    })
    if (current !== epoch) return false
    await catchUp(result.seq)
    return true
  } catch (e) {
    if (current === epoch) {
      if (e instanceof ApiError && e.problem.code === 'conflict') void recover()
      fail(e)
    }
    return false
  }
}
