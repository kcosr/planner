import { useState } from 'react'
import { Users } from 'lucide-react'
import type { Item, View } from './calendar'
import { ListDot } from './listMarker'
import { maxDueWithin, openTasksOnly } from './viewRules'

type Conditions = Pick<View, 'overdue' | 'dueWithin' | 'noUpcoming' | 'untagged' | 'recurring'>
type Toggle = Exclude<keyof Conditions, 'dueWithin'>
const defaultDays = '7'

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
  const invalid = soon && !(count <= maxDueWithin)
  const value: Conditions = { ...active, dueWithin: soon && !invalid ? count : undefined }
  const set = (key: Toggle, on: boolean) => setActive({ ...active, [key]: on })
  function reset() {
    setActive({})
    setSoon(false)
    setDays(defaultDays)
  }
  return { value, invalid, soon, setSoon, days, setDays, set, reset }
}

export function ViewConditions({
  conditions: { value, invalid, soon, setSoon, days, setDays, set },
  needsTag,
  starred,
  setStarred,
}: {
  conditions: ReturnType<typeof useConditions>
  needsTag: boolean
  starred: boolean
  setStarred: (on: boolean) => void
}) {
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
            aria-invalid={invalid}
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
      {invalid && (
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
