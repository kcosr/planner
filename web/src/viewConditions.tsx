import { useLayoutEffect, useRef, useState } from 'react'
import { Users } from 'lucide-react'
import type { Item, View } from './calendar'
import { validEstimate } from './estimates'
import { ListDot } from './listMarker'
import { maxDueWithin, openTasksOnly } from './viewRules'

type Conditions = Pick<View, 'overdue' | 'dueWithin' | 'noUpcoming' | 'hasTimeSlot' | 'untagged' | 'recurring'>
type Toggle = Exclude<keyof Conditions, 'dueWithin'>
const defaultDays = '7'
const estimateOptions = [
  'Any',
  'Has estimate',
  'No estimate',
  'At most',
  'At least',
  'Exactly',
  'Between',
] as const
type EstimateMode = (typeof estimateOptions)[number]

function estimateMode(view: View | null): EstimateMode {
  if (view?.noEstimate) return 'No estimate'
  const min = view?.minEstimateMinutes,
    max = view?.maxEstimateMinutes
  if (min != null && max != null) return min === max ? 'Exactly' : 'Between'
  if (max != null) return 'At most'
  if (min != null) return min === 1 ? 'Has estimate' : 'At least'
  return 'Any'
}

function estimateDraft(view: View | null) {
  const mode = estimateMode(view)
  // Has estimate uses the minimum valid value on the wire. It isn't a chosen duration.
  const min = mode === 'Has estimate' ? undefined : view?.minEstimateMinutes
  return {
    mode,
    lower: String(min ?? 5),
    upper: String(view?.maxEstimateMinutes ?? 15),
  }
}

function estimateRule({ mode, lower, upper }: ReturnType<typeof estimateDraft>) {
  const between = mode === 'Between'
  const useLower = between || mode === 'Exactly' || mode === 'At least'
  const useUpper = between || mode === 'At most'
  const invalidLower = useLower && (!lower || !validEstimate(lower))
  const invalidUpper = useUpper && (!upper || !validEstimate(upper))
  const reversed = between && !invalidLower && !invalidUpper && Number(lower) > Number(upper)
  // Preserve both inputs while switching modes, but only apply active bounds.
  return {
    timed: useLower || useUpper,
    between,
    invalidLower,
    invalidUpper,
    reversed,
    value: {
      noEstimate: mode === 'No estimate',
      minEstimateMinutes: mode === 'Has estimate' ? 1 : useLower ? Number(lower) : undefined,
      maxEstimateMinutes: mode === 'Exactly' ? Number(lower) : useUpper ? Number(upper) : undefined,
    },
  }
}

/** Draft conditions. The number stays text while it is being typed. */
export function useConditions(current: View | null) {
  const [active, setActive] = useState<Conditions>({
    overdue: !!current?.overdue,
    noUpcoming: !!current?.noUpcoming,
    hasTimeSlot: current?.hasTimeSlot,
    untagged: !!current?.untagged,
    recurring: !!current?.recurring,
  })
  const [soon, setSoon] = useState(current?.dueWithin != null)
  const [days, setDays] = useState(String(current?.dueWithin ?? defaultDays))
  const count = /^\d+$/.test(days.trim()) ? Number(days) : NaN
  const invalidDays = soon && !(count <= maxDueWithin)
  const [estimate, setEstimate] = useState(() => estimateDraft(current))
  const rule = estimateRule(estimate)
  const invalid = invalidDays || rule.invalidLower || rule.invalidUpper || rule.reversed
  const value = { ...active, dueWithin: soon && !invalidDays ? count : undefined, ...rule.value }
  const set = (key: Toggle, on: boolean | undefined) => setActive({ ...active, [key]: on })
  function reset() {
    setActive({ hasTimeSlot: undefined })
    setSoon(false)
    setDays(defaultDays)
    setEstimate(estimateDraft(null))
  }
  return { value, invalid, invalidDays, soon, setSoon, days, setDays, set, reset, estimate, setEstimate, rule }
}

export function ViewConditions({
  conditions,
  needsTag,
  starred,
  setStarred,
}: {
  conditions: ReturnType<typeof useConditions>
  needsTag: boolean
  starred: boolean
  setStarred: (on: boolean) => void
}) {
  const { value, invalidDays, soon, setSoon, days, setDays, set, estimate, setEstimate, rule } = conditions
  const { timed, between, invalidLower, invalidUpper, reversed } = rule
  // A newly revealed range can otherwise land behind the sticky Apply bar.
  const estimateRow = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = estimateRow.current
    if (timed && row?.contains(document.activeElement)) row.scrollIntoView({ block: 'nearest' })
  }, [timed, between])
  function minuteField(field: 'lower' | 'upper', label: string) {
    return (
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={1440}
        required
        aria-label={label}
        aria-invalid={reversed || (field === 'lower' ? invalidLower : invalidUpper)}
        value={estimate[field]}
        onChange={(e) => setEstimate({ ...estimate, [field]: e.target.value })}
      />
    )
  }
  function toggle(key: Toggle, label: string, disabled = false) {
    return (
      <label className="check">
        <input
          type="checkbox"
          checked={!!value[key]}
          // An existing conflict must stay possible to clear.
          disabled={disabled && !value[key]}
          onChange={(e) => set(key, e.target.checked)}
        />
        {label}
      </label>
    )
  }
  return (
    <fieldset className="viewConditions">
      <legend>Conditions</legend>
      <div className="conditionGrid">
        <div className="row wrap estimateRule" ref={estimateRow}>
          <label className="row">
            Estimate
            <select
              value={estimate.mode}
              onChange={(e) => setEstimate({ ...estimate, mode: e.target.value as EstimateMode })}
            >
              {estimateOptions.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          </label>
          {timed && (
            <div className="row">
              {minuteField(
                estimate.mode === 'At most' ? 'upper' : 'lower',
                between ? 'Minimum estimate in minutes' : 'Estimate in minutes',
              )}
              {between && <>to {minuteField('upper', 'Maximum estimate in minutes')}</>}
              min
            </div>
          )}
          {(invalidLower || invalidUpper || reversed) && (
            <small className="danger" role="alert">
              {reversed ? 'Enter the smaller estimate first.' : 'Enter 1 to 1,440 whole minutes.'}
            </small>
          )}
        </div>
        <div className="row wrap slotRule">
          <label className="row">
            Time slot
            <select
              value={value.hasTimeSlot == null ? 'any' : value.hasTimeSlot ? 'timed' : 'untimed'}
              onChange={(e) =>
                set('hasTimeSlot', e.target.value === 'any' ? undefined : e.target.value === 'timed')
              }
            >
              <option value="any">Any</option>
              <option value="timed">Has time slot</option>
              <option value="untimed">No time slot</option>
            </select>
          </label>
          {value.hasTimeSlot != null && (
            <small>Lists count unfinished slots, including missed ones. Day and Calendar check each date.</small>
          )}
        </div>
        <div className="row dueWithin">
          <label className="check">
            <input type="checkbox" checked={soon} onChange={(e) => setSoon(e.target.checked)} />
            Due within
          </label>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={maxDueWithin}
            step={1}
            aria-label="Days until due"
            aria-invalid={invalidDays}
            disabled={!soon}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
          <span>{days === '1' ? 'day' : 'days'}</span>
        </div>
        {toggle('overdue', 'Overdue')}
        {toggle('noUpcoming', 'No upcoming plan')}
        {toggle('recurring', 'Recurring')}
        {toggle('untagged', 'Untagged', needsTag)}
        <label className="check">
          <input type="checkbox" checked={starred} onChange={(e) => setStarred(e.target.checked)} />
          Starred only
        </label>
      </div>
      {invalidDays && (
        <small className="danger" role="alert">
          Enter 0 to {maxDueWithin} days.
        </small>
      )}
      {openTasksOnly({ name: '', lists: [], ...value }) && (
        <small>
          Shows open tasks only and stays current.
          {soon && value.overdue && ' Either deadline matches.'}
        </small>
      )}
    </fieldset>
  )
}

export function ViewCount({ results, hint }: { results: Item[]; hint?: string }) {
  const events = results.filter((i) => i.event).length
  const tasks = results.length - events
  const completed = results.filter((i) => !i.event && i.done).length
  return (
    <small role="status">
      {tasks} {tasks === 1 ? 'task' : 'tasks'}
      {completed > 0 && ' (' + completed + ' completed)'} · {events} {events === 1 ? 'event' : 'events'} ·{' '}
      {hint ?? 'Originals stay in their lists.'}
    </small>
  )
}

const shown = 5
export function ViewPreview({ results }: { results: Item[] }) {
  if (!results.length) return null
  return (
    <details className="viewPreview">
      <summary>Preview matches</summary>
      <ul>
        {results.slice(0, shown).map((i) => (
          <li key={i.id} className={i.done ? 'muted' : undefined}>
            {i.event ? <Users aria-label="Appointment" /> : <ListDot list={i.list} />}
            <span className="clip">{i.title}</span>
          </li>
        ))}
      </ul>
      {results.length > shown && <small>And {results.length - shown} more</small>}
    </details>
  )
}
