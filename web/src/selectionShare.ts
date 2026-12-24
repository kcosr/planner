import { api, ApiError } from './api'
import { bundled, onPhoneSelection, request } from './offline'

type Rows = { tasks: string[]; day?: string; hidden_count: number; generation: number }
type Snapshot = Rows & { pending: boolean }
type Source = { token: string; sequence: number }
const empty: Rows = { tasks: [], hidden_count: 0, generation: 0 }

// One in-memory snapshot of the actual selection bar. Selecting, filtering
// or completing a group in Planner itself needs no network request.
export function selectionSharing(warn: (failed: boolean) => void, pending: () => boolean) {
  let current = empty
  let source: Source | undefined
  let superseded = false
  let shared: Snapshot | undefined
  let activity: 'active' | 'away' | 'left-empty' = 'active'
  let phoneEnabled = false

  function mirror() {
    if (!phoneEnabled || document.hidden) return
    const rows = current
    void request('selection', rows).catch(() => {
      if (phoneEnabled && rows === current) warn(true)
    })
  }
  if (bundled) {
    onPhoneSelection((enabled, failed) => {
      phoneEnabled = enabled
      warn(failed)
      if (enabled) mirror()
    })
    document.addEventListener('visibilitychange', mirror)
  }

  const snapshot = (rows: Rows) => ({ ...rows, pending: rows.tasks.length > 0 && pending() })
  async function send(action: 'leave' | 'return' | 'reply', report: Snapshot, request_id?: string) {
    if (!source) return
    const origin = source
    const sequence = ++origin.sequence
    const { generation, ...rows } = report
    const data = {
      source: origin.token,
      sequence,
      action,
      request_id,
      ...rows,
      after: generation || undefined,
    }
    try {
      await api('/api/selection', data, { keepalive: action !== 'reply' })
      if (origin !== source || origin.sequence !== sequence) return
      if (action === 'return') shared = undefined
      warn(false)
    } catch (error) {
      if (origin !== source || origin.sequence !== sequence) return
      // A newer stream already withdrew the old report. Reconnect for
      // future selections without suggesting the old rows are still shared.
      if (
        action === 'return' &&
        error instanceof ApiError &&
        error.status === 409 &&
        error.problem.code === 'selection_expired'
      ) {
        shared = undefined
        warn(false)
      } else warn(true)
      return false
    }
  }
  function leave() {
    if (activity !== 'active') return
    activity = 'away'
    if (!source) return
    if (!current.tasks.length && !current.hidden_count && !shared) {
      activity = 'left-empty'
      return
    }
    // A return must withdraw even a departure whose reply hasn't arrived.
    shared = snapshot(current)
    void send('leave', shared)
  }
  function focus(reconnect?: () => void) {
    if (document.hidden || bundled) return
    const returned = activity !== 'active'
    activity = 'active'
    // Withdraw immediately, even if the replacement stream hasn't opened.
    // A late withdrawal only applies to its own source and sequence.
    if (returned && shared)
      void send('return', snapshot(empty)).then((ok) => {
        if (ok === false && activity === 'active' && !document.hidden) reconnect?.()
      })
    // An unfocused window may be connected for display only. Reclaim the
    // selection on focus. Becoming visible already starts a new stream.
    if (superseded) {
      superseded = false
      reconnect?.()
    }
  }
  if (!bundled) {
    window.addEventListener('blur', leave)
    window.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) leave()
      else if (document.hasFocus()) focus()
    })
  }

  return {
    update(next = empty) {
      const { tasks, day, hidden_count, generation } = current
      if (
        next.day === day &&
        next.generation === generation &&
        next.hidden_count === hidden_count &&
        tasks.length === next.tasks.length &&
        tasks.every((id, index) => id === next.tasks[index])
      )
        return
      current = next
      mirror()
    },
    reset() {
      current = empty
      source = undefined
      superseded = false
      shared = undefined
      activity = 'active'
      phoneEnabled = false
    },
    canClaim() {
      return activity === 'active' && !superseded && document.hasFocus()
    },
    focus,
    connect(stream: EventSource, claim: boolean, connected: () => boolean) {
      // Keep the last token until its replacement arrives. The owner can
      // change the selection and leave again while this stream is opening.
      superseded = !claim
      if (!claim) return
      stream.addEventListener('error', () => {
        if (connected() && shared) warn(true)
      })
      stream.addEventListener('selection', (event) => {
        if (!connected() || document.hidden) return
        const token = (event as MessageEvent<string>).data
        superseded = token === 'superseded'
        source = token === 'off' || superseded ? undefined : { token, sequence: 0 }
        // If the new stream won the race on the server, a quick departure
        // sent with the old token was ignored. Use only the rows at departure.
        if (activity === 'away' && shared && source) return void send('leave', shared)
        shared = undefined
        warn(false)
      })
      stream.addEventListener('selection_read', (event) => {
        // A reply with a higher sequence could overtake a pending departure
        // or its withdrawal. Only report empty while away if we observed it
        // on departure with sharing enabled.
        if (connected() && !document.hidden && !shared && activity !== 'away') {
          const rows = activity === 'active' ? current : empty
          void send('reply', snapshot(rows), (event as MessageEvent<string>).data)
        }
      })
    },
  }
}
