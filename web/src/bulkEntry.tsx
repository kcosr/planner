import { useEffect, useId, useRef, useState } from 'react'
import { Confirm, Dialog } from './app/ui'
import { useAttempt, type Attempt } from './attempt'
import { taskLines } from './bulk'
import { usePreferences } from './preferences'
import { useStore } from './store'
import { counted } from './taskReview'
import './bulkEntry.css'

export type SeveralTasks = {
  /** Text to start with, or null while the dialog is closed. */
  text: string | null
  enter: (text: string | null) => void
  /** Where the new tasks go, such as “Today”. */
  when: string
  add: (titles: string[], list: string, tag: string | undefined, attempt: Attempt) => Promise<boolean>
}

/** Review pasted or typed lines before they become tasks in one step. */
export function BulkEntry({
  several,
  lists,
  list: preferred,
  tags,
  hidden,
  onAdded,
}: {
  several: SeveralTasks
  lists: string[]
  list: string
  tags?: string[]
  /** Why the active view would hide these tasks. */
  hidden?: string
  onAdded: () => void
}) {
  const [initial] = useState(several.text ?? '')
  const [text, edit] = useState(initial)
  const [strip, setStrip] = useState(true)
  const [chosen, setList] = useState(preferred)
  const [tag, setTag] = useState('')
  const [discarding, discard] = useState(false)
  const { busy } = useStore()
  const { settings, device } = usePreferences()
  const attempt = useAttempt()
  const field = useRef<HTMLTextAreaElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const prefix = useId()
  const { lines, clean, marked } = taskLines(text)
  const titles = strip ? clean : lines
  // Only a view that matches any of several tags needs a choice.
  const choices = tags && tags.length > 1 ? tags : []
  const needsTag = choices.length > 0 && !choices.includes(tag)
  const list = lists.includes(chosen) ? chosen : preferred
  const ready = titles.length > 0 && !needsTag && !busy
  const edited = text !== initial && !!text.trim()
  const close = () => several.enter(null)
  useEffect(() => {
    // Continue after the pasted text instead of selecting or preceding it.
    field.current?.focus()
    field.current?.setSelectionRange(initial.length, initial.length)
  }, [])

  async function submit() {
    if (!ready) return
    const choice = choices.length ? tag : undefined
    const request = attempt(titles, list, choice, settings.addToTop)
    if (await several.add(titles, list, choice, request)) onAdded()
  }
  return (
    <>
      <Dialog title="Add several tasks" close={() => (edited ? discard(true) : close())} locked={busy}>
        <form
          ref={form}
          className="stack compact bulkEntry"
          aria-busy={busy}
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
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
                  <select aria-label="List" value={list} disabled={busy} onChange={(e) => setList(e.target.value)}>
                    {lists.map((l) => (
                      <option key={l}>{l}</option>
                    ))}
                  </select>
                </label>
              )}
              {choices.length > 0 && (
                <label>
                  Tag for this view
                  <select value={tag} disabled={busy} onChange={(e) => setTag(e.target.value)}>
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
              <small>{[list, several.when, settings.addToTop && 'Add to top'].filter(Boolean).join(' · ')}</small>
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
          {hidden && <small role="status">{hidden}</small>}
          <div className="actions">
            {device === 'desktop' && <small className="grow">Ctrl / ⌘ Enter to add</small>}
            <button type="button" disabled={busy} onClick={() => (edited ? discard(true) : close())}>
              Cancel
            </button>
            <button className="primary" disabled={!ready}>
              {needsTag && titles.length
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
          body="They haven’t been added yet."
          action="Discard"
          onAccept={close}
          close={() => discard(false)}
        />
      )}
    </>
  )
}
