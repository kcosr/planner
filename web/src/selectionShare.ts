import { api } from './api'
import { bundled, onPhoneSelection, request } from './offline'

type Rows = { tasks: string[]; day?: string; hidden_count: number; generation: number }
type Source = { token: string; sequence: number }
const empty: Rows = { tasks: [], hidden_count: 0, generation: 0 }

// One in-memory snapshot of the actual selection bar. Selecting, filtering
// or completing a group in Planner itself needs no network request.
export function selectionSharing(warn: (failed: boolean) => void, pending: () => boolean) {
  let current = empty
  let source: Source | undefined
  let superseded = false
  let shared = false
  let away = false
  let phoneEnabled = false

  function mirror() {
    if (!phoneEnabled || document.hidden) return
    const snapshot = current
    void request('selection', snapshot).catch(() => {
      if (phoneEnabled && snapshot === current) warn(true)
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

  async function send(action: 'leave' | 'return' | 'reply', request_id?: string) {
    if (!source) return
    const origin = source
    const sequence = ++origin.sequence
    const { tasks, day, hidden_count, generation } =
      action === 'return' || (action === 'reply' && away) ? empty : current
    const data = {
      source: origin.token,
      sequence,
      action,
      request_id,
      tasks,
      day,
      hidden_count,
      after: generation || undefined,
      pending: tasks.length > 0 && pending(),
    }
    try {
      await api('/api/selection', data, { keepalive: action === 'leave' })
      if (origin !== source || origin.sequence !== sequence) return
      if (action !== 'leave') shared = false
      warn(false)
    } catch {
      if (origin !== source || origin.sequence !== sequence) return
      warn(true)
      return false
    }
  }
  function leave() {
    if (away) return
    away = true
    if (!source || (!current.tasks.length && !current.hidden_count && !shared)) return
    // A return must withdraw even a departure whose reply hasn't arrived.
    shared = true
    void send('leave')
  }
  if (!bundled) {
    window.addEventListener('blur', leave)
    window.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) leave()
      else {
        away = false
        superseded = false
      }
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
      shared = false
      away = false
      phoneEnabled = false
    },
    canClaim() {
      return !away && !superseded && document.hasFocus()
    },
    connect(stream: EventSource, claim: boolean, connected: () => boolean) {
      source = undefined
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
        shared = false
        warn(false)
      })
      stream.addEventListener('selection_read', (event) => {
        // An in-flight leave already answers the probe. An empty reply
        // with a higher sequence would cancel that departure.
        if (connected() && !document.hidden && !(away && shared))
          void send('reply', (event as MessageEvent<string>).data)
      })
    },
    focus(reconnect: () => void) {
      if (document.hidden || bundled) return
      away = false
      // A different visible window of this pairing acquired a newer
      // source. Open a fresh stream so its late replies can't replace ours.
      if (superseded) {
        superseded = false
        return reconnect()
      }
      // If withdrawing the last report failed, force a new stream to
      // invalidate it. A failed withdrawal must not silently persist while
      // the owner selects a different set of tasks in this window.
      if (shared)
        void send('return').then((ok) => {
          if (ok === false && !away && !document.hidden) reconnect()
        })
    },
  }
}
