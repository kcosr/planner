import { useState } from 'react'
import { ChevronDown, FastForward, Flag, History, Pencil, Repeat, Undo2, X } from 'lucide-react'
import { IconButton } from './app/ui'
import { at, datedLabel, firstDate, fromISO, iso, lastDate, name, overdue, today, type Item } from './calendar'
import {
  anchorChoices,
  anchored,
  complete,
  completionTiming,
  forget,
  historyChanged,
  maxRepeatDays,
  nextDue,
  ordinal,
  repeatSummary,
  revert,
  skipTo,
  skipped,
  validRepeat,
  type Correction,
  type DueRepeat,
} from './deadlines'
import './recurrence.css'

export function DueDate({ i, date }: { i: Item; date?: number }) {
  if (i.due === null) return null
  const deadline = date !== undefined && !overdue(i) && nextDue(i, date) === date ? date : i.due
  return (
    <span className={'dueText' + (overdue(i) ? ' overdue' : '')} title={repeatSummary(i) || undefined}>
      <Flag />
      Due {date !== undefined && deadline === today ? 'today' : datedLabel(deadline)}
      {i.dueRepeat && <Repeat className="dueRepeat" role="img" aria-label={repeatSummary(i)} />}
    </span>
  )
}

type Change = (fields: Partial<Item>) => void

function rule(every: string, due: number): DueRepeat | undefined {
  const day = at(due).getUTCDate()
  switch (every) {
    case 'daily':
    case 'weekly':
      return { every }
    case 'monthly':
    case 'yearly':
      return { every, day }
    case 'after_completion':
      return { every, days: 30 }
  }
}

function preview(i: Item) {
  if (!i.dueRepeat || i.due === null || !validRepeat(i)) return ''
  if (i.dueRepeat.every === 'after_completion') {
    const next = complete(i, '', today)
    return next ? 'Completing it today moves the deadline to ' + datedLabel(next.due!) + '.' : ''
  }
  const dates: string[] = []
  for (let day = nextDue(i, i.due + 1); day !== undefined && dates.length < 3; day = nextDue(i, day + 1))
    dates.push(datedLabel(day))
  return dates.length ? 'Then ' + dates.join(', ') + '.' : ''
}

export function DeadlineField({
  i,
  saved,
  dueTime,
  change: patch,
  showHistory,
  correction,
  validCorrection,
  type,
}: {
  i: Item
  saved: Item
  dueTime: string
  change: Change
  showHistory?: boolean
  correction?: Correction
  validCorrection: boolean
  type: (next?: Correction) => void
}) {
  // The form already includes a date typed in the history. Keep it before
  // applying the next change, which was chosen from what the form shows.
  const change: Change = (fields) => {
    patch({ due: i.due, dueRepeat: i.dueRepeat, completions: i.completions, ...fields })
    if (validCorrection) type(undefined)
  }
  const { due, dueRepeat: repeat } = i
  const choices = repeat && due !== null ? anchorChoices(repeat, due) : []
  const next = skipTo(i)
  return (
    <div className="stack compact deadlineField">
      <div className={due !== null ? 'fields' : ''}>
        <label>
          Due date
          <input
            type="date"
            min={iso(firstDate)}
            max={iso(lastDate)}
            value={due === null ? '' : iso(due)}
            onChange={(e) => {
              if (e.target.validity.badInput) return
              if (!e.target.value) return change({ due: null, dueAlert: '', dueRepeat: undefined })
              const day = fromISO(e.target.value)
              if (!Number.isFinite(day) || day < firstDate || day > lastDate) return
              change({ due: day, dueRepeat: repeat && anchored(repeat, day) })
            }}
          />
        </label>
        {due !== null && (
          <label>
            Due reminder
            <select value={i.dueAlert} onChange={(e) => change({ dueAlert: e.target.value })}>
              <option value="">None</option>
              <option value="on">Due day, {dueTime}</option>
              <option value="before">Day before, {dueTime}</option>
            </select>
          </label>
        )}
      </div>
      {due !== null && (
        <>
          <div className="fields">
            <label>
              Repeat
              <select
                aria-label="Repeat deadline"
                value={repeat?.every ?? ''}
                onChange={(e) => change({ dueRepeat: rule(e.target.value, due) })}
              >
                <option value="">Doesn’t repeat</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly · {name(due, { weekday: 'long' })}</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly · {name(due, { month: 'long' })}</option>
                <option value="after_completion">Days after completion</option>
              </select>
            </label>
            {repeat?.every === 'after_completion' && (
              <label>
                Days after completion
                <input
                  type="number"
                  inputMode="numeric"
                  required
                  min={1}
                  max={maxRepeatDays}
                  aria-invalid={!validRepeat(i)}
                  value={Number.isFinite(repeat.days) ? repeat.days : ''}
                  onChange={(e) => change({ dueRepeat: { ...repeat, days: e.target.valueAsNumber } })}
                />
              </label>
            )}
            {(repeat?.every === 'monthly' || repeat?.every === 'yearly') && (
              <label>
                On
                {choices.length > 1 ? (
                  <select
                    aria-label="Repeat day"
                    value={repeat.day}
                    onChange={(e) => change({ dueRepeat: { ...repeat, day: +e.target.value } })}
                  >
                    {choices.map((day) => (
                      <option key={day} value={day}>
                        {repeat.every === 'yearly'
                          ? 'February ' + day + (day === 29 ? ' in leap years' : '')
                          : day === 31
                            ? 'Last day of the month'
                            : 'The ' + ordinal(day)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <output>
                    {repeat.every === 'yearly'
                      ? name(due, { month: 'long' }) + ' ' + repeat.day
                      : repeat.day === 31
                        ? 'Last day of the month'
                        : 'The ' + ordinal(repeat.day)}
                  </output>
                )}
              </label>
            )}
          </div>
          {repeat && !validRepeat(i) ? (
            <small className="danger">
              Enter a whole number from 1 to {maxRepeatDays.toLocaleString('en-US')}.
            </small>
          ) : (
            repeat && <small>{preview(i)} The task stays open, and each completion is kept in its history.</small>
          )}
          {next !== undefined && (
            <div className="row wrap skipMissed">
              <button type="button" className="border" onClick={() => change(skipped(i, next))}>
                <FastForward /> Skip to {next === today ? 'today' : datedLabel(next)}
              </button>
              <small>Missed dates stay out of the history.</small>
            </div>
          )}
        </>
      )}
      {(i.completions.length > 0 || historyChanged(i, saved)) && (
        <CompletionHistory
          i={i}
          saved={saved}
          change={change}
          open={showHistory}
          correction={correction}
          validCorrection={validCorrection}
          type={type}
        />
      )}
      {!validCorrection && <small className="danger">Choose a completion date of today or earlier.</small>}
    </div>
  )
}

const page = 5
function CompletionHistory({
  i,
  saved,
  change,
  open,
  correction,
  validCorrection,
  type,
}: {
  i: Item
  saved: Item
  change: Change
  open?: boolean
  correction?: Correction
  validCorrection: boolean
  type: (next?: Correction) => void
}) {
  const [limit, more] = useState(page)
  const [opened] = useState(open || !!correction)
  const entries = i.completions.slice(-limit).reverse()
  const latest = i.completions.at(-1)
  return (
    <details className="completionHistory" open={opened}>
      <summary>
        <History />
        <span className="grow">Completion history</span>
        <span className="count">{i.completions.length}</span>
        <ChevronDown />
      </summary>
      {historyChanged(i, saved) && (
        <small role="status">
          {i.due !== saved.due && i.due !== null && 'The deadline is now ' + datedLabel(i.due) + '. '}Save to
          apply.
        </small>
      )}
      <ul>
        {entries.map((c) => (
          <li key={c.id}>
            {correction?.id === c.id ? (
              <EditCompletion
                value={correction.value}
                valid={validCorrection}
                type={(value) => type({ id: c.id, value })}
                close={() => type(undefined)}
                save={() => change({})}
              />
            ) : (
              <>
                <span className="grow">
                  <b>
                    {name(c.completedOn, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                  </b>
                  <small>{completionTiming(c)}</small>
                </span>
                {c === latest && i.dueRepeat && (
                  <IconButton
                    label={'Undo completion · Restore the ' + datedLabel(c.due) + ' deadline'}
                    onClick={() => change(revert(i))}
                  >
                    <Undo2 />
                  </IconButton>
                )}
                <IconButton
                  label={'Change completion date · ' + datedLabel(c.completedOn)}
                  disabled={!validCorrection}
                  onClick={() => {
                    if (correction) change({})
                    type({ id: c.id, value: iso(c.completedOn) })
                  }}
                >
                  <Pencil />
                </IconButton>
                <IconButton
                  label={'Remove from history · ' + datedLabel(c.completedOn)}
                  onClick={() => change(forget(i, c.id))}
                >
                  <X />
                </IconButton>
              </>
            )}
          </li>
        ))}
      </ul>
      {limit < i.completions.length && (
        <button type="button" className="subtle" onClick={() => more(limit + page * 4)}>
          Show earlier completions
        </button>
      )}
    </details>
  )
}

function EditCompletion({
  value,
  valid,
  type,
  save,
  close,
}: {
  value: string
  valid: boolean
  type: (value: string) => void
  save: () => void
  close: () => void
}) {
  return (
    <div className="stack compact grow">
      <label>
        Completed on
        <input
          autoFocus
          type="date"
          min={iso(firstDate)}
          max={iso(today)}
          aria-invalid={!valid}
          value={value}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            // Leave the rest of the form open for review.
            if (e.key !== 'Enter') return
            e.preventDefault()
            if (valid) save()
          }}
        />
      </label>
      <div className="row">
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="button" className="border" disabled={!valid} onClick={save}>
          Change date
        </button>
      </div>
    </div>
  )
}
