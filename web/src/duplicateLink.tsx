import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link2 } from 'lucide-react'
import { Dialog } from './app/ui'
import { dateLabel, type Item } from './calendar'
import { linkMatches, noteFromShare } from './links'
import { ListDot } from './listMarker'
import type { SaveOutcome } from './records'
import { useFormDraft } from './store'
import './duplicateLink.css'

/** Tells what a saved note leaves behind: a draft with nothing more to save, one
 * with other changes, or none because the user already left it. */
type Settle = (outcome: SaveOutcome, retry: () => void) => 'done' | 'edited' | 'gone'
export type DuplicateActions = {
  open: (task: Item) => void
  append: (task: Item, text: string, settled: Settle) => void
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

const unconfirmedNote = (title: string) => 'Planner could not confirm that this note was added to “' + title + '”.'

function AppendNote({
  task,
  matched,
  unconfirmed,
  text,
  busy,
  change,
  close,
  save,
}: {
  task: Item
  matched: boolean
  unconfirmed: boolean
  text: string
  busy: boolean
  change: (text: string) => void
  close: () => void
  save: () => void
}) {
  const ready = unconfirmed || (matched && !!text.trim())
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
            readOnly={unconfirmed}
            placeholder="Add notes or paste Markdown…"
            onChange={(e) => change(e.target.value)}
          />
          <small>
            {task.notes ? 'Goes below the current notes. ' : ''}
            Everything else on the task stays the same.
          </small>
        </label>
        {unconfirmed ? (
          <small role="status">{unconfirmedNote(task.title)} Try again before changing it.</small>
        ) : (
          !matched && (
            <small className="danger" role="alert">
              This task was deleted or its link changed. Go back to use this note elsewhere.
            </small>
          )
        )}
        <div className="actions">
          <button type="button" onClick={close}>
            Back
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            {unconfirmed ? 'Try again' : 'Add note'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

// Matches follow the draft's URL and the current plan, including tasks outside
// the active view. The draft holds one unfinished note. It follows the user to
// another match, and stays in the draft if every match goes away.
export function useDuplicateLinks(draft: Item, items: Item[], enabled: boolean, edited: boolean) {
  const { id, url } = draft
  // Saving the draft adds it to the plan just before the editor closes.
  const matches = useMemo(
    () => (enabled ? linkMatches(items, url).filter((i) => i.id !== id) : []),
    [enabled, items, url, id],
  )
  const [expanded, expand] = useState(false)
  const [target, choose] = useState<Item | null>(null)
  const [note, type] = useState<string | null>(null)
  const [unconfirmed, hold] = useState<{ title: string; retry: () => void } | null>(null)
  const [missing, miss] = useState('')
  // A retry runs the callback from the first attempt. Read the draft as it is
  // when the note is saved, including changes made while waiting to try again.
  // The share owns Retry even after Back closes the note dialog.
  const noteForm = useFormDraft()
  const draftEdited = useRef(edited)
  const latest = useRef({ note, target })
  useLayoutEffect(() => {
    draftEdited.current = edited
    latest.current = { note, target }
  }, [edited, note, target])
  const find = (id: string) => matches.find((i) => i.id === id)
  const current = target && find(target.id)
  const text = target ? (note ?? noteFromShare(draft, target)) : ''
  const pick = (task: Item) => {
    miss('')
    choose(task)
  }
  return {
    matched: matches.length > 0,
    // An Add receipt can close an unchanged or already appended note.
    // Editing a note while Add was unconfirmed keeps that work open.
    canClose: () => !latest.current.target && (latest.current.note === null || latest.current.note === note),
    find,
    /** Explain why Open kept the draft instead. */
    miss,
    /** Why leaving the draft now would lose a note, or empty if nothing is at stake. */
    warning: unconfirmed
      ? unconfirmedNote(unconfirmed.title)
      : note?.trim()
        ? 'Your unfinished note has not been added to a task.'
        : '',
    panel: (open: (task: Item) => void, keep: (note: string) => void) => (
      <>
        {matches.length > 0 && (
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
                      disabled={!!unconfirmed}
                      onClick={() => pick(task)}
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
        )}
        {missing && (
          <small className="danger" role="alert">
            “{missing}” was deleted or its link changed. Your draft is still here.
          </small>
        )}
        {note !== null && !target && (
          <section className="unfinishedNote" aria-label="Unfinished note">
            <label>
              Unfinished note
              <textarea rows={3} value={note} readOnly={!!unconfirmed} onChange={(e) => type(e.target.value)} />
            </label>
            <div className="row">
              <small className="grow">
                {unconfirmed
                  ? unconfirmedNote(unconfirmed.title)
                  : matches.length > 0
                    ? 'Add it to a saved task above, or use it in this new one.'
                    : 'No saved task has this link now. You can use the note in this new one.'}
              </small>
              {unconfirmed ? (
                <button type="button" className="border" onClick={unconfirmed.retry}>
                  Try again
                </button>
              ) : (
                <button
                  type="button"
                  className="border"
                  disabled={!note.trim()}
                  onClick={() => {
                    type(null)
                    keep(note)
                  }}
                >
                  Use in new task
                </button>
              )}
            </div>
          </section>
        )}
      </>
    ),
    dialog: (append: DuplicateActions['append'], busy: boolean) =>
      target && (
        <AppendNote
          task={current ?? target}
          matched={!!current}
          unconfirmed={!!unconfirmed}
          text={text}
          busy={busy}
          change={type}
          close={() => {
            if (!note?.trim()) type(null)
            choose(null)
          }}
          save={() => {
            if (unconfirmed) return unconfirmed.retry()
            if (!current) return
            // Hold the text steady while the plan updates, and keep it if the save fails.
            type(text)
            append(current, text, (outcome, retry) => {
              noteForm.remember(outcome === 'unknown' ? retry : undefined)
              if (!noteForm.current()) return 'gone'
              hold(outcome === 'unknown' ? { title: current.title, retry } : null)
              if (outcome === 'saved') {
                type(null)
                choose(null)
              }
              return draftEdited.current ? 'edited' : 'done'
            })
          }}
        />
      ),
  }
}
