import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Check,
  Circle,
  GripVertical,
  ListChecks,
  Pencil,
  Plus,
  X,
} from 'lucide-react'
import { Dialog, IconButton } from './app/ui'
import { uid, type Item } from './calendar'
import { checked, moveStep, progress, progressLabel, splitStep, written, type Step } from './checklist'
import './checklist.css'

function Count({ steps }: { steps: Step[] }) {
  return (
    <span className="stepCount" role="status" aria-label={progressLabel(steps)}>
      {progress(steps)}
    </span>
  )
}

// Showing the dialog moves focus to this element and scrolls it into view.
function focusOnOpen(element: HTMLElement | null) {
  if (element) element.autofocus = true
}

/** Edit steps as part of the task draft. Nothing is saved until the task is. */
export function ChecklistField({
  steps,
  change,
  opened,
}: {
  steps: Step[]
  change: (steps: Step[]) => void
  opened?: boolean
}) {
  // The row for the next step is always ready. It joins the draft with its
  // first character and keeps its identity, so typing is never interrupted.
  const [end, setEnd] = useState(uid)
  const [menu, openMenu] = useState<{ id: string; anchor: HTMLElement }>()
  const [notice, announce] = useState('')
  const [empty] = useState(!steps.length)
  const list = useRef<HTMLUListElement>(null)
  // Where focus goes once a change to the rows is on screen. Moving between
  // existing rows never waits, or a later render would pull focus back.
  const focus = useRef<{ id: string; control?: 'remove'; start?: boolean }>(undefined)
  const dragged = useRef(false)
  const stop = useRef<() => void>(undefined)
  useEffect(() => () => stop.current?.(), [])
  useLayoutEffect(() => {
    const next = focus.current
    focus.current = undefined
    if (!next) return
    if (next.control) row(next.id)?.querySelector<HTMLElement>('.removeStep')?.focus()
    else enter(next.id, next.start)
  })
  function row(id: string) {
    return list.current?.querySelector(`[data-step="${CSS.escape(id)}"]`)
  }
  function enter(id: string, start?: boolean) {
    const text = row(id)?.querySelector('textarea')
    if (!text) return
    text.focus()
    const caret = start ? 0 : text.value.length
    text.setSelectionRange(caret, caret)
  }
  const rows: Step[] = [...steps, { id: end, title: '', done: false }]

  function edit(step: Step, text: string) {
    const added = step.id === end
    const all = added ? rows : steps
    const nextEnd = added ? uid() : end
    if (!/[\r\n]/.test(text)) {
      if (added && !text) return
      change(all.map((s) => (s.id === step.id ? { ...s, title: text } : s)))
    } else {
      // An empty row has nothing to split.
      if (!text.trim()) return
      const next = splitStep(all, step.id, text, nextEnd, uid)
      const pasted = next.steps.length > all.length + 1
      focus.current = { id: next.focus, start: !pasted }
      change(next.steps)
    }
    setEnd(nextEnd)
  }
  function move(step: Step, to: number) {
    const at = steps.findIndex((s) => s.id === step.id)
    if (at < 0 || to === at || to < 0 || to >= steps.length) return
    change(moveStep(steps, step.id, to))
    announce(`Moved ${step.title || 'step'} to ${to + 1} of ${steps.length}`)
  }
  function remove(step: Step) {
    announce(`Removed ${step.title || 'step'}`)
    change(steps.filter((s) => s.id !== step.id))
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>, step: Step, k: number) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return
    const { value, selectionStart: from, selectionEnd: to } = e.currentTarget
    const offset = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (e.altKey) {
      if (!offset || step.id === end) return
      e.preventDefault()
      move(step, k + offset)
    } else if (offset) {
      // Arrows move through wrapped text first, then to the next step.
      const edge = offset < 0 ? 0 : value.length
      const next = rows[k + offset]
      if (from !== edge || to !== edge || !next) return
      e.preventDefault()
      enter(next.id)
    } else if (e.key === 'Backspace' && !value) {
      e.preventDefault()
      const next = rows[k - 1] ?? (step.id === end ? undefined : rows[k + 1])
      if (!next) return
      if (step.id === end) return enter(next.id)
      focus.current = { id: next.id }
      remove(step)
    }
  }
  const chosen = menu && steps.find((s) => s.id === menu.id)
  const position = chosen ? steps.indexOf(chosen) : -1
  function choose(to: number) {
    openMenu(undefined)
    move(chosen!, to)
  }
  return (
    <div
      className="checklist"
      role="group"
      aria-label="Checklist"
      tabIndex={-1}
      ref={opened && !empty ? focusOnOpen : undefined}
    >
      <div className="row">
        <b className="grow">Checklist</b>
        {written(steps).length > 0 && <Count steps={steps} />}
      </div>
      <ul className="steps" ref={list}>
        {rows.map((step, k) => {
          const added = step.id === end
          const label = step.title.trim() || 'step ' + (k + 1)
          const missing = !!step.revision && !step.title.trim()
          return (
            <li key={step.id} data-step={step.id} className={'step' + (step.done ? ' checked' : '')}>
              {added ? (
                <Plus className="addStep" aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  className="icon stepGrip"
                  aria-label={'Move ' + label}
                  aria-haspopup="menu"
                  title="Drag to reorder, or open for more choices"
                  disabled={steps.length < 2}
                  onPointerDown={(e) => {
                    stop.current?.()
                    dragged.current = false
                    stop.current = dragStep(e, (to) => {
                      dragged.current = true
                      if (to !== undefined) move(step, to)
                    })
                  }}
                  onClick={(e) => {
                    if (!dragged.current) openMenu({ id: step.id, anchor: e.currentTarget })
                    dragged.current = false
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                    e.preventDefault()
                    move(step, k + (e.key === 'ArrowUp' ? -1 : 1))
                  }}
                >
                  <GripVertical />
                </button>
              )}
              {!added && (
                <label className="stepCheck">
                  <input
                    type="checkbox"
                    aria-label={'Done · ' + label}
                    checked={step.done}
                    onChange={(e) =>
                      change(steps.map((s) => (s.id === step.id ? { ...s, done: e.target.checked } : s)))
                    }
                  />
                </label>
              )}
              <span className="stepText" data-text={step.title} key="text">
                <textarea
                  rows={1}
                  ref={added && opened && empty ? focusOnOpen : undefined}
                  aria-label={added ? 'New step' : 'Step ' + (k + 1)}
                  aria-invalid={missing}
                  aria-describedby={missing ? step.id : undefined}
                  placeholder={added ? 'Add a step' : undefined}
                  enterKeyHint="next"
                  value={step.title}
                  onChange={(e) => edit(step, e.target.value)}
                  onKeyDown={(e) => onKeyDown(e, step, k)}
                />
              </span>
              {!added && (
                <IconButton
                  label={'Remove ' + label}
                  className="icon removeStep"
                  onClick={() => {
                    const next = steps[k + 1] ?? steps[k - 1]
                    focus.current = next ? { id: next.id, control: 'remove' } : { id: end }
                    remove(step)
                  }}
                >
                  <X />
                </IconButton>
              )}
              {missing && (
                <small className="danger" id={step.id}>
                  Enter text or remove this step.
                </small>
              )}
            </li>
          )
        })}
      </ul>
      <span role="status" className="stepNotice">
        {notice}
      </span>
      {chosen &&
        createPortal(
          <Dialog title={chosen.title || 'Step'} close={() => openMenu(undefined)} menu={{ anchor: menu.anchor }}>
            <div className="taskActions" role="menu" aria-label="Move step">
              <button type="button" role="menuitem" disabled={!position} onClick={() => choose(position - 1)}>
                <ArrowUp /> Move up
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={position === steps.length - 1}
                onClick={() => choose(position + 1)}
              >
                <ArrowDown /> Move down
              </button>
              <button type="button" role="menuitem" disabled={!position} onClick={() => choose(0)}>
                <ArrowUpToLine /> Move to top
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={position === steps.length - 1}
                onClick={() => choose(steps.length - 1)}
              >
                <ArrowDownToLine /> Move to bottom
              </button>
            </div>
          </Dialog>,
          document.body,
        )}
    </div>
  )
}

/** Follow the finger and mark the gap. The draft changes once, on release. */
function dragStep(e: PointerEvent<HTMLElement>, finish: (to?: number) => void) {
  if (!e.isPrimary || e.button !== 0) return
  const grip: HTMLElement = e.currentTarget
  const source = grip.closest<HTMLElement>('[data-step]')!
  const viewport = grip.closest<HTMLElement>('dialog')!
  // The empty row stays last.
  const rows = [...source.parentElement!.children].slice(0, -1) as HTMLElement[]
  const from = rows.indexOf(source)
  const { pointerId, clientY: startY } = e
  const startTop = viewport.scrollTop
  const listeners = new AbortController()
  const { signal } = listeners
  let moving = false
  let to = from
  let frame = 0

  function preview(y: number) {
    cancelAnimationFrame(frame)
    source.style.translate = '0 ' + (y - startY + viewport.scrollTop - startTop) + 'px'
    const above = rows.filter((row) => {
      const box = row.getBoundingClientRect()
      return row !== source && box.top + box.height / 2 < y
    }).length
    if (above !== to) {
      rows[to].removeAttribute('data-insert')
      to = above
      if (to !== from) rows[to].dataset.insert = to < from ? 'before' : 'after'
    }
    const bounds = viewport.getBoundingClientRect()
    // The save bar covers the last part of the editor.
    const speed = Math.max(0, y - bounds.bottom + 104) - Math.max(0, bounds.top + 56 - y)
    if (speed)
      frame = requestAnimationFrame(() => {
        const top = viewport.scrollTop
        const edge = (speed > 0 ? rows.at(-1)! : rows[0]).getBoundingClientRect()
        if (speed > 0 ? edge.bottom < y : edge.top > y) return
        viewport.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) / 6)
        if (top !== viewport.scrollTop) preview(y)
      })
  }
  function cancel() {
    if (signal.aborted) return
    listeners.abort()
    cancelAnimationFrame(frame)
    source.classList.remove('moving')
    source.style.translate = ''
    rows[to].removeAttribute('data-insert')
  }
  grip.setPointerCapture(pointerId)
  grip.addEventListener(
    'pointermove',
    (ev) => {
      if (ev.pointerId !== pointerId || (!moving && Math.abs(ev.clientY - startY) < 6)) return
      if (!moving) source.classList.add('moving')
      moving = true
      preview(ev.clientY)
    },
    { signal },
  )
  grip.addEventListener(
    'pointerup',
    (ev) => {
      if (ev.pointerId !== pointerId) return
      cancel()
      if (moving) finish(to === from ? undefined : to)
    },
    { signal },
  )
  for (const type of ['pointercancel', 'lostpointercapture'] as const)
    grip.addEventListener(type, cancel, { signal })
  window.addEventListener('blur', cancel, { signal })
  window.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key !== 'Escape') return
      // Cancel the drag without also closing the editor.
      ev.preventDefault()
      ev.stopPropagation()
      cancel()
      if (moving) finish()
    },
    { signal, capture: true },
  )
  return cancel
}

export function ChecklistLink({ i, open }: { i: Item; open: () => void }) {
  if (!i.checklist.length) return null
  return (
    <button
      type="button"
      className={'stepsLink' + (checked(i.checklist) === i.checklist.length ? ' complete' : '')}
      aria-label={'Checklist for ' + i.title + ' · ' + progressLabel(i.checklist)}
      title={'Checklist · ' + progressLabel(i.checklist)}
      onClick={open}
    >
      <ListChecks />
      {progress(i.checklist)}
    </button>
  )
}

/** Every step as saved, for comparing versions. */
export function ChecklistSteps({ steps }: { steps: Pick<Step, 'id' | 'title' | 'done'>[] }) {
  return (
    <ul className="steps savedSteps" aria-label="Checklist">
      {steps.map((s) => (
        <li key={s.id} className={s.done ? 'checked' : undefined}>
          {s.done ? <Check aria-label="Done" /> : <Circle aria-label="Not done" />}
          <span>{s.title}</span>
        </li>
      ))}
    </ul>
  )
}

/** Check steps off directly. Each change saves at once and can be undone. */
export function ChecklistDialog({
  i,
  busy,
  save,
  edit,
  close,
}: {
  i: Item
  busy: boolean
  save: (steps: Step[]) => Promise<boolean>
  edit: () => void
  close: () => void
}) {
  // Taps can arrive faster than saves. Show each one now and send whatever
  // still differs when the current save finishes. After a failed save, keep
  // every choice and send nothing more until the user decides.
  const [wanted, want] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [failed, fail] = useState(false)
  const sending = useRef(false)
  const [leaving, leave] = useState<'edit' | 'close'>()
  const main = useRef<HTMLButtonElement>(null)
  const steps = i.checklist.map((s) => ({ ...s, done: wanted.get(s.id) ?? s.done }))
  const unsaved = steps.filter((s, k) => s.done !== i.checklist[k].done).length
  function discard() {
    want(new Map())
    fail(false)
  }
  useEffect(() => {
    if (busy || sending.current || !wanted.size) return
    // Nothing is left to send, even if another device made the change.
    if (!unsaved) return discard()
    if (failed) return
    sending.current = true
    void save(steps).then((ok) => {
      sending.current = false
      if (ok) want((current) => new Map([...current].filter(([id, done]) => wanted.get(id) !== done)))
      else fail(true)
    })
  }, [busy, failed, wanted, i])
  // The last taps still have to be saved or discarded before this closes.
  useEffect(() => {
    if (!leaving) return
    if (!wanted.size) (leaving === 'edit' ? edit : close)()
    else if (failed) main.current?.focus()
  }, [leaving, failed, wanted])
  // A browser closes a dialog by itself after repeated Escape or Back. The
  // unsaved choices are still here, so show it again.
  useEffect(() => {
    const dialog = main.current!.closest('dialog')!
    const reopen = () => {
      dialog.showModal()
      main.current?.focus()
    }
    dialog.addEventListener('close', reopen)
    return () => dialog.removeEventListener('close', reopen)
  }, [])
  function exit(to: 'edit' | 'close') {
    leave(to)
    if (failed) main.current?.focus()
  }
  return (
    <Dialog title="Checklist" close={() => exit('close')} dismissOnBackdrop>
      <div className="stack checklistPanel">
        <div className="row">
          <b className="grow">{i.title}</b>
          {steps.length > 0 && <Count steps={steps} />}
        </div>
        {steps.length ? (
          <ul className="steps">
            {steps.map((step) => (
              <li key={step.id} className={step.done ? 'checked' : undefined}>
                <label>
                  <input
                    type="checkbox"
                    checked={step.done}
                    onChange={(e) => {
                      want(new Map(wanted).set(step.id, e.target.checked))
                      leave(undefined)
                    }}
                  />
                  <span>{step.title}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <small>This checklist no longer has any steps.</small>
        )}
        <div className="actions">
          {failed && (
            <small className="danger" role="alert">
              {unsaved === 1 ? '1 change is not saved.' : unsaved + ' changes are not saved.'}
            </small>
          )}
          {failed ? (
            <button type="button" key="discard" className="border" onClick={discard}>
              Discard changes
            </button>
          ) : (
            <button type="button" key="edit" className="border" onClick={() => exit('edit')}>
              <Pencil /> Edit checklist
            </button>
          )}
          <button
            type="button"
            key="main"
            ref={main}
            className="primary"
            onClick={() => (failed ? fail(false) : exit('close'))}
          >
            {failed ? 'Try again' : 'Done'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
