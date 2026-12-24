import { ApiError } from './api'
import { uid } from './calendar'
import type { Alarm } from './store'

type Bridge = {
  postMessage: (wire: string) => void
  onmessage: (event: MessageEvent<string>) => void
}
const bridge = (window as { PlannerAndroid?: Bridge }).PlannerAndroid
export const bundled = typeof bridge?.postMessage === 'function'
const chunkSize = 32 * 1024
const streams = /^\/read\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const pending = new Map<string, (message: Record<string, unknown>) => void>()
const displays = new Set<(id: string | null) => void>()
let selectionStatus: ((enabled: boolean, failed: boolean) => void) | undefined
export function onPhoneSelection(callback: (enabled: boolean, failed: boolean) => void) {
  selectionStatus = callback
}
export function onPhoneDisplay(callback: (id: string | null) => void) {
  displays.add(callback)
  return () => {
    displays.delete(callback)
  }
}
const changes = new Set<() => void>()
const alarms = new Set<(alarm: Alarm) => void>()

export function pairedOrigin(status: unknown) {
  if (!object(status) || status.mode !== 'paired' || typeof status.origin !== 'string') return ''
  try {
    const url = new URL(status.origin)
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    )
      return url.origin
  } catch {
    // Never substitute the WebView asset origin for a missing server address.
  }
  return ''
}

export function onChange(callback: () => void) {
  changes.add(callback)
  return () => {
    changes.delete(callback)
  }
}
// The display stream is independent of pulls. Wait for the server cursor
// (after), then give the page the corresponding local snapshot generation.
export function phoneGeneration(serverSeq: number, signal: AbortSignal) {
  return new Promise<{ seq: number; refreshed: boolean } | undefined>((resolve) => {
    let requested = false
    let done = false
    const stop = onChange(check)
    const timeout = window.setTimeout(finish, 10000)
    const cancel = () => finish()
    if (signal.aborted) return finish()
    signal.addEventListener('abort', cancel)
    function finish(seq?: number) {
      done = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      stop()
      resolve(seq == null ? undefined : { seq, refreshed: requested })
    }
    async function check() {
      const status = await request<{ after: number; seq: number; mode: string }>('status', {}, signal).catch(
        () => null,
      )
      if (done) return
      if (document.hidden || status?.mode !== 'paired') return finish()
      if (status.after >= serverSeq) return finish(status.seq)
      if (!requested) {
        requested = true
        refresh()
      }
    }
    void check()
  })
}

export function onAlarm(callback: (alarm: Alarm) => void) {
  alarms.add(callback)
  return () => {
    alarms.delete(callback)
  }
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function isAlarm(value: unknown): value is Alarm {
  return (
    object(value) &&
    typeof value.id === 'string' &&
    typeof value.item_id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.body === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.day === 'string' &&
    Number.isSafeInteger(value.at) &&
    Number.isSafeInteger(value.revision)
  )
}
if (bundled && bridge) {
  bridge.onmessage = ({ data }) => {
    let message: unknown
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    if (!object(message)) return
    if (typeof message.id === 'string') pending.get(message.id)?.(message)
    else if (typeof message.display === 'string') {
      for (const listener of displays) listener(message.display)
    } else if (message.event === 'display_clear') {
      for (const listener of displays) listener(null)
    } else if (message.event === 'selection_status') {
      selectionStatus?.(message.enabled === true, message.failed === true)
    } else if (message.event === 'changed') {
      for (const listener of changes) listener()
    } else if (message.event === 'alarm' && isAlarm(message.alarm)) {
      for (const listener of alarms) listener(message.alarm)
    }
  }
}

const invalid = () => new Error('Planner received an invalid response from this phone. Try again.')

async function read(id: string, message: Record<string, unknown>, signal: AbortSignal) {
  if ('stream' in message) {
    if (typeof message.stream !== 'string' || !streams.test(message.stream)) throw invalid()
    const response = await fetch(message.stream, {
      cache: 'no-store',
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      signal,
    })
    if (!response.ok) throw new Error('Could not read the response on this phone. Try again.')
    const payload: unknown = await response.json()
    if (!object(payload) || payload.id !== id) throw invalid()
    message = payload
  }
  const { error, status } = message
  if ('error' in message) {
    if (
      !object(error) ||
      typeof error.code !== 'string' ||
      typeof error.message !== 'string' ||
      typeof status !== 'number'
    )
      throw invalid()
    throw new ApiError(status, {
      code: error.code,
      message: error.message,
      details: error.details,
      retryable: error.retryable === true,
    })
  }
  if (!('result' in message)) throw invalid()
  return message.result
}

export async function request<T>(method: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  if (!bundled || !bridge) throw new Error('Open Planner on Android to use this action.')
  if (signal?.aborted) throw signal.reason
  const id = uid()
  const wire = JSON.stringify({ id, method, body })
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel)
  const timeout = window.setTimeout(
    () => controller.abort(new Error('No response from this phone. Check your changes and retry.')),
    60_000,
  )
  try {
    const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
      pending.set(id, resolve)
      controller.signal.onabort = () => reject(controller.signal.reason)
      if (wire.length <= chunkSize) return bridge.postMessage(wire)
      // Android counts offsets in UTF-16 units. Keep surrogate pairs together.
      for (let offset = 0; offset < wire.length;) {
        let end = Math.min(offset + chunkSize, wire.length)
        const last = wire.charCodeAt(end - 1)
        if (last >= 0xd800 && last <= 0xdbff) end--
        bridge.postMessage(
          JSON.stringify({ id, chunk: wire.slice(offset, end), offset, done: end === wire.length }),
        )
        offset = end
      }
    })
    return (await read(id, reply, controller.signal)) as T
  } finally {
    signal?.removeEventListener('abort', cancel)
    pending.delete(id)
    window.clearTimeout(timeout)
  }
}

export function refresh() {
  if (bundled) void request('refresh').catch(() => {})
  else window.PlannerAndroid?.refresh()
}

export function requestShare() {
  if (bundled) void request('requestShare').catch(() => {})
  else window.PlannerAndroid?.requestShare?.()
}
