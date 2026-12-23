import { useEffect, useId, useRef, useState } from 'react'
import { Confirm, Dialog } from './app/ui'
import { useAttempt } from './attempt'
import { taskLines } from './bulk'
import { usePreferences } from './preferences'
import type { List } from './records'
import { useLibrary } from './store'
import { counted } from './taskReview'
import './bulkEntry.css'

/** Review pasted or typed lines before they become tasks in one step. */
export function BulkEntry({
  text: initial,
  lists,
  preferred,
  tags,
  when,
  hidden,
  close,
  add,
}: {
  text: string
  /** Lists in the current view. They can change while the dialog is open. */
  lists: List[]
  preferred: (List | undefined)[]
  tags?: string[]
  /** Where the new tasks go, such as “Today”. */
  when: string
  /** Why the active view would hide these tasks. */
  hidden?: string
  close: () => void
  add: (titles: string[], list: List, tag: string | undefined, attempt: ReturnType<typeof useAttempt>) => void
}) {
  const [text, edit] = useState(initial)
  const [strip, setStrip] = useState(true)
  const [chosen, setList] = useState<string>()
  const [tagId, setTag] = useState('')
  const [discarding, discard] = useState(false)
  const { busy, catalog } = useLibrary()
  const { settings, device } = usePreferences()
  const field = useRef<HTMLTextAreaElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const prefix = useId()
  const { lines, clean, marked } = taskLines(text)
  const titles = strip ? clean : lines
  // Only a view that matches any of several tags needs a choice.
  const choices = tags && tags.length > 1 ? tags : []
  const tag = catalog.tags.find((t) => t.id === tagId)?.name ?? ''
  const needsTag = choices.length > 0 && !choices.includes(tag)
  const list = [chosen, ...preferred.map((l) => l?.id)].flatMap((id) => lists.find((l) => l.id === id) ?? [])[0]
  // The view can change the suggested list, tags or star after a lost
  // reply. Only a change in the form should start a different request.
  const attempt = useAttempt(text, strip, chosen, tagId)
  const repeating = attempt.matches()
  const ready = titles.length > 0 && !busy && (repeating || (!!list && !needsTag))
  const edited = text !== initial && !!text.trim()
  useEffect(() => {
    // Continue after the pasted text instead of selecting or preceding it.
    field.current?.focus()
    field.current?.setSelectionRange(initial.length, initial.length)
  }, [])

  return (
    <>
      <Dialog title="Add several tasks" close={() => (edited ? discard(true) : close())} locked={busy}>
        <form
          ref={form}
          className="stack compact bulkEntry"
          aria-busy={busy}
          onSubmit={(e) => {
            e.preventDefault()
            if (ready && !attempt.retryUnchanged() && list)
              add(titles, list, choices.length ? tag : undefined, attempt)
          }}
        >
          <label>
            One task per line
            <textarea
              ref={field}
              rows={5}
              value={text}
              readOnly={busy}
              onChange={(e) => edit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return
                e.preventDefault()
                form.current?.requestSubmit()
              }}
            />
          </label>
          {marked && (
            <label className="check">
              <input
                type="checkbox"
                checked={strip}
                disabled={busy}
                onChange={(e) => setStrip(e.target.checked)}
              />
              Remove bullets and numbering
            </label>
          )}
          {(lists.length > 1 || choices.length > 0) && (
            <div className="bulkTarget">
              {lists.length > 1 && (
                <label>
                  List
                  <select
                    aria-label="List"
                    value={list?.id}
                    disabled={busy}
                    onChange={(e) => setList(e.target.value)}
                  >
                    {lists.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {choices.length > 0 && (
                <label>
                  Tag for this view
                  <select
                    value={tag}
                    disabled={busy}
                    onChange={(e) => setTag(catalog.tags.find((t) => t.name === e.target.value)!.id)}
                  >
                    <option value="" disabled>
                      Choose a tag
                    </option>
                    {choices.map((t) => (
                      <option key={t} value={t}>
                        #{t}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          <section className="bulkPreview" aria-labelledby={prefix}>
            <div className="row">
              <h3 id={prefix} className="grow" aria-live="polite">
                {titles.length ? counted(titles.length) : 'Preview'}
              </h3>
              <small>{[list?.name, when, settings.addToTop && 'Add to top'].filter(Boolean).join(' · ')}</small>
            </div>
            {titles.length ? (
              // Scroll a long preview with the keyboard too.
              <ol tabIndex={0} aria-labelledby={prefix}>
                {titles.map((title, n) => (
                  <li key={n}>{title}</li>
                ))}
              </ol>
            ) : (
              <p className="muted">Each line becomes a separate task.</p>
            )}
          </section>
          {repeating ? (
            <small role="status">Adding again retries the original tasks with their original list and tags.</small>
          ) : (
            hidden && <small role="status">{hidden}</small>
          )}
          {!list && !repeating && (
            <p role="alert">This view no longer includes a list for these tasks. Copy your text before closing.</p>
          )}
          <div className="actions">
            {device === 'desktop' && <small className="grow">Ctrl / ⌘ Enter to add</small>}
            <button type="button" disabled={busy} onClick={() => (edited ? discard(true) : close())}>
              Cancel
            </button>
            <button className="primary" disabled={!ready}>
              {!repeating && needsTag && titles.length
                ? 'Choose a tag'
                : titles.length
                  ? 'Add ' + counted(titles.length)
                  : 'Add tasks'}
            </button>
          </div>
        </form>
      </Dialog>
      {/* Outside the dialog, whose own Cancel would otherwise see this one's. */}
      {discarding && (
        <Confirm
          title="Discard these tasks?"
          body={
            attempt.unconfirmed
              ? 'The previous save is unconfirmed. Check the list before adding these tasks again.'
              : 'They haven’t been added yet.'
          }
          action="Discard"
          onAccept={close}
          close={() => discard(false)}
        />
      )}
    </>
  )
}
