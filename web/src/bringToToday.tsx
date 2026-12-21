import { useState } from 'react'
import { Sun } from 'lucide-react'
import { Dialog } from './app/ui'
import {
  clockLabel,
  dateLabel,
  name,
  occurrences,
  readClock,
  today,
  type Entry,
  type Item,
  type Plan,
} from './calendar'

type Review = { day: number; tasks: Entry[] }

function candidates(late: Item[], missed: { i: Item; p: Plan }[]) {
  const unique = new Map<string, Entry>()
  for (const i of late) unique.set(i.id, { i })
  for (const { i, p } of missed) {
    // An older Day entry and a missed session can both refer to this task.
    // Move only the most recent unfinished Day entry. Keep all timed history.
    const current = unique.get(i.id)
    if (!current) unique.set(i.id, { i })
    if (p.start === null && (!current?.p || current.p.day < p.day)) unique.set(i.id, { i, p })
  }
  for (const [id, { i }] of unique) {
    if (i.plans.some((p) => occurrences(p, today, today).length)) unique.delete(id)
  }
  return unique
}

export function BringToToday({
  zone,
  late,
  missed,
  busy,
  save,
}: {
  zone: string
  late: Item[]
  missed: { i: Item; p: Plan }[]
  busy: boolean
  save: (review: Review) => void
}) {
  const available = candidates(late, missed)
  const [review, setReview] = useState<Review>()
  const [expired, setExpired] = useState(false)
  const [checked, setChecked] = useState(() => new Set<string>())
  const selected = review?.tasks.filter(({ i }) => checked.has(i.id)) ?? []
  const stale =
    review &&
    (expired ||
      today !== review.day ||
      selected.some(({ i }) => {
        const latest = available.get(i.id)
        return !latest || latest.i.revision !== i.revision || latest.i.list !== i.list
      }))
  const close = () => setReview(undefined)
  return (
    <>
      {available.size ? (
        <button
          className="primary"
          disabled={busy}
          onClick={() => {
            setExpired(false)
            setChecked(new Set(available.keys()))
            setReview({ day: today, tasks: [...available.values()] })
          }}
        >
          <Sun />
          Bring to Today
        </button>
      ) : (
        <small>
          {late.length || missed.length ? 'All these tasks are already on Today.' : 'Nothing needs attention.'}
        </small>
      )}
      {review && (
        <Dialog title="Bring to Today" close={close} locked={busy}>
          <div className="stack compact bringToday">
            <p>
              Choose tasks for the Day list on <b>{name(review.day)}</b>. Tasks already on Today are skipped.
            </p>
            <div className="row">
              <b className="grow">
                {selected.length} of {review.tasks.length} selected
              </b>
              <button
                className="border"
                disabled={busy}
                onClick={() => setChecked(checked.size ? new Set() : new Set(review.tasks.map(({ i }) => i.id)))}
              >
                {checked.size ? 'Clear all' : 'Select all'}
              </button>
            </div>
            <div className="bringChoices">
              {review.tasks.map(({ i, p }) => (
                <label key={i.id} className="check">
                  <input
                    type="checkbox"
                    aria-label={i.title}
                    aria-describedby={'bring-' + i.id}
                    checked={checked.has(i.id)}
                    disabled={busy}
                    onChange={(e) => {
                      const next = new Set(checked)
                      if (e.target.checked) next.add(i.id)
                      else next.delete(i.id)
                      setChecked(next)
                    }}
                  />
                  <span>
                    <b>{i.title}</b>
                    <small id={'bring-' + i.id}>
                      {i.list}
                      {i.due !== null && ' · Due ' + dateLabel(i.due)}
                      <br />
                      {p
                        ? 'Move from ' +
                          dateLabel(p.day) +
                          (p.alert ? ' · Keep ' + clockLabel(p.alert) + ' reminder' : '')
                        : 'Add to Day list'}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            {stale ? (
              <p className="danger" role="alert">
                {expired || today !== review.day ? 'The day changed.' : 'These tasks changed.'} Go back and review
                the latest list.
              </p>
            ) : (
              <small>
                {selected.some(({ i }) => i.due !== null && i.due < review.day) &&
                  'Some work will fall after its deadline. '}
                Deadlines, due reminders and scheduled sessions stay unchanged.
              </small>
            )}
            <div className="actions">
              <button onClick={close} disabled={busy}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={busy || stale || !selected.length}
                onClick={() => {
                  // A tap can beat the first clock refresh after midnight.
                  if (review.day !== readClock(zone).day) return setExpired(true)
                  save({ day: review.day, tasks: selected })
                }}
              >
                Bring {selected.length} to Today
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
