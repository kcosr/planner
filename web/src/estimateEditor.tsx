import { memo, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Eraser, Star, Timer, Users } from 'lucide-react'
import { IconButton } from './app/ui'
import { range, type Entry, type Item } from './calendar'
import { estimateChanged, estimateChoices, estimateLabel, validEstimate } from './estimates'
import { Origin } from './listMarker'
import { usePreferences } from './preferences'
import './estimateEditor.css'

export type EstimateGroup = { name?: string; rows: Entry[] }
type Props = {
  title: string
  showSource: boolean
  groups: EstimateGroup[]
  tasks: Item[]
  changed: number
  values: ReadonlyMap<string, string>
  change: (id: string, value: string) => void
  starred: (id: string) => boolean | undefined
  toggleStar: (id: string) => void
  starring: boolean
  save: () => void
  cancel: () => void
  busy: boolean
  retry: boolean
  problems: ReadonlyMap<string, string>
  resolve: (id: string) => void
}

const phone = () => !!window.PlannerAndroid || matchMedia('(max-width: 760px), (pointer: coarse)').matches
const field = (id: string) => document.getElementById('estimate-' + id) as HTMLInputElement
function duration(minutes: number) {
  if (minutes < 60) return minutes + 'm'
  const hours = Math.floor(minutes / 60)
  return hours + 'h' + (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '')
}

function reveal(id: string) {
  const input = field(id)
  const row = input.closest<HTMLElement>('.estimateRow')!
  const pane = row.closest<HTMLElement>('.scroll')!
  const target = row.offsetHeight <= pane.clientHeight ? row : input
  target.scrollIntoView({ block: 'nearest' })
}

const EstimateRow = memo(function EstimateRow({
  i,
  p,
  showSource,
  repeat,
  selected,
  last,
  text,
  focus,
  toggleStar,
  locked,
  select,
  change,
  problem,
  resolve,
}: Entry &
  Pick<Props, 'change' | 'showSource' | 'toggleStar'> & {
    repeat: boolean
    selected: boolean
    last: boolean
    text: string
    focus?: boolean
    locked: boolean
    select: (id: string) => void
    problem?: string
    resolve?: Props['resolve']
  }) {
  const { settings } = usePreferences()
  const firstTap = useRef(false)
  const error = problem || (!validEstimate(text) && 'Enter a whole number from 1 to 1440 minutes.')
  const session = p?.start != null && range(p.start, p.minutes, p.day)
  const id = i.id
  function choose() {
    select(id)
    if (!phone()) field(id).focus({ preventScroll: true })
    reveal(id)
  }
  return (
    <div className="estimateRow row" data-selected={selected}>
      {i.event && <Users />}
      <div className="grow" onClick={i.event || locked || repeat ? undefined : choose}>
        <div className="estimateName">
          {i.event && focus && <Star fill="currentColor" />}
          {i.done ? <s>{i.title}</s> : i.title}
        </div>
        <div className="estimateMeta row wrap">
          {showSource && <Origin list={i.list} />}
          {settings.showTags && i.tags.map((t) => <span key={t}>#{t}</span>)}
          {session && <span className="estimateTime">{session}</span>}
        </div>
        {!repeat && error && (
          <small id={'estimate-error-' + id} className="danger">
            {error}
            {problem && (
              <button aria-label={'Review ' + i.title} disabled={locked} onClick={() => resolve!(id)}>
                Review
              </button>
            )}
          </small>
        )}
      </div>
      {!i.event && (
        <IconButton
          className="icon estimateStar"
          label={'Focus · ' + i.title}
          title={
            (focus ? 'Remove from Focus' : 'Add to Focus') +
            ' · Saves immediately' +
            (repeat ? '' : ' · Alt+Enter')
          }
          aria-pressed={!!focus}
          aria-keyshortcuts={repeat ? undefined : 'Alt+Enter'}
          tabIndex={-1}
          disabled={locked || focus === undefined}
          onClick={() => toggleStar(id)}
        >
          <Star fill={focus ? 'currentColor' : 'none'} />
        </IconButton>
      )}
      {i.event ? (
        <small>Appointment</small>
      ) : repeat ? (
        <button
          aria-label={'Jump to estimate for ' + i.title}
          className="estimateCopy"
          disabled={locked}
          onClick={choose}
        >
          {text ? estimateLabel(text) : '—'} <ArrowUp />
        </button>
      ) : (
        <label className="estimateField" data-edited={estimateChanged(i, text)}>
          <input
            id={'estimate-' + id}
            aria-label={i.title + ', minutes'}
            aria-invalid={!!error}
            aria-describedby={error ? 'estimate-error-' + id : undefined}
            inputMode="numeric"
            enterKeyHint={last ? 'done' : 'next'}
            autoComplete="off"
            spellCheck={false}
            placeholder="—"
            disabled={locked}
            value={text}
            onChange={(e) => change(id, e.currentTarget.value)}
            onFocus={(e) => {
              select(id)
              e.currentTarget.select()
            }}
            onPointerDown={(e) => {
              firstTap.current = document.activeElement !== e.currentTarget
            }}
            onClick={(e) => {
              // The first tap can place the caret after focus has selected the text.
              if (firstTap.current) e.currentTarget.select()
              firstTap.current = false
            }}
          />
          <span>min</span>
        </label>
      )}
    </div>
  )
})

export function EstimateEditor({
  title,
  showSource,
  groups,
  tasks,
  changed,
  values,
  change,
  starred,
  toggleStar,
  starring,
  save,
  cancel,
  busy,
  retry,
  problems,
  resolve,
}: Props) {
  const missing: number[] = []
  const invalid: number[] = []
  let total = 0
  tasks.forEach((i, index) => {
    const text = values.get(i.id)!
    const valid = validEstimate(text)
    if (!valid || problems.has(i.id)) invalid.push(index)
    if (!text) missing.push(index)
    else if (valid) total += Number(text)
  })
  const first = missing[0] ?? 0
  const [selected, select] = useState(tasks[first].id)
  const index = tasks.findIndex((i) => i.id === selected)
  const position = index < 0 ? first : index
  const active = tasks[position].id
  const activeText = values.get(active)!
  const minutes = validEstimate(activeText) ? Number(activeText) : undefined
  const last = tasks.at(-1)!.id
  const end = active === last
  // A star write occupies the store, but typing and presets can continue.
  const locked = busy || retry
  const canSave = !busy && !starring && (retry || (changed > 0 && !invalid.length))
  const editor = useRef<HTMLElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const touch = useRef(false)

  useLayoutEffect(() => {
    if (phone()) editor.current!.focus({ preventScroll: true })
    else field(active).focus({ preventScroll: true })
    // Some mobile browsers resize only the visual viewport when the IME
    // opens. Fit the workspace to it while editing, leaving pinch zoom alone.
    const view = window.visualViewport
    if (!view) return
    const app = editor.current!.closest<HTMLElement>('.app')!
    const fit = () => {
      const reduced = view.scale === 1 && view.height < innerHeight
      app.style.height = reduced ? view.height + 'px' : ''
      app.style.top = reduced ? view.offsetTop + 'px' : ''
    }
    fit()
    view.addEventListener('resize', fit)
    view.addEventListener('scroll', fit)
    return () => {
      view.removeEventListener('resize', fit)
      view.removeEventListener('scroll', fit)
      app.style.height = app.style.top = ''
    }
  }, [])
  useLayoutEffect(() => {
    if (selected !== active) select(active)
    reveal(active)
    const observer = new ResizeObserver(() => reveal(active))
    observer.observe(pane.current!)
    observer.observe(field(active).closest('.estimateRow')!)
    return () => observer.disconnect()
  }, [active])

  function move(id: string, typing = !touch.current && !phone()) {
    select(id)
    if (typing) field(id).focus({ preventScroll: true })
    else field(active).blur()
    reveal(id)
  }
  function step(by: number, typing?: boolean) {
    const next = tasks[position + by]
    if (next) move(next.id, typing)
    else if (by > 0 && phone()) field(active).blur()
  }
  function fill(text: string) {
    // Android can hide its keyboard but leave the input focused. Blur
    // before changing the value, including Clear on the final row.
    field(active).blur()
    change(active, text)
    move(tasks[position + 1]?.id ?? active)
  }
  function jump() {
    const targets = invalid.length ? invalid : missing
    const next = targets.find((n) => n > position) ?? targets[0]
    move(tasks[next].id)
  }
  const seen = new Set<string>()
  return (
    <section
      className="estimateEditor"
      aria-label="Edit estimates"
      ref={editor}
      tabIndex={-1}
      onPointerDownCapture={(e) => {
        touch.current = e.pointerType !== 'mouse'
        if (e.target instanceof Element && e.target.closest('.estimateStar')) {
          // Keep the active input, its selection and the phone keyboard as they are.
          e.preventDefault()
          return
        }
        // Android can keep the text selection menu floating over the
        // next row after a selected input loses focus.
        const input = field(active)
        if (touch.current && e.target !== input && document.activeElement === input) input.setSelectionRange(0, 0)
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        touch.current = false
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault()
          if (canSave) save()
        } else if (e.target instanceof HTMLInputElement && e.altKey && e.key === 'Enter') {
          e.preventDefault()
          if (!e.repeat && !locked) toggleStar(active)
        } else if (e.target instanceof HTMLInputElement && ['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault()
          step(e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1, true)
        }
      }}
    >
      <div className="estimateHeader">
        <div className="row">
          <h1 className="grow clip" title={title}>
            {title}
          </h1>
          <button disabled={busy} onClick={cancel}>
            Cancel
          </button>
          <button
            className="primary"
            aria-label={retry ? 'Retry save' : 'Save'}
            disabled={!canSave}
            data-waiting={starring && changed > 0 && !invalid.length}
            onClick={save}
          >
            {retry ? 'Retry save' : changed ? 'Save (' + changed + ')' : 'Save'}
          </button>
        </div>
        <div className="estimateSummary row">
          <h2 className="row">
            <Timer />
            Edit estimates
          </h2>
          <span className="grow muted">
            {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}
          </span>
          <output aria-label="Total estimated time">{duration(total)}</output>
          <button
            className={invalid.length ? 'danger' : ''}
            aria-label={invalid.length ? 'Jump to invalid estimate' : 'Jump to next missing estimate'}
            onClick={jump}
            disabled={locked || !(invalid.length || missing.length)}
          >
            {invalid.length
              ? invalid.length + ' to fix'
              : missing.length
                ? missing.length + ' missing'
                : 'All set'}
            {invalid.length || missing.length ? <ArrowDown /> : <Check />}
          </button>
        </div>
      </div>
      <div className="scroll" ref={pane}>
        {groups
          .filter((g) => g.rows.length)
          .map(({ name, rows }) => (
            <div className="estimateGroup" key={name ?? ''}>
              {name && <h3>{name}</h3>}
              {rows.map(({ i, p }) => {
                const repeat = seen.has(i.id)
                seen.add(i.id)
                const problem = problems.get(i.id)
                return (
                  <EstimateRow
                    key={p?.id ?? i.id}
                    i={i}
                    p={p}
                    showSource={showSource}
                    repeat={repeat}
                    selected={!repeat && i.id === active}
                    last={last === i.id}
                    text={values.get(i.id) ?? ''}
                    focus={starred(i.id)}
                    toggleStar={toggleStar}
                    locked={locked}
                    select={select}
                    change={change}
                    problem={problem}
                    resolve={problem ? resolve : undefined}
                  />
                )
              })}
            </div>
          ))}
      </div>
      <div className="estimateBar">
        <div className="estimateChoices row" role="group" aria-label="Quick estimates in minutes">
          {estimateChoices.map((n) => (
            <button
              key={n}
              disabled={locked}
              className="border"
              aria-label={n === 1 ? '1 minute' : n + ' minutes'}
              aria-pressed={minutes === n}
              onClick={() => fill(String(n))}
            >
              {n}m
            </button>
          ))}
        </div>
        <div className="estimateSteps row">
          <button disabled={locked} aria-label="Clear estimate" onClick={() => fill('')}>
            <Eraser />
            Clear
          </button>
          <span className="muted">
            {position + 1} of {tasks.length}
          </span>
          <IconButton
            className="border"
            label="Previous task"
            disabled={locked || !position}
            onClick={() => step(-1)}
          >
            <ArrowUp />
          </IconButton>
          <button className="estimateNext" disabled={locked || end} aria-label="Next task" onClick={() => step(1)}>
            Next
            <ArrowDown />
          </button>
        </div>
      </div>
    </section>
  )
}
