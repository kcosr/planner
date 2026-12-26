import { useLayoutEffect, useRef, useState } from 'react'
import { Users } from 'lucide-react'
import type { Item, View } from './calendar'
import { validEstimate } from './estimates'
import { ListDot } from './listMarker'
import { maxDueWithin, openTasksOnly } from './viewRules'

type Conditions = Pick<View, 'overdue' | 'dueWithin' | 'noUpcoming' | 'untagged' | 'recurring'>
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
  return {
    mode: estimateMode(view),
    minutes: String(view?.minEstimateMinutes ?? view?.maxEstimateMinutes ?? 15),
    upper: String(view?.maxEstimateMinutes ?? 30),
  }
}

function estimateRule({ mode, minutes, upper }: ReturnType<typeof estimateDraft>) {
  const between = mode === 'Between'
  const timed = between || mode === 'Exactly' || mode === 'At least' || mode === 'At most'
  const invalidMinutes = timed && (!minutes || !validEstimate(minutes))
  const invalidUpper = between && (!upper || !validEstimate(upper))
  const reversed = between && !invalidMinutes && !invalidUpper && Number(minutes) > Number(upper)
  // Explicitly clear inactive bounds when editing an existing filter.
  const min = mode === 'Has estimate' ? 1 : timed && mode !== 'At most' ? Number(minutes) : undefined
  const max = mode === 'At most' || mode === 'Exactly' ? Number(minutes) : undefined
  return {
    timed,
    between,
    invalidMinutes,
    invalidUpper,
    reversed,
    value: {
      noEstimate: mode === 'No estimate',
      minEstimateMinutes: min,
      maxEstimateMinutes: between ? Number(upper) : max,
    },
  }
}

/** Draft conditions. The number stays text while it is being typed. */
export function useConditions(current: View | null) {
  const [active, setActive] = useState<Conditions>({
    overdue: !!current?.overdue,
    noUpcoming: !!current?.noUpcoming,
    untagged: !!current?.untagged,
    recurring: !!current?.recurring,
  })
  const [soon, setSoon] = useState(current?.dueWithin != null)
  const [days, setDays] = useState(String(current?.dueWithin ?? defaultDays))
  const count = /^\d+$/.test(days.trim()) ? Number(days) : NaN
  const invalidDays = soon && !(count <= maxDueWithin)
  const [estimate, setEstimate] = useState(() => estimateDraft(current))
  const rule = estimateRule(estimate)
  const invalid = invalidDays || rule.invalidMinutes || rule.invalidUpper || rule.reversed
  const value = { ...active, dueWithin: soon && !invalidDays ? count : undefined, ...rule.value }
  const set = (key: Toggle, on: boolean) => setActive({ ...active, [key]: on })
  function reset() {
    setActive({})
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
  const { timed, between, invalidMinutes, invalidUpper, reversed } = rule
  // A newly revealed range can otherwise land behind the sticky Apply bar.
  const estimateRow = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = estimateRow.current
    if (timed && row?.contains(document.activeElement)) row.scrollIntoView({ block: 'nearest' })
  }, [timed, between])
  function minuteField(field: 'minutes' | 'upper', label: string) {
    return (
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={1440}
        required
        aria-label={label}
        aria-invalid={reversed || (field === 'minutes' ? invalidMinutes : invalidUpper)}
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
              {minuteField('minutes', between ? 'Minimum estimate in minutes' : 'Estimate in minutes')}
              {between && <>to {minuteField('upper', 'Maximum estimate in minutes')}</>}
              min
            </div>
          )}
          {(invalidMinutes || invalidUpper || reversed) && (
            <small className="danger" role="alert">
              {reversed ? 'Enter the smaller estimate first.' : 'Enter 1 to 1,440 whole minutes.'}
            </small>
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
