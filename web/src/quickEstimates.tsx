import { useCallback, useEffect, useImperativeHandle, useMemo, useState, type Ref } from 'react'
import { Confirm, Dialog } from './app/ui'
import { useAttempt, type Sent } from './attempt'
import type { Item } from './calendar'
import { EstimateEditor, type EstimateGroup } from './estimateEditor'
import { estimateChanged, estimateLabel, estimateText, updateEstimates, validEstimate } from './estimates'
import type { SaveOptions } from './records'
import { toggleEstimateFocus, useStore } from './store'

export type EstimateScope = { title: string; showSource: boolean; groups: EstimateGroup[] }

function tasks(groups: EstimateGroup[]) {
  const byId = new Map<string, Item>()
  for (const { rows } of groups) for (const { i } of rows) if (!i.event) byId.set(i.id, i)
  return Array.from(byId.values())
}

export function QuickEstimates({
  scope,
  back,
  close,
  save,
  notify,
}: {
  scope: EstimateScope
  back: Ref<() => void>
  close: () => void
  save: (message: string, options: SaveOptions, sent: Sent, finish: () => void) => void
  notify: (message: string) => void
}) {
  const {
    library: { items },
    busy,
    focusEdits,
    focusNotice,
  } = useStore()
  const pending = new Map(focusEdits.map(({ id, starred }) => [id, starred]))
  const saving = busy && !pending.size
  // Keep the rows the owner saw, even across midnight, a filter change on
  // another device or a sync that would otherwise reorder the next field.
  const [groups, setGroups] = useState(scope.groups)
  const originals = useMemo(() => tasks(groups), [groups])
  const [values, setValues] = useState(() => new Map(originals.map((i) => [i.id, estimateText(i)])))
  const [discarding, discard] = useState(false)
  const [review, setReview] = useState<string>()
  const latest = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const changes = new Map<Item, string>()
  for (const i of originals) {
    const value = values.get(i.id)!
    if (estimateChanged(i, value)) changes.set(i, value)
  }
  const content = Array.from(changes, ([i, value]) => [i.id, i.estimateMinutes, value])
  const attempt = useAttempt(content)
  const problems = new Map<string, string>()
  if (!attempt.unconfirmed && !saving) {
    for (const i of changes.keys()) {
      const current = latest.get(i.id)
      if (!current) problems.set(i.id, 'Task deleted elsewhere')
      else if (current.estimateMinutes !== i.estimateMinutes) problems.set(i.id, 'Estimate changed elsewhere')
    }
  }
  const edited = changes.size > 0
  useEffect(() => {
    if (!edited) return
    const guard = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [edited])

  function cancel() {
    if (saving) return
    if (edited) discard(true)
    else close()
  }
  useImperativeHandle(back, () => cancel)

  function submit() {
    if (busy || pending.size || attempt.retryUnchanged()) return
    if (!edited || problems.size || [...changes.values()].some((text) => !validEstimate(text))) return
    save(
      changes.size === 1 ? '1 estimate saved' : changes.size + ' estimates saved',
      {
        build: updateEstimates(changes),
        conflict: () => notify('Nothing was saved. Review the latest estimates and try again.'),
      },
      attempt(content),
      close,
    )
  }
  const change = useCallback((id: string, value: string) => {
    setValues((prior) => new Map(prior).set(id, value))
  }, [])
  const original = review && originals.find((i) => i.id === review)
  const saved = review ? latest.get(review) : undefined
  function resolve(id: string, keep: boolean) {
    setReview(undefined)
    if (!saved && originals.length === 1) return close()
    // Rebase only the reviewed task. Keep other typed values, including
    // invalid or incomplete ones, and all occurrences in their old slots.
    setGroups(
      groups.map((g) => ({
        ...g,
        rows: saved
          ? g.rows.map((row) => (row.i.id === id ? { ...row, i: saved } : row))
          : g.rows.filter(({ i }) => i.id !== id),
      })),
    )
    if (!saved) {
      const remaining = new Map(values)
      remaining.delete(id)
      setValues(remaining)
    } else if (!keep) change(id, estimateText(saved))
  }
  return (
    <>
      <EstimateEditor
        title={scope.title}
        showSource={scope.showSource}
        groups={groups}
        tasks={originals}
        changed={changes.size}
        values={values}
        change={change}
        starred={(id) => (latest.has(id) ? (pending.get(id) ?? latest.get(id)?.focus) : undefined)}
        toggleStar={toggleEstimateFocus}
        starring={!!pending.size}
        save={submit}
        cancel={cancel}
        busy={saving}
        retry={attempt.unconfirmed}
        problems={problems}
        resolve={setReview}
      />
      <span role="status" className="estimateNotice">
        {focusNotice}
      </span>
      {discarding && (
        <Confirm
          title="Discard changes?"
          body={
            attempt.unconfirmed
              ? 'The last save could not be confirmed. Discarding this draft does not cancel that request.'
              : 'Your changes to the estimates have not been saved.'
          }
          action="Discard changes"
          onAccept={close}
          close={() => discard(false)}
          locked={saving}
        />
      )}
      {original && (
        <Dialog title="Review estimate" close={() => setReview(undefined)}>
          <div className="stack">
            <b>{saved?.title ?? original.title}</b>
            {saved ? (
              <>
                <p>Saved elsewhere · {estimateLabel(estimateText(saved))}</p>
                <p>Your draft · {estimateLabel(values.get(original.id)!)}</p>
                <div className="actions">
                  <button onClick={() => resolve(original.id, false)}>Use saved</button>
                  <button className="primary" onClick={() => resolve(original.id, true)}>
                    Keep mine
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>This task was deleted elsewhere. Remove it from the draft to continue.</p>
                <div className="actions">
                  <button onClick={() => resolve(original.id, false)}>Remove from draft</button>
                </div>
              </>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
