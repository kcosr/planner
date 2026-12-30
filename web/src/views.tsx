import { useRef, useState } from 'react'
import { Check, Plus, Star, X } from 'lucide-react'
import { Dialog } from './app/ui'
import type { View } from './calendar'
import { nameIssue, nameKey as key } from './catalogNames'
import { ListDot } from './listMarker'
import { useFormDraft, useLibrary, type FormDraft } from './store'
import { ViewConditions, ViewCount, ViewPreview, useConditions } from './viewConditions'
import { matches, viewLists, viewSummary } from './viewRules'
import './views.css'

const groups = [
  ['tagsAll', 'All of', 'Require every tag'],
  ['tagsAny', 'Any of', 'Require at least one'],
  ['tagsNone', 'None of', 'Exclude any match'],
] as const
type Group = (typeof groups)[number][0]

type TagChoiceProps = {
  choices: string[]
  choose: (tag: string) => void
}

export function TagChoices({ choices, choose }: TagChoiceProps) {
  return (
    <div className="row wrap viewChoices">
      {choices.map((tag) => (
        <button key={tag} type="button" className="border" onClick={() => choose(tag)}>
          #{tag}
        </button>
      ))}
    </div>
  )
}

export function ChooseTag({ choices, choose, close }: TagChoiceProps & { close: () => void }) {
  return (
    <Dialog title="Choose a tag" close={close} dismissOnBackdrop>
      <div className="stack">
        <p>This view matches any of these tags. Choose one for the new item.</p>
        <TagChoices choices={choices} choose={choose} />
        <div className="actions">
          <button onClick={close}>Cancel</button>
        </div>
      </div>
    </Dialog>
  )
}

// Remember which label each choice referred to, including choices that only
// became available while the form was open. A name can be reused after a rename.
function useLabels(labels: { id: string; name: string }[]) {
  const [ids, setIds] = useState(() => new Map(labels.map((l) => [l.name, l.id])))
  function remember(name: string) {
    const id = labels.find((l) => l.name === name)?.id
    if (id && ids.get(name) !== id) setIds(new Map(ids).set(name, id))
  }
  function changed(names: string[], allowNew = false) {
    return names.some((name) => {
      const id = ids.get(name)
      return id ? !labels.some((l) => l.id === id && l.name === name) : !allowNew
    })
  }
  return { ids, remember, changed }
}

export function ViewEditor({
  current,
  focus,
  close,
  save,
  remove,
  apply,
  source,
}: {
  current: View | null
  focus: boolean
  close: () => void
  save: (v: View, draft: FormDraft) => void
  remove?: (draft: FormDraft) => void
  apply?: (v: View) => void
  source?: string
}) {
  const {
    busy,
    library: { items, lists },
    catalog,
  } = useLibrary()
  const listLabels = useLabels(catalog.lists)
  const tagLabels = useLabels(catalog.tags)
  const [v, set] = useState<View>(() => {
    if (!apply) return current ?? { name: '', lists }
    // A saved view can seed a filter, but saving always creates a new view.
    const { id, revision, focusOnOpen, focus: activeFocus, ...rules } = current ?? { name: '', lists: [] }
    return { ...rules, name: '' }
  })
  const [dynamic, setDynamic] = useState(v.lists.length === 0)
  const [naming, setNaming] = useState(false)
  const [picker, pick] = useState<Group>()
  const [search, find] = useState('')
  const opener = useRef<HTMLButtonElement | null>(null)
  const name = v.name.trim()
  const issue = nameIssue('views', name, catalog, apply ? undefined : current?.id)
  const conditions = useConditions(current)
  const draft = useFormDraft(
    JSON.stringify(v),
    // Re-selecting a reused name after a lost reply targets a different label.
    listLabels.ids,
    tagLabels.ids,
    dynamic,
    search,
    conditions.days,
    conditions.soon,
    JSON.stringify(conditions.estimate),
    JSON.stringify(conditions.value),
  )
  const view = {
    ...v,
    ...conditions.value,
    name,
    lists: dynamic ? [] : v.lists,
    excludeLists: dynamic ? (v.excludeLists ?? []) : [],
  }
  const sources = dynamic ? view.excludeLists : v.lists
  const missingSource = dynamic ? !!apply && sources.length === lists.length : !sources.length
  const chosen = groups.flatMap(([group]) => v[group] ?? [])
  // A renamed/deleted label in another window must not be recreated by saving an old form.
  const stale = tagLabels.changed(chosen, !apply) || listLabels.changed(sources)
  const needle = search.trim().replace(/^#/, '').trim()
  const pending = !!search.trim()
  const fresh =
    !apply &&
    needle &&
    !needle.startsWith('#') &&
    !chosen.some((tag) => key(tag) === key(needle)) &&
    !catalog.tags.some((tag) => key(tag.name) === key(needle))
  const available = catalog.tags
    .map((t) => t.name)
    .filter((t) => !chosen.includes(t) && key(t).includes(key(needle)))
    .sort((a, b) => a.localeCompare(b))
  // An untagged item can never satisfy a required tag.
  const needsTag = !!(v.tagsAll?.length || v.tagsAny?.length)
  const conflict = needsTag && view.untagged
  const enabled = !stale && !missingSource && !conditions.invalid && !conflict && !pending && !busy
  const canSave = (name && !issue && enabled) || draft.matches()
  const mode = v.focusOnOpen ?? 'keep'
  const preview = { ...view, focus: (apply && !naming) || mode === 'keep' ? focus : mode === 'on' }
  const results = missingSource || stale || conditions.invalid ? [] : items.filter((i) => matches(i, preview))
  const selected = source && catalog.lists.find((l) => l.id === source)?.name
  const countHint = !selected
    ? 'Across all dates'
    : viewLists(view, [selected]).length
      ? results.filter((item) => item.list === selected).length + ' in ' + selected
      : selected + ' selection will clear'
  function closePicker() {
    find('')
    pick(undefined)
    opener.current?.focus()
  }
  function setCondition(...[key, on]: Parameters<typeof conditions.set>) {
    // An open picker could still add a tag that untagged items never have.
    if (key === 'untagged' && on && picker && picker !== 'tagsNone') {
      find('')
      pick(undefined)
    }
    conditions.set(key, on)
  }
  function toggleTag(group: Group, tag: string) {
    const tags = v[group] ?? []
    if (!tags.includes(tag)) tagLabels.remember(tag)
    set({ ...v, [group]: tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag] })
    closePicker()
  }
  function reset() {
    set({ name: '', lists: [] })
    setDynamic(true)
    pick(undefined)
    find('')
    conditions.reset()
  }
  function saveView() {
    if (canSave && !draft.retryUnchanged()) save(view, draft)
  }
  const viewName = (
    <>
      <label>
        View name
        <input
          value={v.name}
          required
          placeholder="Design work"
          autoFocus={naming}
          onChange={(e) => set({ ...v, name: e.target.value })}
        />
      </label>
      {issue && (
        <small className="danger" role="alert">
          {issue}
        </small>
      )}
      <fieldset className="focusDefault">
        <legend>
          <Star aria-hidden="true" /> Focus when opening this view
        </legend>
        <div className="segment">
          {(['keep', 'on', 'off'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={mode === option}
              onClick={() => set({ ...v, focusOnOpen: option })}
            >
              {option === 'keep' ? 'Keep current setting' : option === 'on' ? 'Turn on' : 'Turn off'}
            </button>
          ))}
        </div>
        <small>
          {mode === 'keep'
            ? 'Focus stays as you last set it.'
            : mode === 'on'
              ? 'Opening this view shows only starred items.'
              : 'Opening this view shows starred and unstarred items.'}{' '}
          You can change it anytime in the header.
        </small>
      </fieldset>
    </>
  )
  const staleWarning = (
    <small role="alert" className="danger">
      A selected list or tag changed elsewhere. Reopen this {apply ? 'filter' : 'view'} to see the changes.
    </small>
  )
  const sourceWarning = (
    <small role="alert" className="danger">
      {dynamic ? 'Leave at least one list available.' : 'Select at least one list.'}
    </small>
  )
  const saveButton = (
    <button className="primary" disabled={!canSave}>
      Save view
    </button>
  )
  if (naming) {
    const back = () => setNaming(false)
    return (
      <Dialog title="Save as view" close={close} onBack={back} locked={busy}>
        <form
          className="stack"
          inert={busy}
          aria-busy={busy}
          onSubmit={(e) => {
            e.preventDefault()
            saveView()
          }}
        >
          {viewName}
          <small className="filterSummary">{viewSummary(view)}</small>
          {stale ? staleWarning : missingSource && sourceWarning}
          <div className="actions">
            <button type="button" onClick={back}>
              Back
            </button>
            {saveButton}
          </div>
        </form>
      </Dialog>
    )
  }
  return (
    <Dialog
      title={apply ? 'Custom filter' : current ? 'Edit view' : 'Save a view'}
      close={close}
      onBack={apply && picker ? closePicker : close}
      locked={busy}
    >
      <form
        className={'stack viewEditor' + (apply ? ' customFilterForm' : '')}
        inert={busy}
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault()
          if (!apply) saveView()
          else if (enabled) apply({ ...view, name: '' })
        }}
      >
        {!apply && viewName}
        <fieldset className="stack compact">
          <legend>Lists</legend>
          <div className="segment">
            <button type="button" aria-pressed={!dynamic} onClick={() => setDynamic(false)}>
              Selected lists
            </button>
            <button type="button" aria-pressed={dynamic} onClick={() => setDynamic(true)}>
              Everything except
            </button>
          </div>
          <small>
            {dynamic
              ? 'Include new lists automatically. Select lists to exclude.'
              : 'Select the lists to include.'}
          </small>
          <div className="row wrap viewChoices" data-excluding={dynamic}>
            {lists.map((l) => {
              const active = sources.includes(l)
              const next = active ? sources.filter((s) => s !== l) : [...sources, l]
              return (
                <button
                  key={l}
                  type="button"
                  className="border"
                  aria-pressed={active}
                  onClick={() => {
                    if (!active) listLabels.remember(l)
                    set(dynamic ? { ...v, excludeLists: next } : { ...v, lists: next })
                  }}
                >
                  {active ? dynamic ? <X /> : <Check /> : <ListDot list={l} />}
                  {l}
                </button>
              )
            })}
          </div>
          {!apply && missingSource && <small className="danger">Select at least one list.</small>}
          {!apply && dynamic && sources.length === lists.length && <small>Only future lists will match.</small>}
        </fieldset>
        <fieldset>
          <legend>Tags</legend>
          {groups.map(([group, title, hint]) => (
            <div key={group} className="viewGroup">
              <div className="row">
                <div className="grow">
                  <b>{title}</b> <small>{hint}</small>
                </div>
                <button
                  type="button"
                  className="addRule"
                  aria-label={'Add tag to ' + title}
                  aria-expanded={picker === group}
                  disabled={group !== 'tagsNone' && view.untagged}
                  title={group !== 'tagsNone' && view.untagged ? 'This view shows untagged items' : undefined}
                  onClick={(e) => {
                    if (picker === group) return closePicker()
                    opener.current = e.currentTarget
                    find('')
                    pick(group)
                  }}
                >
                  <Plus />
                  Add tag
                </button>
              </div>
              {!!v[group]?.length && (
                <div className="row wrap viewChoices">
                  {v[group]!.map((t) => (
                    <button
                      type="button"
                      key={t}
                      className="ruleTag"
                      aria-label={'Remove #' + t + ' from ' + title}
                      onClick={() => toggleTag(group, t)}
                    >
                      #{t}
                      <X />
                    </button>
                  ))}
                </div>
              )}
              {picker === group && (
                <div className="stack compact tagPicker">
                  <input
                    autoFocus
                    value={search}
                    placeholder={apply ? 'Find a tag' : 'Find or create a tag'}
                    aria-label={'Find tag for ' + title}
                    onChange={(e) => find(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        closePicker()
                      }
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        const tag = available.find((t) => key(t) === key(needle)) ?? (fresh ? needle : undefined)
                        if (tag) toggleTag(group, tag)
                      }
                    }}
                  />
                  <div className="row wrap viewChoices">
                    {available.map((t) => (
                      <button key={t} type="button" className="border" onClick={() => toggleTag(group, t)}>
                        #{t}
                      </button>
                    ))}
                    {fresh && (
                      <button type="button" className="border" onClick={() => toggleTag(group, needle)}>
                        <Plus />
                        Create #{needle}
                      </button>
                    )}
                    {apply && !available.length && <small>No other matching tags.</small>}
                    {!apply && pending && !available.length && !fresh && (
                      <small>Choose a tag that isn’t already in a group.</small>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </fieldset>
        <ViewConditions conditions={{ ...conditions, set: setCondition }} needsTag={needsTag} />
        {apply && <small>Applying this filter keeps Focus {focus ? 'on' : 'off'}.</small>}
        {!apply && (stale ? staleWarning : <ViewCount results={results} />)}
        <ViewPreview results={results} />
        {apply ? (
          <div className="filterActions">
            {stale ? (
              staleWarning
            ) : missingSource ? (
              sourceWarning
            ) : (
              <ViewCount results={results} hint={countHint} />
            )}
            <div className="actions">
              <button type="button" onClick={reset}>
                Reset
              </button>
              <button
                type="button"
                className="border"
                autoFocus
                disabled={!enabled}
                onClick={() => {
                  pick(undefined)
                  setNaming(true)
                }}
              >
                Save as view
              </button>
              <button className="primary" disabled={!enabled}>
                Apply
              </button>
            </div>
          </div>
        ) : (
          <div className="actions">
            {remove && (
              <button type="button" className="danger" onClick={() => remove(draft)}>
                Delete view
              </button>
            )}
            <button type="button" onClick={close}>
              Cancel
            </button>
            {saveButton}
          </div>
        )}
      </form>
    </Dialog>
  )
}
