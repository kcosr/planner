import { compareIds, equivalent, library, type Library, type Snapshot } from './records.ts'

export const syncProtocol = 10
export type Versioned = Snapshot & { format: number; alarm_seq: number }
export type Pull = Versioned & {
  protocol: typeof syncProtocol
  after: number | null
  complete: true
  removed: Record<'items' | 'lists' | 'tags' | 'views' | 'settings', string[]>
}
export type Feed = {
  raw: Versioned
  library: Library
  byId: ReadonlyMap<string, Snapshot['items'][number]>
}
const byId = (a: { id: string }, b: { id: string }) => compareIds(a.id, b.id)
const byOrder = (a: { id: string; order?: number }, b: { id: string; order?: number }) =>
  (a.order ?? 0) - (b.order ?? 0) || byId(a, b)

// Both the canonical records and their display projection are sorted. Merge
// only changed rows, retaining all untouched objects and whole untouched arrays.
function merge<T extends { id: string }>(
  rows: T[],
  updated: T[],
  removed: string[],
  compare: (a: T, b: T) => number,
): T[] {
  if (!updated.length && !removed.length) return rows
  const replacements = new Set(removed)
  for (const row of updated) replacements.add(row.id)
  const changes = updated.slice().sort(compare)
  const next: T[] = []
  let n = 0
  for (const row of rows) {
    if (replacements.has(row.id)) continue
    while (n < changes.length && compare(changes[n], row) < 0) next.push(changes[n++])
    next.push(row)
  }
  while (n < changes.length) next.push(changes[n++])
  return next
}

export function snapshot(raw: Versioned): Feed {
  return { raw, library: library(raw), byId: new Map(raw.items.map((item) => [item.id, item])) }
}

// The phone returns a full working snapshot after any edit. Reuse converted
// task histories when the records and the names they refer to are unchanged.
// Equal revisions alone cannot prove equality across a local rebase.
export function phoneSnapshot(raw: Versioned, previous?: Feed): Feed {
  if (
    !previous ||
    raw.epoch !== previous.raw.epoch ||
    raw.device_id !== previous.raw.device_id ||
    !equivalent(raw.lists, previous.raw.lists) ||
    !equivalent(raw.tags, previous.raw.tags)
  )
    return snapshot(raw)
  const byId = new Map(raw.items.map((item) => [item.id, item]))
  const unchanged = new Map<string, Library['items'][number]>()
  for (const item of previous.library.items) {
    const next = byId.get(item.id)
    if (next && next.revision === item.revision && equivalent(next, previous.byId.get(item.id)))
      unchanged.set(item.id, item)
  }
  return { raw, library: library(raw, unchanged), byId }
}

export class PlannerUpdated extends Error {
  constructor() {
    super('Planner was updated. Reload to continue.')
  }
}

export function applyPull(previous: Feed | undefined, pull: Pull): Feed {
  const { protocol, complete, after, removed, ...data } = pull
  if (protocol !== syncProtocol) throw new PlannerUpdated()
  if (
    !complete ||
    !Number.isSafeInteger(data.format) ||
    !Number.isSafeInteger(data.seq) ||
    !Number.isSafeInteger(data.alarm_seq)
  )
    throw Error('Incomplete or unsupported Planner update. Reload to retry.')
  if (previous && (data.device_id !== previous.raw.device_id || data.epoch !== previous.raw.epoch))
    throw Error('The pairing has changed. Reload Planner.')
  if (after === null) return snapshot(data)
  if (!previous || data.format !== previous.raw.format || after !== previous.raw.seq || data.seq < after)
    throw Error('Planner updates arrived out of order. Reload to retry.')
  if (after === data.seq && data.alarm_seq === previous.raw.alarm_seq) return previous
  const old = previous.raw
  let settings = old.settings
  if (removed.settings.length || Object.keys(data.settings).length) {
    settings = { ...settings, ...data.settings }
    for (const key of removed.settings) delete settings[key]
  }
  const raw: Versioned = {
    ...data,
    settings,
    lists: merge(old.lists, data.lists, removed.lists, byOrder),
    tags: merge(old.tags, data.tags, removed.tags, byId),
    views: merge(old.views, data.views, removed.views, byId),
    items: merge(old.items, data.items, removed.items, (a, b) => compareIds(a.list, b.list) || byOrder(a, b)),
  }
  let index = previous.byId
  if (raw.items !== old.items) {
    const changed = new Map(index)
    for (const id of removed.items) changed.delete(id)
    for (const item of data.items) changed.set(item.id, item)
    index = changed
  }
  // Names are resolved through the catalog in both items and saved views.
  let projected = previous.library
  if (raw.lists !== old.lists || raw.tags !== old.tags) projected = library(raw)
  else if (raw.items !== old.items || raw.views !== old.views) {
    const updates = library({ ...raw, items: data.items })
    const rank = new Map(projected.lists.map((name, i) => [name, i]))
    const items = merge(
      projected.items,
      updates.items,
      removed.items,
      (a, b) => rank.get(a.list)! - rank.get(b.list)! || byOrder(a, b),
    )
    projected = { ...projected, items, views: raw.views === old.views ? projected.views : updates.views }
  }
  return { raw, library: projected, byId: index }
}

// A receipt or event is a target, never evidence that intervening rows have
// arrived. A signal with no sequence during a read warrants one more check.
export class Coordinator {
  private target = -1
  private check = false
  private full = false
  private active?: Promise<void>
  private stopped = false
  private cursor = -1
  private readonly pull: (full: boolean) => Promise<number>

  constructor(pull: (full: boolean) => Promise<number>) {
    this.pull = pull
  }

  stop() {
    this.stopped = true
  }

  reach(seq?: number, full = false): Promise<void> {
    if (this.stopped || (seq != null && seq <= this.cursor && !full && !this.full)) return Promise.resolve()
    if (seq == null) this.check = true
    else this.target = Math.max(seq, this.target)
    if (full) this.full = true
    return (this.active ??= this.run())
  }

  private async run() {
    try {
      while (!this.stopped && (this.full || this.check || this.target > this.cursor)) {
        const full = this.full
        this.check = this.full = false
        const requested = this.target
        try {
          const next = await this.pull(full)
          // A no-op can advertise an uncommitted candidate revision. Do not
          // spin on that target, or discard a higher one signalled during I/O.
          if (next === this.cursor && requested === this.target) this.target = next
          this.cursor = next
        } catch (error) {
          // A failed repair must not silently downgrade to an incremental read.
          this.full ||= full
          throw error
        }
      }
    } finally {
      this.active = undefined
    }
  }
}
