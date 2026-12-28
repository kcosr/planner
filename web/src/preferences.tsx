import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowUp,
  ArrowUpToLine,
  ArrowDown,
  Bell,
  BellOff,
  Check,
  Download,
  ChevronRight,
  Pin,
  PinOff,
  RotateCcw,
  SlidersHorizontal,
  CalendarDays,
  Tags,
  NotebookPen,
  Link2,
  ListChecks,
  Folder,
  Flag,
  CalendarClock,
  Clock3,
  Repeat,
  Plus,
  ListTodo,
  CheckCircle2,
  AlarmClock,
  X,
} from 'lucide-react'
import { bundled } from './offline'
import { SyncControl, PhoneAddresses, PhoneSettings } from './SyncButton'
import { Dialog, IconButton } from './app/ui'
import { Picker } from './picker'
import { type Item, type Plan } from './calendar'
import { useSettingsData, setPreference, useAlarms, actOnAlarm, type Alarm } from './store'

export const fields = {
  list: { label: 'List', Icon: Folder },
  deadline: { label: 'Deadline', Icon: Flag },
  notes: { label: 'Notes', Icon: NotebookPen },
  checklist: { label: 'Checklist', Icon: ListChecks },
  tags: { label: 'Tags', Icon: Tags },
  schedule: { label: 'Planned work', Icon: CalendarDays },
  timing: { label: 'Task reminders', Icon: Bell },
  url: { label: 'URL', Icon: Link2 },
  addToTop: { label: 'Add to top', Icon: ArrowUpToLine },
}
export type Field = keyof typeof fields
export const fieldNames = Object.keys(fields) as Field[]
export const calendarPanes = ['Day list', 'Both', 'Schedule'] as const
const scheduleFields = {
  placement: { label: 'Placement', Icon: ListTodo },
  repeat: { label: 'Repeat', Icon: Repeat },
  reminder: { label: 'Session or appointment reminder', Icon: Bell },
  freeTime: { label: 'Find free time', Icon: Clock3 },
  additional: { label: 'Additional sessions', Icon: Plus },
  defer: { label: 'Rescheduling shortcuts', Icon: CalendarClock },
  finished: { label: 'Session finished', Icon: CheckCircle2 },
}
export type ScheduleField = keyof typeof scheduleFields
const defaultSchedule: ScheduleField[] = ['placement']
type Layout = { order: Field[]; pinned: Field[]; schedulePins?: ScheduleField[] }
const starter: Layout = { order: fieldNames, pinned: ['list', 'deadline', 'notes', 'addToTop'] }
type Prefs = {
  shared: Layout
  desktop?: Layout
  phone?: Layout
  enabled: boolean
  defaults: string
  calendarPane: (typeof calendarPanes)[number]
  compact: boolean
  showListNames: boolean
  showTags: boolean
  showEstimates: boolean
  keepSidebarOpen: boolean
  singleKeys: boolean
  addToTop: boolean
  confirmDayRemoval: boolean
  confirmUnschedule: boolean
  due_time: string
  zone: string
}
// A rotation or a narrow desktop window shouldn't change tap protection.
const confirmTaps = !!window.PlannerAndroid || window.matchMedia('(pointer: coarse)').matches
const initial: Prefs = {
  shared: starter,
  enabled: true,
  defaults: '0',
  calendarPane: 'Both',
  compact: false,
  showListNames: true,
  showTags: true,
  showEstimates: false,
  keepSidebarOpen: false,
  singleKeys: true,
  addToTop: false,
  confirmDayRemoval: confirmTaps,
  confirmUnschedule: confirmTaps,
  due_time: '09:00',
  zone: 'UTC',
}
function useSettings(mobile: boolean) {
  const settings = { ...initial, ...useSettingsData() } as Prefs
  function patch(v: Partial<Prefs>) {
    for (const [key, value] of Object.entries(v)) void setPreference(key, value ?? null)
  }
  const device = mobile ? 'phone' : 'desktop'
  const custom = !!settings[device]
  const layout = settings[device] ?? settings.shared
  function editLayout(fields: Partial<Layout>) {
    patch({ [custom ? device : 'shared']: { ...layout, ...fields } })
  }
  function pin(field: Field) {
    editLayout({
      pinned: layout.pinned.includes(field) ? layout.pinned.filter((f) => f !== field) : [...layout.pinned, field],
    })
  }
  function order(field: Field, direction: number) {
    const next = layout.order.slice(),
      at = next.indexOf(field)
    next.splice(at, 1)
    next.splice(at + direction, 0, field)
    editLayout({ order: next })
  }
  const schedulePins = layout.schedulePins ?? defaultSchedule
  function pinSchedule(field: ScheduleField) {
    const next = schedulePins.includes(field) ? schedulePins.filter((f) => f !== field) : [...schedulePins, field]
    editLayout({ schedulePins: next.length === 1 && next[0] === 'placement' ? undefined : next })
  }
  return { settings, patch, custom, device, layout, pin, order, schedulePins, pinSchedule }
}
const Context = createContext<ReturnType<typeof useSettings> | null>(null)
export function Preferences({ mobile, children }: { mobile: boolean; children: ReactNode }) {
  const value = useSettings(mobile)
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export const usePreferences = () => useContext(Context)!
export function PinField({ field }: { field: Field }) {
  const { layout, pin } = usePreferences()
  return <PinButton label={fields[field].label} on={layout.pinned.includes(field)} toggle={() => pin(field)} />
}
function PinButton({ label, on, toggle }: { label: string; on: boolean; toggle: () => void }) {
  return (
    <IconButton
      className={'icon pinField' + (on ? ' activePin' : '')}
      aria-pressed={on}
      label={(on ? 'Unpin ' : 'Pin ') + label}
      onClick={toggle}
    >
      {on ? <Pin fill="currentColor" /> : <PinOff />}
    </IconButton>
  )
}
export function FieldSettings({ close }: { close: () => void }) {
  const { device, patch, custom, layout, order, schedulePins, pinSchedule } = usePreferences()
  const [undo, keep] = useState<{ layout: Layout; custom: boolean } | null>(null)
  return (
    <Dialog title="Customize task fields" close={close}>
      <div className="stack fieldSettings">
        <div className="segment kind">
          <button
            aria-pressed={!custom}
            onClick={() => {
              if (custom) keep({ layout, custom })
              patch({ [device]: undefined })
            }}
          >
            Shared layout
          </button>
          <button
            aria-pressed={custom}
            onClick={() => {
              if (!custom) patch({ [device]: layout })
            }}
          >
            This {device} only
          </button>
        </div>
        <small>
          {custom
            ? 'Changes apply to this ' + device + ' layout. Choose Shared layout to use the shared fields again.'
            : 'Used for both phone and desktop unless a device has its own layout.'}
        </small>
        <div>
          <h3>Quick editor</h3>
          <small>Pin the fields you use most. The others stay in More options. Title is always visible.</small>
        </div>
        <div className="fieldOrder">
          {layout.order.map((field, k) => {
            const { Icon, label } = fields[field]
            return (
              <div className="row" key={field}>
                <Icon />
                <b className="grow">{label}</b>
                <IconButton label={'Move ' + label + ' up'} disabled={!k} onClick={() => order(field, -1)}>
                  <ArrowUp />
                </IconButton>
                <IconButton
                  label={'Move ' + label + ' down'}
                  disabled={k === fieldNames.length - 1}
                  onClick={() => order(field, 1)}
                >
                  <ArrowDown />
                </IconButton>
                <PinField field={field} />
              </div>
            )
          })}
        </div>
        <div>
          <h3>Scheduling fields</h3>
          <small>
            Choose what shows when editing a work session or appointment. Date, start time and duration always
            show.
          </small>
        </div>
        <div className="fieldOrder">
          {(Object.keys(scheduleFields) as ScheduleField[]).map((field) => {
            const { Icon, label } = scheduleFields[field]
            const on = schedulePins.includes(field)
            return (
              <div key={field} className="row">
                <Icon />
                <b className="grow">{label}</b>
                <PinButton label={label} on={on} toggle={() => pinSchedule(field)} />
              </div>
            )
          })}
        </div>
        <div className="actions">
          {undo && (
            <button
              onClick={() => {
                patch({ [undo.custom ? device : 'shared']: undo.layout })
                keep(null)
              }}
            >
              Undo reset
            </button>
          )}
          <button
            onClick={() => {
              keep({ layout, custom })
              patch({ [custom ? device : 'shared']: starter })
            }}
          >
            <RotateCcw />
            Reset layout
          </button>
          <span className="grow" />
          <button className="primary" onClick={close}>
            <Check />
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}
export function timingLabel(v: string): string {
  if (!v || v === 'off') return 'None'
  return v
    .split(',')
    .map((x) => (x === '0' ? 'At start' : x + ' min before'))
    .join(' + ')
}
const choices = ['0', '5', '10', '15', '30', '60']
export function Timing({
  value,
  inherit,
  label,
  change,
}: {
  value: string
  inherit?: string
  label: string
  change: (v: string) => void
}) {
  const [manual, show] = useState(false)
  const [invalid, explain] = useState(false)
  const automatic = inherit === undefined
  const active = value && value !== 'off'
  const values = active ? value.split(',') : [value]
  const custom = !!active && ((manual && values[0] !== '0') || !choices.includes(values[0]!))
  const start = values.includes('0')
  function before(v: string) {
    change(v + (start && v !== '0' ? ',0' : ''))
  }
  return (
    <div className="timingControl">
      <label>
        {label}
        <select
          aria-label={label}
          value={custom ? 'custom' : values[0]}
          onChange={(e) => {
            const v = e.target.value
            show(v === 'custom')
            explain(false)
            if (v === 'custom') before('20')
            else change(v)
          }}
        >
          {inherit !== undefined && <option value="">Use default · {timingLabel(inherit)}</option>}
          <option value="off">None</option>
          {choices.map((x) => (
            <option key={x} value={x}>
              {timingLabel(x)}
            </option>
          ))}
          <option value="custom">Custom lead time</option>
        </select>
      </label>
      {custom && (
        <label className="customLead">
          Minutes before
          <input
            type="number"
            min="1"
            step="1"
            required
            defaultValue={values[0]}
            key={automatic ? values[0] : 'editor'}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.blur()
              }
            }}
            onBlur={(e) => {
              const input = e.currentTarget
              explain(!input.validity.valid)
              if (!input.validity.valid) input.value = values[0]!
              else if (automatic && input.value !== values[0]) before(String(input.valueAsNumber))
            }}
            onChange={(e) => {
              if (!automatic && e.target.validity.valid) before(String(e.target.valueAsNumber))
            }}
          />
        </label>
      )}
      {invalid && (
        <small role="alert" className="danger">
          Enter a whole number of minutes greater than zero. The previous time was kept.
        </small>
      )}
      {active && values[0] !== '0' && (
        <label className="check">
          <input type="checkbox" checked={start} onChange={() => change(values[0] + (start ? '' : ',0'))} />
          Also at start
        </label>
      )}
    </div>
  )
}
export function Notifications({
  items,
  zone,
  open,
  more,
  close,
}: {
  items: Item[]
  zone: string
  open: (i: Item, p?: Plan) => void
  more: (alarm: Alarm) => void
  close: () => void
}) {
  const {
    settings: { enabled, defaults },
    patch,
  } = usePreferences()
  const schedule = useAlarms()
  const [restore, setRestore] = useState<{ defaults: string; enabled: boolean } | null>(null)
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
  const map = new Map(items.map((i) => [i.id, i]))
  return (
    <Dialog title="Reminders" close={close} dismissOnBackdrop>
      <div className="stack alertPanel">
        <div className={'row pauseBar ' + (enabled ? '' : 'paused')}>
          {enabled ? <Bell /> : <BellOff />}
          <div className="grow">
            <b>{enabled ? 'Notifications on' : 'Notifications paused'}</b>
            <small>{enabled ? 'For all lists and events' : 'Times stay saved. Resume for future alerts.'}</small>
          </div>
          <button type="button" className="border" onClick={() => patch({ enabled: !enabled })}>
            {enabled ? 'Pause all' : 'Resume'}
          </button>
        </div>
        <Timing
          value={defaults}
          label="Default for sessions and events"
          change={(defaults) => patch({ defaults })}
        />
        <div className="row wrap compact preferenceReset">
          <button
            disabled={defaults === initial.defaults}
            onClick={() => {
              setRestore({ enabled, defaults })
              patch({ defaults: initial.defaults })
            }}
          >
            Reset lead time
          </button>
          <button
            disabled={enabled === initial.enabled && defaults === initial.defaults}
            onClick={() => {
              setRestore({ enabled, defaults })
              patch({ enabled: initial.enabled, defaults: initial.defaults })
            }}
          >
            Reset notification settings
          </button>
          {restore && (
            <button
              onClick={() => {
                patch(restore)
                setRestore(null)
              }}
            >
              Undo reset
            </button>
          )}
        </div>
        {bundled ? (
          <PhoneSettings label="Android notifications and device settings" />
        ) : (
          window.PlannerAndroid && <a href="/android/settings">Android notifications and device settings</a>
        )}
        <div>
          <h3>Reminder schedule</h3>
          {schedule && (
            <small>
              Through {date.format(schedule.through)} · {zone}
            </small>
          )}
        </div>
        <div className="results">
          {!schedule ? (
            <p role="status">Fetching upcoming reminders…</p>
          ) : (
            schedule.alarms.map((alarm) => {
              const i = map.get(alarm.item_id)
              return (
                <div key={alarm.id} className="row scheduledReminder">
                  <button className="grow" disabled={!i} onClick={() => i && open(i)}>
                    <Bell />
                    <span className="grow">
                      <b>{alarm.title}</b>
                      <small>{alarm.body}</small>
                      <small>{date.format(alarm.at)}</small>
                    </span>
                    <ChevronRight />
                  </button>
                  <IconButton
                    label="Snooze or change"
                    aria-haspopup="dialog"
                    disabled={!i}
                    onClick={() => more(alarm)}
                  >
                    <AlarmClock />
                  </IconButton>
                  <IconButton label="Dismiss" onClick={() => void actOnAlarm(alarm)}>
                    <X />
                  </IconButton>
                </div>
              )
            })
          )}
          {schedule && !schedule.alarms.length && <p className="muted">No upcoming reminders.</p>}
        </div>
        <small>
          Browser alerts appear while Planner is open. Android can notify you about reminders already on your phone
          when disconnected.
        </small>
      </div>
    </Dialog>
  )
}
export function Customize({ open }: { open: () => void }) {
  return (
    <button type="button" className="customize" onClick={open}>
      <SlidersHorizontal />
      Customize
    </button>
  )
}

const shortcuts = [
  ['Search and commands', 'Ctrl / ⌘ K'],
  ['Go to a view, list or date', 'G'],
  ['Search everywhere', '/'],
  ['New task or appointment', 'N'],
  ['Move through tasks, lists or times', '↑ ↓'],
  ['First / last item in the collection', 'Home / End'],
  ['Change calendar column', '← →'],
  ['Open item or add at a time', 'Enter'],
  ['Complete task or finish session', 'Space'],
  ['Add task to Today', 'T'],
  ['Schedule or open session', 'S'],
  ['Defer planned work', 'D'],
  ['Move to another list', 'M'],
  ['Open item actions', '. or Shift F10'],
  ['Reorder within list', 'Alt ↑ ↓'],
  ['Toggle Focus in Edit estimates', 'Alt Enter'],
  ['Select tasks in Lists or the Day list', 'X'],
  ['Extend the selection', 'Shift ↑ ↓'],
  ['Select all while selecting', 'Ctrl / ⌘ A'],
  ['Add at occupied time', 'A'],
  ['Undo', 'Ctrl / ⌘ Z'],
  ['Close the current panel', 'Esc'],
  ['Show shortcuts', '?'],
] as const

// Shortcuts to dim because the current view doesn't have them.
const outsideCalendar = ['A', '← →']
const inCalendar = ['X', 'Shift ↑ ↓', 'Ctrl / ⌘ A', 'Alt Enter']

export function KeyboardGuide({ current, close }: { current: string; close: () => void }) {
  const { settings, patch } = usePreferences()
  const [q, search] = useState('')
  return (
    <Dialog title="Keyboard shortcuts" close={close} dismissOnBackdrop>
      <div className="stack">
        <label className="check">
          <input
            type="checkbox"
            checked={settings.singleKeys}
            onChange={(e) => patch({ singleKeys: e.target.checked })}
          />
          Single-character shortcuts
        </label>
        <input
          autoFocus
          type="search"
          placeholder="Search shortcuts"
          aria-label="Search shortcuts"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <small>
          Available in {current} when the relevant item has focus. Dimmed shortcuts need another view or
          single-character shortcuts.
        </small>
        <div className="stack helpKeys">
          {shortcuts
            .filter((row) => row.join(' ').toLowerCase().includes(q.toLowerCase()))
            .map(([label, k]) => (
              <div
                key={label}
                className={
                  'row ' +
                  ((current === 'Calendar' ? inCalendar : outsideCalendar).includes(k) ||
                  (!settings.singleKeys && k.length === 1)
                    ? 'muted'
                    : '')
                }
              >
                <span className="grow">{label}</span>
                <kbd>{k}</kbd>
              </div>
            ))}
        </div>
      </div>
    </Dialog>
  )
}

function ServerBackup() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [controller] = useState(() => new AbortController())
  useEffect(() => () => controller.abort(), [controller])

  async function download() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'X-Planner': '1', 'Content-Type': 'application/json' },
        body: '{}',
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (response.status === 401) window.dispatchEvent(new Event('planner:unpaired'))
      if (!response.ok) {
        const message = (await response.json().catch(() => null))?.error?.message
        throw new Error(typeof message === 'string' ? message : 'Could not export this backup. Try again.')
      }
      const file = await response.blob()
      if ((await file.slice(0, 16).text()) !== 'SQLite format 3\0')
        throw new Error('Invalid Planner backup. Try again.')
      if (controller.signal.aborted) return
      const link = document.createElement('a')
      link.download = 'planner.sqlite'
      link.href = URL.createObjectURL(file)
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download the backup. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="stack compact">
      <h3>Server backup</h3>
      <small>
        This SQLite file contains sensitive data. Store it privately. It includes only changes received by the
        server. Restoring it requires pairing your devices again.
      </small>
      <button className="border" disabled={busy} onClick={download}>
        <Download />
        {busy ? 'Preparing backup…' : 'Export Backup'}
      </button>
      {error && (
        <small role="alert" className="danger">
          {error}
        </small>
      )}
    </section>
  )
}

type SettingLink = 'fields' | 'shortcuts' | 'appearance' | 'access' | 'reminders'
const deviceToggles = [
  'compact',
  'showListNames',
  'showTags',
  'showEstimates',
  'keepSidebarOpen',
  'singleKeys',
  'addToTop',
] as const
export function PlanningPreferences({ close, open }: { close: () => void; open: (key: SettingLink) => void }) {
  const { settings, patch } = usePreferences()
  const [invalid, explain] = useState(false)
  const [restore, remember] = useState<Partial<Prefs> | null>(null)
  const [syncOpen, setSyncOpen] = useState(false)
  function reset(keys: (keyof Prefs)[]) {
    explain(false)
    remember(Object.fromEntries(keys.map((key) => [key, settings[key]])))
    patch(Object.fromEntries(keys.map((key) => [key, initial[key]])))
  }
  const local = (
    key: (typeof deviceToggles)[number] | 'confirmDayRemoval' | 'confirmUnschedule',
    label: string,
  ) => (
    <div className="row">
      <label className="grow check">
        <input type="checkbox" checked={settings[key]} onChange={(e) => patch({ [key]: e.target.checked })} />
        {label}
      </label>
      <IconButton label={'Reset ' + label} disabled={settings[key] === initial[key]} onClick={() => reset([key])}>
        <RotateCcw />
      </IconButton>
    </div>
  )
  const zones = useMemo(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone
    const names = new Set(['UTC', settings.zone, device, ...(Intl.supportedValuesOf?.('timeZone') ?? [])])
    // Chromium still lists these zones under older city names. Show the
    // current spelling in the searchable label and save the exact listed ID.
    const cities = new Map([
      ['Africa/Asmera', 'Asmara'],
      ['America/Godthab', 'Nuuk'],
      ['Asia/Calcutta', 'Kolkata'],
      ['Asia/Katmandu', 'Kathmandu'],
      ['Asia/Rangoon', 'Yangon'],
      ['Asia/Saigon', 'Ho Chi Minh'],
      ['Atlantic/Faeroe', 'Faroe'],
      ['Europe/Kiev', 'Kyiv'],
      ['Pacific/Enderbury', 'Kanton'],
      ['Pacific/Ponape', 'Pohnpei'],
      ['Pacific/Truk', 'Chuuk'],
    ])
    return Array.from(names, (id) => ({ id, label: cities.has(id) ? id + ' (' + cities.get(id) + ')' : id }))
  }, [settings.zone])
  const links: [SettingLink, string][] = [
    ['appearance', 'Appearance and themes'],
    ['reminders', 'Reminders and notifications'],
    ['fields', 'Task editor fields'],
    ['shortcuts', 'Help and keyboard shortcuts'],
    ['access', 'Devices and agents'],
  ]
  return (
    <Dialog title="Settings" close={close} locked={syncOpen}>
      <div className="stack plannerSettings">
        <div className="row">
          <h3 className="grow">All devices</h3>
          <button onClick={() => reset(['zone', 'due_time'])}>Reset calendar</button>
        </div>
        <div className="row">
          <Picker
            className="grow"
            kind="zone"
            label="Calendar time zone"
            options={zones}
            value={settings.zone}
            onChange={(zone) => patch({ zone })}
          />
          <IconButton
            label="Reset time zone to UTC"
            disabled={settings.zone === initial.zone}
            onClick={() => reset(['zone'])}
          >
            <RotateCcw />
          </IconButton>
        </div>
        <small>
          All devices use this zone for Today, schedules and reminders. Changing it keeps the clock times on your
          calendar.
        </small>
        <div className="row">
          <label className="grow">
            Due reminder time
            <input
              type="time"
              required
              defaultValue={settings.due_time}
              key={settings.due_time}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
              onBlur={(e) => {
                explain(!e.currentTarget.validity.valid)
                if (e.currentTarget.validity.valid) patch({ due_time: e.currentTarget.value })
                else e.currentTarget.value = settings.due_time
              }}
            />
          </label>
          <IconButton
            label="Reset due reminder time"
            disabled={settings.due_time === initial.due_time}
            onClick={() => reset(['due_time'])}
          >
            <RotateCcw />
          </IconButton>
        </div>
        {invalid && (
          <small className="danger" role="alert">
            Enter a valid reminder time. The previous time was kept.
          </small>
        )}
        <div className="row">
          <h3 className="grow">This device</h3>
          <button onClick={() => reset(['calendarPane', ...deviceToggles])}>Reset controls</button>
        </div>
        <div className="row">
          <label className="grow">
            Calendar display
            <select
              value={settings.calendarPane}
              onChange={(e) => patch({ calendarPane: e.target.value as Prefs['calendarPane'] })}
            >
              {calendarPanes.map((pane) => (
                <option key={pane}>{pane}</option>
              ))}
            </select>
          </label>
          <IconButton
            label="Reset Calendar display"
            disabled={settings.calendarPane === initial.calendarPane}
            onClick={() => reset(['calendarPane'])}
          >
            <RotateCcw />
          </IconButton>
        </div>
        {local('compact', 'Hide empty hours')}
        {local('showListNames', 'Show list names')}
        {local('showTags', 'Show tags')}
        {local('showEstimates', 'Show estimates')}
        <small>These labels apply to Lists and Day. List names stay hidden when you filter to one list.</small>
        {local('keepSidebarOpen', 'Keep sidebar open after selections')}
        <small>Choose views, lists and filters in the sidebar. Tap outside it or use × when you’re done.</small>
        {local('addToTop', 'Add to top')}
        <small>
          Remember this choice for new tasks, quick entry and Add to Today. Timed entries stay in time order.
        </small>
        {local('singleKeys', 'Single-character shortcuts')}
        <section className="confirmSettings" aria-labelledby="confirm-heading">
          <div className="row">
            <h3 className="grow" id="confirm-heading">
              Confirmations
            </h3>
            <button onClick={() => reset(['confirmDayRemoval', 'confirmUnschedule'])}>Reset confirmations</button>
          </div>
          <small>Ask when you use × or Unschedule on a task row.</small>
          {local('confirmDayRemoval', 'Confirm removing tasks from Day lists')}
          {local('confirmUnschedule', 'Confirm unscheduling work sessions')}
        </section>
        {restore && (
          <button
            onClick={() => {
              patch(restore)
              remember(null)
            }}
          >
            Undo reset
          </button>
        )}
        {links.map(([key, label]) => (
          <button className="border" key={key} onClick={() => open(key)}>
            {label}
            <ChevronRight />
          </button>
        ))}
        {bundled ? (
          <section className="stack compact">
            <h3>This phone</h3>
            <SyncControl onOpenChange={setSyncOpen} />
            <PhoneAddresses />
            <small>
              Protect your local plan, including unsynced changes. Choose Export Backup in Android settings and set
              a passphrase.
            </small>
            <PhoneSettings label="Encrypted backup and phone settings" />
          </section>
        ) : (
          !window.PlannerAndroid && <ServerBackup />
        )}
        <small>Changes are saved automatically.</small>
      </div>
    </Dialog>
  )
}
