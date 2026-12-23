import { useRef, useState } from 'react'
import { Check, Plus, X } from 'lucide-react'
import { Dialog } from './app/ui'
import type { View } from './calendar'
import { nameIssue, nameKey as key } from './catalogNames'
import { ListDot } from './listMarker'
import { useFormDraft, useLibrary, type FormDraft } from './store'
import { ViewConditions, ViewPreview, useConditions } from './viewConditions'
import { matches } from './viewRules'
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

export function ViewEditor({
  current,
  close,
  save,
  remove,
}: {
  current: View | null
  close: () => void
  save: (v: View, draft: FormDraft) => void
  remove?: (draft: FormDraft) => void
}) {
  const {
    busy,
    library: { items, lists },
    catalog,
  } = useLibrary()
  const [original] = useState(catalog)
  const [v, set] = useState<View>(current ?? { name: '', lists })
  const [dynamic, setDynamic] = useState(current?.lists.length === 0)
  const [picker, pick] = useState<Group>()
  const [search, find] = useState('')
  const opener = useRef<HTMLButtonElement | null>(null)
  const name = v.name.trim()
  const issue = nameIssue('views', name, catalog, current?.id)
  const conditions = useConditions(current)
  const draft = useFormDraft(
    JSON.stringify(v),
    dynamic,
    search,
    conditions.days,
    conditions.soon,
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
  const missingSource = !dynamic && !sources.length
  const chosen = groups.flatMap(([group]) => v[group] ?? [])
  // A renamed/deleted label in another window must not be recreated by saving an old form.
  const stale =
    original.tags.some(
      (tag) => chosen.includes(tag.name) && !catalog.tags.some((t) => t.id === tag.id && t.name === tag.name),
    ) ||
    original.lists.some(
      (list) =>
        sources.includes(list.name) && !catalog.lists.some((l) => l.id === list.id && l.name === list.name),
    )
  const needle = search.trim().replace(/^#/, '').trim()
  const pending = !!search.trim()
  const fresh =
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
  const enabled =
    name && !issue && !stale && !missingSource && !conditions.invalid && !conflict && !pending && !busy
  const results = missingSource || stale || conditions.invalid ? [] : items.filter((i) => matches(i, view))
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
    set({ ...v, [group]: tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag] })
    closePicker()
  }
  return (
    <Dialog title={current ? 'Edit view' : 'Save a view'} close={close} locked={busy}>
      <form
        className="stack viewEditor"
        inert={busy}
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault()
          if (!draft.retryUnchanged() && enabled) save(view, draft)
        }}
      >
        <label>
          View name
          <input
            value={v.name}
            required
            placeholder="Design work"
            onChange={(e) => set({ ...v, name: e.target.value })}
          />
        </label>
        {issue && <small className="danger">{issue}</small>}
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
                  onClick={() => set(dynamic ? { ...v, excludeLists: next } : { ...v, lists: next })}
                >
                  {active ? dynamic ? <X /> : <Check /> : <ListDot list={l} />}
                  {l}
                </button>
              )
            })}
          </div>
          {missingSource && <small className="danger">Select at least one list.</small>}
          {dynamic && sources.length === lists.length && <small>Only future lists will match.</small>}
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
                    placeholder="Find or create a tag"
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
                    {pending && !available.length && !fresh && (
                      <small>Choose a tag that isn’t already in a group.</small>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </fieldset>
        <ViewConditions
          conditions={{ ...conditions, set: setCondition }}
          needsTag={needsTag}
          starred={!!v.focus}
          setStarred={(focus) => set({ ...v, focus })}
        />
        {stale ? (
          <small role="alert" className="danger">
            A selected list or tag changed elsewhere. Reopen this view to see the changes.
          </small>
        ) : (
          <ViewPreview results={results} />
        )}
        <div className="actions">
          {remove && (
            <button type="button" className="danger" onClick={() => remove(draft)}>
              Delete view
            </button>
          )}
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!enabled && !draft.matches()}>
            Save view
          </button>
        </div>
      </form>
    </Dialog>
  )
}
