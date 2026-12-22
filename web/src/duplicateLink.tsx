import { useMemo, useRef, useState } from 'react'
import { Link2 } from 'lucide-react'
import { Dialog } from './app/ui'
import { dateLabel, uid, type Item } from './calendar'
import { linkMatches, noteFromShare } from './links'
import { ListDot } from './listMarker'
import './duplicateLink.css'

export type DuplicateActions = {
  open: (task: Item) => void
  append: (task: Item, text: string, operation: string) => void
}

const shown = 3
function autofocus(node: HTMLElement | null) {
  if (node) node.autofocus = true
}

function Summary({ task }: { task: Item }) {
  return (
    <small className="duplicateSource">
      <span>
        <ListDot list={task.list} />
        {task.list}
      </span>
      {task.due !== null && <span>Due {dateLabel(task.due)}</span>}
      {task.done && <b>Completed</b>}
    </small>
  )
}

function AppendNote({
  task,
  matched,
  text,
  busy,
  change,
  close,
  save,
}: {
  task: Item
  matched: boolean
  text: string
  busy: boolean
  change: (text: string) => void
  close: () => void
  save: () => void
}) {
  const ready = matched && !!text.trim()
  return (
    <Dialog title="Add note to existing task" close={close}>
      <form
        className="stack details"
        inert={busy}
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) save()
        }}
      >
        <div className="duplicateTask">
          <b>{task.title}</b>
          <Summary task={task} />
        </div>
        {task.notes && (
          <details className="currentNotes">
            <summary>Current notes</summary>
            <pre tabIndex={0}>{task.notes}</pre>
          </details>
        )}
        <label>
          Note to add
          <textarea
            ref={autofocus}
            rows={4}
            value={text}
            placeholder="Add notes or paste Markdown…"
            onChange={(e) => change(e.target.value)}
          />
          <small>
            {task.notes ? 'Goes below the current notes. ' : ''}
            Everything else on the task stays the same.
          </small>
        </label>
        {!matched && (
          <small className="danger" role="alert">
            This task was deleted or its link changed. Go back to choose another action.
          </small>
        )}
        <div className="actions">
          <button type="button" onClick={close}>
            Back
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            Add note
          </button>
        </div>
      </form>
    </Dialog>
  )
}

// Matches follow the draft's URL and the current plan, including tasks outside
// the active view. Keep typed notes until the draft closes, even after Back or
// if another device removes the chosen task.
export function useDuplicateLinks(draft: Item, items: Item[], enabled: boolean) {
  const { id, url } = draft
  // Saving the draft adds it to the plan just before the editor closes.
  const matches = useMemo(
    () => (enabled ? linkMatches(items, url).filter((i) => i.id !== id) : []),
    [enabled, items, url, id],
  )
  const [expanded, expand] = useState(false)
  const [target, choose] = useState<Item | null>(null)
  const [typed, type] = useState<Record<string, string>>({})
  const operations = useRef(new Map<string, string>())
  const current = target && matches.find((i) => i.id === target.id)
  const text = target ? (typed[target.id] ?? noteFromShare(draft, target)) : ''
  return {
    matched: matches.length > 0,
    dirty: Object.keys(typed).length > 0,
    panel: (open: DuplicateActions['open']) =>
      matches.length > 0 && (
        <section className="duplicateLinks" aria-labelledby="duplicateLinks" tabIndex={-1} ref={autofocus}>
          <div className="duplicateHeading">
            <Link2 aria-hidden="true" />
            <div>
              <h3 id="duplicateLinks">
                {matches.length === 1
                  ? 'You already saved this link'
                  : 'You already saved this link in ' + matches.length + ' tasks'}
              </h3>
              <small>Use a saved task, or add a separate one below.</small>
            </div>
          </div>
          <ul>
            {(expanded ? matches : matches.slice(0, shown)).map((task) => (
              <li key={task.id}>
                <div className="duplicateTask">
                  <b>{task.title}</b>
                  <Summary task={task} />
                </div>
                <div className="duplicateActions">
                  <button
                    type="button"
                    className="border"
                    aria-label={'Open ' + task.title}
                    onClick={() => open(task)}
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    className="border"
                    aria-label={'Add note to ' + task.title}
                    onClick={() => choose(task)}
                  >
                    Add note
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {!expanded && matches.length > shown && (
            <button type="button" className="minorLink" onClick={() => expand(true)}>
              Show {matches.length - shown} more
            </button>
          )}
        </section>
      ),
    dialog: (append: DuplicateActions['append'], busy: boolean) =>
      target && (
        <AppendNote
          task={current ?? target}
          matched={!!current}
          text={text}
          busy={busy}
          change={(value) => type({ ...typed, [target.id]: value })}
          close={() => choose(null)}
          save={() => {
            // Hold the text steady while the plan updates, and keep it if the save fails.
            type({ ...typed, [target.id]: text })
            // An append has no revision to conflict with. After a lost reply the
            // same text must repeat the same operation, never add a second copy.
            const key = target.id + text
            const operation = operations.current.get(key) ?? uid()
            operations.current.set(key, operation)
            append(current ?? target, text, operation)
          }}
        />
      ),
  }
}
