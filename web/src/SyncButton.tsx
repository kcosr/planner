import { memo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  ChevronRight,
  CircleAlert,
  CloudCheck,
  CloudOff,
  Copy,
  RefreshCw,
  Smartphone,
  UploadCloud,
} from 'lucide-react'
import { ApiError } from './api'
import { Confirm, Dialog, IconButton } from './app/ui'
import { clock, fromISO } from './calendar'
import { ChecklistSteps } from './checklistField'
import { nameIssue } from './catalogNames'
import { repeatLabel } from './deadlines'
import { bundled, onChange, pairedOrigin, request } from './offline'
import type { Snapshot } from './records'
import { useLibrary, useSettingsData } from './store'
import './sync.css'

type Data = Pick<Snapshot, 'items' | 'lists' | 'views' | 'tags' | 'settings'>
type Conflict = {
  id: string
  code: string
  action: string
  title: string
  reason: string
  order_summary: string | null
  fields: string[]
  limit: 'removed' | 'superseded' | null
  waiting_list: string | null
  later_snooze: number | null
  review_seq: number
  original: Data
  phone: Data
  server: Data
}
export const connectionLabels = { local: 'Home', tailscale: 'Tailscale' }
type Connection = keyof typeof connectionLabels
type Status = {
  pending: number
  blocked: number
  conflicts: Conflict[]
  in_flight?: boolean
  awaiting_pull?: boolean
  lastSync: number
  lastBackup?: number
  problem: string
  syncing: boolean
  enabled: boolean
  through: number
} & (
  | { mode: 'local' | 'join' }
  | { mode: 'paired'; origin: string; connection: Connection; twoAddresses: boolean; switching: boolean }
)

const count = (v: number) => Number.isSafeInteger(v) && v >= 0
const timestamp = (v: number) => count(v) && Number.isFinite(new Date(v).getTime())
const strings = (v: string[]) => Array.isArray(v) && v.every((s) => typeof s === 'string')
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Could not reach Planner on this phone. Try again.'

function validData(data: Data) {
  return (
    data &&
    object(data.settings) &&
    [data.lists, data.tags, data.views].every(
      (rows) =>
        Array.isArray(rows) &&
        rows.every((row) => row && typeof row.id === 'string' && typeof row.name === 'string'),
    ) &&
    data.lists.every((l) => typeof l.color === 'string') &&
    Array.isArray(data.items) &&
    data.items.every(
      (item) =>
        item &&
        strings([item.id, item.title, item.list, item.notes, item.url, item.due_alert, item.timing]) &&
        (item.due === null || typeof item.due === 'string') &&
        (item.estimate_minutes === undefined || count(item.estimate_minutes)) &&
        strings(item.tags) &&
        Array.isArray(item.checklist) &&
        item.checklist.every((s) => s && strings([s.id, s.title]) && typeof s.done === 'boolean') &&
        [item.done, item.event, item.focus].every((value) => typeof value === 'boolean') &&
        (item.due_repeat === null || (object(item.due_repeat) && typeof item.due_repeat.every === 'string')) &&
        Array.isArray(item.completions) &&
        item.completions.every((c) => c && strings([c.id, c.due, c.completed_on, c.next_due])) &&
        Array.isArray(item.plans) &&
        item.plans.every(
          (p) =>
            p &&
            strings([p.id, p.day, p.alert]) &&
            (p.start === null || count(p.start)) &&
            typeof p.finished === 'boolean' &&
            count(p.minutes) &&
            strings(p.skip) &&
            [p.repeat, p.carry, p.until].every((s) => s === null || typeof s === 'string'),
        ),
    )
  )
}

function validConflict(c: Conflict) {
  return (
    c &&
    strings([c.id, c.code, c.action, c.title, c.reason]) &&
    !!c.id &&
    !!c.action &&
    strings(c.fields) &&
    [null, 'removed', 'superseded'].includes(c.limit) &&
    count(c.review_seq) &&
    validData(c.original) &&
    validData(c.phone) &&
    validData(c.server)
  )
}

// Keep the toolbar, Settings and the copyable MCP endpoint on one status.
// Never publish an older address after an invalidation during a large read.
let current: { status?: Status; error?: string } = {}
const listeners = new Set<() => void>()
let unsubscribe: () => void
let loading: Promise<void> | undefined
let again = false
function reload() {
  if (loading) again = true
  else loading = readLatest()
  return loading
}
async function readLatest() {
  do {
    again = false
    try {
      const status = await request<Status>('status')
      if (again || !listeners.size) continue
      const origin = pairedOrigin(status)
      if (
        !status ||
        !['local', 'paired', 'join'].includes(status.mode) ||
        (status.mode === 'paired' &&
          // Damaged address storage leaves the local queue and reviews usable.
          ((!origin && !(status.origin === '' && status.problem && !status.twoAddresses)) ||
            typeof status.connection !== 'string' ||
            !Object.hasOwn(connectionLabels, status.connection) ||
            typeof status.twoAddresses !== 'boolean' ||
            typeof status.switching !== 'boolean')) ||
        !count(status.pending) ||
        !count(status.blocked) ||
        !Array.isArray(status.conflicts) ||
        !timestamp(status.lastSync) ||
        (status.lastBackup !== undefined && !timestamp(status.lastBackup)) ||
        !timestamp(status.through) ||
        typeof status.enabled !== 'boolean' ||
        typeof status.syncing !== 'boolean' ||
        [status.in_flight, status.awaiting_pull].some(
          (value) => value !== undefined && typeof value !== 'boolean',
        ) ||
        typeof status.problem !== 'string'
      )
        throw new Error('Could not read sync status. Retry or check phone settings.')
      current = { status: status.mode === 'paired' ? { ...status, origin } : status }
    } catch (e) {
      if (again || !listeners.size) continue
      current = { ...current, error: message(e) }
    }
    for (const notify of listeners) notify()
  } while (again && listeners.size)
  loading = undefined
}
function subscribe(notify: () => void) {
  if (!bundled) return () => {}
  listeners.add(notify)
  if (listeners.size === 1) {
    unsubscribe = onChange(reload)
    void reload()
  }
  return () => {
    listeners.delete(notify)
    if (!listeners.size) {
      unsubscribe()
      current = {}
    }
  }
}

export function usePhoneStatus() {
  return useSyncExternalStore(subscribe, () => current)
}

const localDate = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
function summary(s?: Status, error?: string, selecting?: Connection) {
  if (error) return { Icon: CircleAlert, label: 'Status unavailable', short: 'Retry' }
  if (!s) return { Icon: RefreshCw, label: 'Checking sync…' }
  const switching = selecting ?? (s.mode === 'paired' && s.switching ? s.connection : undefined)
  if (switching)
    return { Icon: RefreshCw, label: 'Switching to ' + connectionLabels[switching] + '…', short: 'Switching' }
  const n = s.conflicts.length
  if (n)
    return {
      Icon: CircleAlert,
      label: n + (n === 1 ? ' needs review' : ' need review'),
      short: 'Review',
      badge: n,
    }
  if (s.blocked) return { Icon: CircleAlert, label: s.blocked + ' blocked', short: 'Blocked', badge: s.blocked }
  if (s.mode === 'local') return { Icon: Smartphone, label: 'Phone only' }
  if (s.mode === 'join') return { Icon: Smartphone, label: 'Import waiting for review', short: 'Import' }
  if (s.syncing) return { Icon: RefreshCw, label: 'Syncing', short: 'Syncing' }
  if (s.problem)
    return {
      Icon: CloudOff,
      label: 'Offline' + (s.pending ? ' · ' + s.pending + ' pending' : ''),
      short: 'Offline',
      badge: s.pending,
    }
  if (s.pending) return { Icon: UploadCloud, label: s.pending + ' pending', short: 'Pending', badge: s.pending }
  if (!s.lastSync) return { Icon: RefreshCw, label: 'Waiting for first sync', short: 'Waiting' }
  return {
    Icon: CloudCheck,
    label:
      'Synced at ' + new Date(s.lastSync).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
  }
}

export function PhoneSettings({
  label,
  method = 'settings',
}: {
  label: string
  method?: 'settings' | 'addresses'
}) {
  const [error, setError] = useState('')
  return (
    <>
      <button
        className={method === 'addresses' ? 'addressLink' : 'border'}
        onClick={() => {
          setError('')
          void request(method).catch((e) => setError(message(e)))
        }}
      >
        {method === 'settings' && <Smartphone />}
        {label}
        {method === 'addresses' && <ChevronRight />}
      </button>
      {error && (
        <small className="danger" role="alert">
          {error}
        </small>
      )}
    </>
  )
}

export function PhoneAddresses() {
  const { status } = usePhoneStatus()
  return status?.mode === 'paired' ? <PhoneSettings label="Server addresses" method="addresses" /> : null
}

export function SyncButton() {
  return bundled ? <SyncControl /> : null
}
export function SyncControl({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
  const { status, error } = usePhoneStatus()
  const [open, setOpen] = useState(false)
  function show(value: boolean) {
    setOpen(value)
    onOpenChange?.(value)
  }
  const { Icon, label, short, badge } = summary(status, error)
  const title = 'Sync details · ' + label
  return (
    <>
      <button
        type="button"
        className={'syncControl' + (Icon === CircleAlert ? ' danger' : '')}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        <Icon />
        <span className="syncFull">Sync details · {label}</span>
        {short && <span className="syncShort">{short}</span>}
        {!!badge && <span className="syncCount">{badge > 99 ? '99+' : badge}</span>}
      </button>
      {open &&
        createPortal(<SyncDetails status={status} error={error} close={() => show(false)} />, document.body)}
    </>
  )
}

function SyncDetails({ status: s, error, close }: { status?: Status; error?: string; close: () => void }) {
  const [action, setAction] = useState<Connection | 'refresh'>()
  const attempt = useRef(0)
  const [failure, setFailure] = useState('')
  const [review, setReview] = useState<Conflict>()
  const selecting = action === 'refresh' ? undefined : action
  const active = selecting ?? (s?.mode === 'paired' ? s.connection : undefined)
  const switching = !!selecting || (s?.mode === 'paired' && s.switching)
  const { label, Icon } = summary(s, error, selecting)
  async function sync(connection?: Connection) {
    // A second choice can interrupt a stalled sync. Its reply owns the UI.
    const current = ++attempt.current
    setAction(connection ?? 'refresh')
    setFailure('')
    try {
      if (connection) {
        if ((await request('selectAddress', { connection })) !== true)
          throw new Error('Could not change the server address. Check the saved addresses and try again.')
      } else await request('refresh')
    } catch (e) {
      if (current === attempt.current) setFailure(message(e))
    } finally {
      await reload()
      if (current === attempt.current) setAction(undefined)
    }
  }
  const latest = review && s?.conflicts.find((c) => c?.id === review.id && validConflict(c))
  return (
    <Dialog title="Sync details" close={close} locked={!!review}>
      <div className="stack syncDetails">
        <div>
          <div className="row">
            <h3 role="status" className="row grow">
              <Icon />
              {Icon === CloudCheck ? 'Up to date' : label}
            </h3>
            {s?.mode === 'paired' && (
              <button
                className="border"
                onClick={() => void sync()}
                disabled={!!action || s.syncing || s.switching}
              >
                <RefreshCw /> Sync now
              </button>
            )}
          </div>
          {s?.mode === 'paired' && s.origin && !error && s.connection === active && (
            <>
              {!switching && <small>Using {connectionLabels[s.connection]}</small>}
              <small>{s.origin}</small>
            </>
          )}
        </div>
        {error && (
          <>
            <p role="alert" className="notice error">
              {error}
            </p>
            <button className="border" onClick={reload}>
              Retry status
            </button>
          </>
        )}
        {failure && (
          <p role="alert" className="notice error">
            {failure}
          </p>
        )}
        {s?.problem && !switching && !error && (
          <p role="alert" className="notice error">
            {s.problem}
          </p>
        )}
        {s?.mode === 'paired' && (
          <>
            {s.twoAddresses && !error && (
              <section className="stack compact">
                <h3 id="connection-heading">Connection</h3>
                <div className="segment" role="group" aria-labelledby="connection-heading">
                  {(['local', 'tailscale'] as const).map((connection) => (
                    <button
                      key={connection}
                      aria-pressed={connection === active}
                      onClick={() => {
                        if (connection !== active) void sync(connection)
                      }}
                    >
                      {connection === active && <Check aria-hidden />}
                      {connectionLabels[connection]}
                    </button>
                  ))}
                </div>
                <small>
                  {s.problem && !switching
                    ? 'Switch to ' +
                      connectionLabels[active === 'local' ? 'tailscale' : 'local'] +
                      ' or retry with Sync now.'
                    : 'Planner keeps using this address until you switch.'}
                </small>
              </section>
            )}
            <PhoneSettings label="Server addresses" method="addresses" />
          </>
        )}
        {s?.mode === 'local' && (
          <p>Changes stay on this phone. Use phone settings to make an encrypted backup or connect to a server.</p>
        )}
        {s?.mode === 'join' && (
          <p>Review the import in phone settings before sharing this plan with the server.</p>
        )}
        {s?.mode === 'paired' && (
          <div className="stack compact">
            <p>Last successful sync · {s.lastSync ? localDate(s.lastSync) : 'Never'}</p>
            <p>
              {s.pending} pending · {s.blocked} blocked · {s.conflicts.length} to review
            </p>
            {s.in_flight && <small>Waiting for the server to confirm a submitted change.</small>}
            {s.awaiting_pull && <small>Waiting to download accepted changes.</small>}
            {!!s.blocked && <small>Blocked changes are waiting for earlier changes to be resolved.</small>}
            {!!s.pending && (
              <small>Unsynced changes are saved on this phone. Back them up before removing Planner.</small>
            )}
          </div>
        )}
        {!!s?.conflicts.length && (
          <section className="stack compact">
            <h3>Resolve differences</h3>
            {s.conflicts.map((c, i) =>
              validConflict(c) ? (
                <button
                  key={c.id}
                  className="border syncDifference"
                  disabled={!!error}
                  onClick={() => setReview(c)}
                >
                  <span className="grow">
                    {c.title}
                    <small>{c.reason}</small>
                  </span>
                  <ChevronRight />
                </button>
              ) : (
                <p key={i} className="notice error" role="alert">
                  Could not read this difference. Sync again or check phone settings.
                </p>
              ),
            )}
          </section>
        )}
        {s && (
          <div>
            <h3>Reminders on this phone</h3>
            <small>
              {!s.enabled
                ? 'Paused'
                : s.through
                  ? 'Schedule through ' + localDate(s.through)
                  : 'Schedule unavailable'}
            </small>
          </div>
        )}
        <div className="stack compact">
          {s &&
            (s.lastBackup ? (
              <small>Last phone backup · {localDate(s.lastBackup)}</small>
            ) : (
              s.mode !== 'paired' && <small>Only copy on this phone</small>
            ))}
          <PhoneSettings label="Phone settings and encrypted backup" />
        </div>
      </div>
      {review && (
        <Review
          conflict={review}
          latest={error ? undefined : latest}
          refresh={setReview}
          close={() => setReview(undefined)}
        />
      )}
    </Dialog>
  )
}

type Version = 'original' | 'phone' | 'server'
const versions = { original: 'Original', phone: 'This phone', server: 'Server' }
const collections = ['items', 'lists', 'tags', 'views'] as const
function removed(from: Data, to: Data) {
  return collections.some((key) => {
    const ids = new Set(to[key].map((r) => r.id))
    return from[key].some((r) => !ids.has(r.id))
  })
}
function fieldName(field: string) {
  const path = field.split('/')
  if (path[0] === 'alarm') return 'Reminder'
  if (path[0] === 'settings') return path.at(-1)!.replaceAll('_', ' ')
  if (path[1] === 'day') return 'Day list order · ' + path[2]
  if (path[1] === 'plan') return path[3] === 'order' ? 'Day list order' : 'Schedule and reminders'
  if (path[1] === 'step')
    return path[3] === 'order' ? 'Checklist order' : path[3] === 'done' ? 'Checked steps' : 'Checklist steps'
  if (path[1] === 'tag') return 'Tags'
  if (path[1] === 'focus') return 'Star'
  if (path[1] === 'estimate_minutes') return 'Estimated effort'
  if (path[1] === 'deadline') return 'Deadline or completion'
  if (path[1] === 'completion') return 'Completion history'
  if (path.length === 1 && field.length === 36) return 'Whole record'
  const label = (path[1] || field).replaceAll('_', ' ')
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function Notes({ notes, label }: { notes: string; label: string }) {
  const [notice, setNotice] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  return (
    <div className="stack compact">
      <div className="row">
        <small className="grow">Notes {notice && <span role="status">· {notice}</span>}</small>
        <IconButton
          label={'Copy notes · ' + label}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(notes)
              setNotice('Copied')
            } catch {
              field.current?.focus()
              field.current?.select()
              setNotice('Selected. Use Copy.')
            }
          }}
        >
          <Copy />
        </IconButton>
      </div>
      <textarea ref={field} aria-label={'Notes · ' + label} readOnly rows={3} value={notes} />
    </div>
  )
}

// A long history is mostly identical. Show the entries the versions disagree on.
function SyncHistory({ item, conflict }: { item: Data['items'][number]; conflict: Conflict }) {
  if (!item.completions.length) return null
  const versions = [conflict.original, conflict.phone, conflict.server].map(
    (data) => data.items.find((i) => i.id === item.id)?.completions ?? [],
  )
  const differs = item.completions.filter(
    (c) =>
      !versions.every((entries) =>
        entries.some((e) => e.id === c.id && e.completed_on === c.completed_on && e.next_due === c.next_due),
      ),
  )
  return (
    <p>
      {item.completions.length === 1 ? 'Completed once' : 'Completed ' + item.completions.length + ' times'}
      {differs.slice(-5).map((c) => (
        <small key={c.id}>
          Completed {c.completed_on} · Due {c.due} · Then due {c.next_due}
        </small>
      ))}
    </p>
  )
}

const VersionCard = memo(function VersionCard({ conflict, source }: { conflict: Conflict; source: Version }) {
  const data = conflict[source]
  const { catalog } = useLibrary()
  const settings = { ...useSettingsData(), ...data.settings }
  const defaults = typeof settings.defaults === 'string' ? settings.defaults : '0'
  const dueTime = typeof settings.due_time === 'string' ? settings.due_time : '09:00'
  const label = versions[source]
  const missing = source !== 'original' && removed(conflict.original, data)
  const empty = !collections.some((key) => data[key].length) && !Object.keys(data.settings).length
  const [details, show] = useState(false)
  return (
    <section className={'syncVersion stack compact ' + source}>
      <h3>{label}</h3>
      {missing ? (
        <p className="danger">A record was deleted. Its reminders stop with it.</p>
      ) : (
        empty && <small>No matching records or settings.</small>
      )}
      {data.items.map((item) => {
        const list = data.lists.find((l) => l.id === item.list) ?? catalog.lists.find((l) => l.id === item.list)
        return (
          <article key={item.id} className="stack compact">
            <div>
              <strong>{item.title}</strong>
              <small>
                {item.event ? 'Appointment' : item.done ? 'Completed task' : 'Open task'}
                {item.focus && ' · Starred'} · {list?.name ?? 'Missing list · ' + item.list}
              </small>
              {!!item.tags.length && (
                <small>
                  {item.tags
                    .map(
                      (id) =>
                        '#' +
                        (data.tags.find((t) => t.id === id)?.name ??
                          catalog.tags.find((t) => t.id === id)?.name ??
                          id),
                    )
                    .join(' ')}
                </small>
              )}
            </div>
            {item.url && <p>{item.url}</p>}
            {item.notes && <Notes notes={item.notes} label={label} />}
            {!!item.checklist.length && <ChecklistSteps steps={item.checklist} />}
            {item.estimate_minutes !== undefined ? (
              <p>Estimated effort · {item.estimate_minutes} min</p>
            ) : (
              conflict.fields.includes(item.id + '/estimate_minutes') && <p>No estimate</p>
            )}
            {item.due && (
              <p>
                Due {item.due}
                {item.due_repeat && ' · ' + repeatLabel(item.due_repeat, fromISO(item.due))}
                <small>
                  {item.due_alert
                    ? 'Reminder at ' +
                      dueTime +
                      (item.due_alert === 'before' ? ' the day before' : ' on the due date')
                    : 'No due reminder'}
                </small>
              </p>
            )}
            <SyncHistory item={item} conflict={conflict} />
            {item.plans.map((p) => {
              const lead = p.alert || item.timing || defaults
              const reminder =
                p.start === null
                  ? p.alert
                  : lead === 'off'
                    ? ''
                    : lead
                        .split(',')
                        .map((m) => (m === '0' ? 'At start' : m + ' min before'))
                        .join(' + ')
              return (
                <div key={p.id} className="syncPlan">
                  {p.day} · {p.start === null ? 'Day list' : clock(p.start) + '–' + clock(p.start + p.minutes)}
                  {p.finished && ' · Finished'}
                  {p.repeat && (
                    <small>
                      Repeats {p.repeat}
                      {p.until && ' through ' + p.until}
                      {!!p.skip.length && ' · Except ' + p.skip.join(', ')}
                    </small>
                  )}
                  <small>
                    {reminder ? 'Reminder · ' + reminder : 'No reminder'}
                    {p.carry && ' · Day reminder at ' + p.carry}
                  </small>
                </div>
              )
            })}
            {!item.plans.length && <small>Unscheduled</small>}
          </article>
        )
      })}
      {data.lists.map((l) => (
        <p key={l.id}>
          List · {l.name} · {l.color || 'Automatic color'}
        </p>
      ))}
      {data.tags.map((t) => (
        <p key={t.id}>Tag · #{t.name}</p>
      ))}
      {data.views.map((v) => (
        <div key={v.id}>
          <p>Saved view · {v.name}</p>
          <pre>{JSON.stringify(v, null, 2)}</pre>
        </div>
      ))}
      {Object.entries(data.settings).map(([k, v]) => (
        <div key={k}>
          <b>{fieldName('settings/' + k)}</b>
          {k === 'reminder_overrides' && object(v) ? (
            Object.entries(v).map(([id, change]) => (
              <p key={id}>
                {object(change) && change.at === null
                  ? 'Dismissed'
                  : object(change) && typeof change.at === 'number' && timestamp(change.at)
                    ? 'Snoozed until ' + localDate(change.at) + ' (phone time)'
                    : 'Unknown reminder change'}
                <small>{id}</small>
              </p>
            ))
          ) : (
            <pre>{JSON.stringify(v, null, 2)}</pre>
          )}
        </div>
      ))}
      {!empty && (
        <details onToggle={(e) => show(e.currentTarget.open)}>
          <summary>All record details</summary>
          {details && <pre>{JSON.stringify(data, null, 2)}</pre>}
        </details>
      )}
    </section>
  )
})

type Choice = 'phone' | 'server' | 'copy' | 'edit'
type Overrides = Partial<Record<'title' | 'notes' | 'url' | 'name' | 'list_id', string>>
type Deadline = { task_id?: string; due: string; day: string; start?: string }
function deadlineWarning(e: unknown) {
  if (!(e instanceof ApiError) || e.problem.code !== 'deadline_warning' || !object(e.problem.details)) return
  const value = e.problem.details.confirm_past_due
  if (
    object(value) &&
    typeof value.due === 'string' &&
    typeof value.day === 'string' &&
    (value.start == null || typeof value.start === 'string')
  )
    return value as Deadline
}

function Review({
  conflict: c,
  latest,
  refresh,
  close,
}: {
  conflict: Conflict
  latest?: Conflict
  refresh: (next: Conflict) => void
  close: () => void
}) {
  const { catalog } = useLibrary()
  const settings = useSettingsData()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [choice, choose] = useState<Choice>()
  const [draft, edit] = useState<Overrides>({})
  const [decisions, warn] = useState<Deadline[]>()
  const warning = decisions?.at(-1)
  const warningTask =
    warning &&
    (c.server.items.find((i) => i.id === warning.task_id) ?? c.phone.items.find((i) => i.id === warning.task_id))
  const [discard, askDiscard] = useState(false)
  const stale = latest?.review_seq !== c.review_seq
  // Import review includes mapped server records. Let the engine copy the
  // original import as a unit without applying a single name or list to every row.
  const isImport = c.action === 'import'
  const item = !isImport && c.phone.items.length === 1 ? c.phone.items[0] : undefined
  const named = [...c.phone.lists, ...c.phone.tags, ...c.phone.views]
  const name = !isImport && named.length === 1 && !c.phone.items.length ? named[0].name : undefined
  const kind = c.phone.lists.length ? 'lists' : c.phone.views.length ? 'views' : 'tags'
  const proposedName =
    name !== undefined && (choice === 'edit' || choice === 'copy') ? (draft.name ?? name) : undefined
  // Copies resolve same-type collisions automatically. Built-in names remain reserved.
  const issue =
    proposedName !== undefined &&
    kind !== 'tags' &&
    nameIssue(kind, proposedName, choice === 'edit' ? catalog : undefined, named[0].id)
  // Deleting a child also needs an explicit warning when the parent survives.
  const deletedChildren = c.original.items.flatMap((old) => {
    const proposed = c.phone.items.find((i) => i.id === old.id)
    const current = c.server.items.find((i) => i.id === old.id)
    if (!proposed || !current) return []
    const steps = new Set(proposed.checklist.map((s) => s.id))
    const history = new Set(proposed.completions.map((h) => h.id))
    const originalSteps = new Set(old.checklist.map((s) => s.id))
    const originalHistory = new Set(old.completions.map((h) => h.id))
    const plans = new Set(proposed.plans.map((p) => p.id))
    const originalPlans = new Set(old.plans.map((p) => p.id))
    return [
      ...current.checklist
        .filter((s) => originalSteps.has(s.id) && !steps.has(s.id))
        .map((s) => 'step “' + s.title + '”'),
      ...current.completions
        .filter((h) => originalHistory.has(h.id) && !history.has(h.id))
        .map((h) => 'completion on ' + h.completed_on),
      ...current.plans
        .filter((p) => originalPlans.has(p.id) && !plans.has(p.id))
        .map((p) => {
          const kind = current.event ? 'appointment' : p.start === null ? 'Day entry' : 'session'
          const label = p.repeat ? p.repeat + ' ' + kind + ' series starting ' : kind + ' on '
          const time = p.start === null ? '' : ' at ' + clock(p.start)
          return label + p.day + time + ' for “' + current.title + '”'
        }),
    ]
  })
  const deletes = removed(c.original, c.phone) || deletedChildren.length > 0
  const deleting = deletes && (choice === 'phone' || choice === 'edit')
  const destinations = catalog.lists.filter((l) => l.id !== c.waiting_list)
  const lostList = !isImport && c.phone.items.some((i) => !destinations.some((l) => l.id === i.list))
  const knownTags = new Set([...catalog.tags, ...c.phone.tags].map((t) => t.id))
  const lostTag = !isImport && c.phone.items.some((i) => i.tags.some((id) => !knownTags.has(id)))
  const deletedOnServer = removed(c.original, c.server) && !deletes
  const canCopy = isImport || !!c.phone.items.length || !!named.length
  const canApply = !deletedOnServer && !c.limit && !c.later_snooze && c.code !== 'day_entry_exists'
  const canEdit = canApply && (!!item || name !== undefined)
  const mayMove =
    item && (!c.original.items.some((i) => i.id === item.id) || c.fields.some((f) => f.endsWith('/list')))
  const target = draft.list_id ?? item?.list
  const validList = destinations.some((l) => l.id === target)
  const dirty = Object.keys(draft).length > 0
  const cancel = () => (dirty ? askDiscard(true) : close())
  const choices: [Choice, string, string][] = []
  if (canApply && !lostList && !lostTag)
    choices.push([
      'phone',
      isImport ? 'Retry import' : 'Use this phone',
      isImport
        ? 'Try the original import with the current server destinations.'
        : deletes
          ? deletedChildren.length
            ? 'Remove the specified entries from the server.'
            : 'Delete the changed record and its reminders on the server.'
          : 'Apply the phone change to the current server version.',
    ])
  choices.push([
    'server',
    'Use server',
    isImport
      ? 'Discard the entire pending import and keep the server plan.'
      : 'Discard this phone change and keep the server version.',
  ])
  if (canEdit)
    choices.push([
      'edit',
      'Edit a combined version',
      'Start with the phone change. Only fields you edit here will override it.',
    ])
  if (canCopy)
    choices.push([
      'copy',
      'Save a copy',
      isImport
        ? 'Copy the entire import with new IDs and update its references. Planner adds “(phone)” and a number if needed when two lists, two tags or two saved views share a name.'
        : c.phone.items.length > 1
          ? 'Keep the server versions and create a separate copy of every task in this group.'
          : 'Keep the server version and copy the phone records with new identifiers.',
    ])
  const needList = (choice === 'edit' && mayMove) || (choice === 'copy' && (!!item || lostList))
  const overrides = item
    ? { title: draft.title, notes: draft.notes, url: draft.url, list_id: mayMove ? draft.list_id : undefined }
    : { name: draft.name?.trim() }
  const edited = Object.values(overrides).some((v) => v !== undefined)
  const disabled =
    busy ||
    stale ||
    !choice ||
    !!issue ||
    proposedName?.trim() === '' ||
    (needList && !validList) ||
    (choice === 'edit' && !edited)

  async function apply(confirmed: Deadline[] = []) {
    if (disabled) return
    setBusy(true)
    setError('')
    warn(undefined)
    try {
      await request('resolve', {
        id: c.id,
        choice,
        review_seq: c.review_seq,
        ...(choice === 'edit'
          ? overrides
          : choice === 'copy' && !isImport
            ? { list_id: needList ? target : undefined, name: name && draft.name?.trim() }
            : {}),
        ...(confirmed.length && { confirm_past_due: confirmed }),
      })
      close()
      void reload()
    } catch (e) {
      const deadline = deadlineWarning(e)
      if (deadline) warn([...confirmed, deadline])
      else {
        setError(message(e))
        void reload()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title="Resolve differences" locked={busy || (!!warning && !stale) || discard} close={cancel} large>
      <div className="stack syncReview">
        <div>
          <h3>{c.title}</h3>
          <p>{c.reason}</p>
          {c.order_summary && <p>{c.order_summary}</p>}
          {c.later_snooze != null && (
            <p>
              The reminder was already snoozed to{' '}
              {new Date(c.later_snooze).toLocaleString(undefined, {
                timeZone: typeof settings.zone === 'string' ? settings.zone : 'UTC',
              })}
              . The earlier phone time cannot replace it. Choose Use server to keep the later time.
            </p>
          )}
          {lostList && (
            <p>
              The original list is gone. Choose a destination when saving a copy
              {c.phone.items.length > 1 ? ' of the whole group' : ''}.
            </p>
          )}
          {lostTag && <p>Saving a copy preserves the tasks without the deleted tags.</p>}
          {c.limit && !deletedOnServer && (
            <p>
              {c.limit === 'removed'
                ? 'The server removed a completion that this change corrects.'
                : 'This task was completed again after the completion that this change corrects.'}{' '}
              Keep the server version, or save the phone’s task and history as a copy.
            </p>
          )}
          {!isImport && c.phone.items.length > 1 && (
            <p>Your choice applies to all {c.phone.items.length} tasks in this group.</p>
          )}
          {!!c.fields.length && <small>Phone changes · {[...new Set(c.fields.map(fieldName))].join(', ')}</small>}
          <small>Calendar times · {typeof settings.zone === 'string' ? settings.zone : 'UTC'}</small>
        </div>
        <div className="syncVersions">
          {(Object.keys(versions) as Version[]).map((source) => (
            <VersionCard key={source} source={source} conflict={c} />
          ))}
        </div>
        <fieldset className="stack compact" disabled={busy}>
          <legend>Choose a result</legend>
          {choices.map(([value, title, help]) => (
            <label key={value} className="syncChoice">
              <input
                type="radio"
                name="resolution"
                checked={choice === value}
                onChange={() => {
                  choose(value)
                  setError('')
                }}
              />
              <span>
                {title}
                <small>{help}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {choice === 'edit' && item && (
          <>
            <label>
              Title
              <input
                disabled={busy}
                value={draft.title ?? item.title}
                onChange={(e) => edit({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              Notes
              <textarea
                aria-label="Notes"
                disabled={busy}
                rows={6}
                value={draft.notes ?? item.notes}
                onChange={(e) => edit({ ...draft, notes: e.target.value })}
              />
            </label>
            <label>
              URL
              <input
                disabled={busy}
                value={draft.url ?? item.url}
                onChange={(e) => edit({ ...draft, url: e.target.value })}
              />
            </label>
          </>
        )}
        {proposedName !== undefined && (
          <>
            <label>
              {kind === 'lists' ? 'List name' : kind === 'views' ? 'Saved view name' : 'Tag name'}
              <input
                disabled={busy}
                value={proposedName}
                onChange={(e) => edit({ ...draft, name: e.target.value })}
              />
            </label>
            {issue && <small className="danger">{issue}</small>}
          </>
        )}
        {needList && (
          <label>
            Destination list
            <select
              value={validList ? target : ''}
              disabled={busy}
              onChange={(e) => edit({ ...draft, list_id: e.target.value })}
            >
              {!validList && (
                <option value="" disabled>
                  Choose a list
                </option>
              )}
              {destinations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {stale && (
          <div className="stack compact" role="alert">
            <p>
              {latest
                ? 'This change was updated. Compare the new versions before applying. Your edits will stay here.'
                : 'This difference is no longer available. Close and check sync details.'}
            </p>
            {latest && (
              <button
                className="border"
                onClick={(e) => {
                  refresh(latest)
                  warn(undefined)
                  choose(undefined)
                  setError('')
                  e.currentTarget.closest('dialog')?.scrollTo(0, 0)
                }}
              >
                Review latest versions
              </button>
            )}
          </div>
        )}
        {deleting && deletedChildren.length > 0 && (
          <p className="danger" role="alert">
            The server will permanently delete {deletedChildren.join(', ')}.
          </p>
        )}
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button disabled={busy} onClick={cancel}>
            Decide later
          </button>
          <button
            disabled={disabled}
            className={'primary' + (deleting ? ' danger' : '')}
            onClick={() => void apply()}
          >
            {busy
              ? 'Applying…'
              : deleting
                ? 'Delete on server'
                : choice === 'server'
                  ? isImport
                    ? 'Discard import'
                    : 'Discard phone change'
                  : 'Apply choice'}
          </button>
        </div>
      </div>
      {warning && !stale && (
        <Confirm
          key={decisions?.length}
          locked={busy}
          title="Work past the deadline"
          body={
            <>
              {warningTask && <b>{warningTask.title} · </b>}
              This schedule starts on {warning.day}
              {warning.start && ' at ' + warning.start} and includes work after {warning.due}. Keep the deadline
              and schedule anyway?
            </>
          }
          action="Schedule anyway"
          onAccept={() => void apply(decisions)}
          close={() => warn(undefined)}
        />
      )}
      {discard && (
        <Confirm
          title="Discard your edits?"
          body="Your comparison edits will be lost. Both proposals will remain available for review."
          action="Discard edits"
          onAccept={close}
          close={() => askDiscard(false)}
        />
      )}
    </Dialog>
  )
}
