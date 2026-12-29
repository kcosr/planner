import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowUpToLine,
  CalendarClock,
  CalendarDays,
  CalendarMinus,
  Clock3,
  Check,
  CheckCheck,
  FastForward,
  History,
  ChevronRight,
  Copy,
  FolderInput,
  ListChecks,
  ListTodo,
  ListX,
  Pencil,
  Star,
  Sun,
  Trash2,
  Undo2,
} from 'lucide-react'
import { Dialog } from './app/ui'
import { ListPicker } from './picker'
import { useFormDraft, useLibrary } from './store'
import { progress } from './checklist'
import {
  datedLabel,
  dayEntry,
  isRoutine,
  isMissed,
  name,
  planOrder,
  time,
  today,
  upcomingPlans,
  type Item,
  type Plan,
} from './calendar'
import { doneOn, skipTo } from './deadlines'
import { keepAction, useKeptLists } from './keepOnList'
import { todaysEntry, type Destination, type Organize } from './organizer'
import { dayBlockReason } from './reschedule'
import { usePreferences } from './preferences'

export type MenuContext = {
  orderFrom?: Destination
  planningDay?: number
  anchor?: HTMLElement
  placement?: Plan
  moveOnly?: boolean
  calendar?: boolean
  canSelect?: boolean
}

export type TaskPanel = 'actions' | 'move' | 'plans'

export function plannedWork(i: Item, placement?: Plan) {
  return upcomingPlans(i).filter((p) => !p.routine || p.day >= today || p.id === placement?.id)
}

function dayLabel(p: Plan) {
  return p.day === today ? 'Today' : name(p.day)
}

// A calendar action belongs to the occurrence that was clicked. A task
// can also have other sessions, Day entries and an independent deadline.
export function CalendarActions({
  o,
  i,
  p,
  anchor,
  close,
  showList,
}: {
  o: Organize
  i: Item
  p: Plan
  anchor?: HTMLElement
  close: () => void
  showList: () => void
}) {
  const active = !doneOn(i, p) && !p.finished
  const missed = isMissed(i, p)
  return (
    <Dialog title={i.title} close={close} menu={{ anchor }}>
      <div className="taskActions" role="menu" aria-label={i.event ? 'Appointment actions' : 'Session actions'}>
        <button role="menuitem" onClick={() => o.open(i, p)}>
          <Pencil /> {i.event ? 'Edit appointment' : 'Edit session'}
        </button>
        {!i.event && !i.done && (
          <button role="menuitem" onClick={() => o.finish(i, p)}>
            {p.finished ? <Undo2 /> : <Check />}
            {p.finished ? 'Reopen this session' : 'Finish this session'}
          </button>
        )}
        {!i.event && i.checklist.length > 0 && (
          <button role="menuitem" onClick={() => o.checklist(i)}>
            <ListChecks /> Checklist <span className="stepCount">{progress(i.checklist)}</span>
          </button>
        )}
        {!i.event && active && !todaysEntry(i) && (
          <button role="menuitem" onClick={() => o.today(i)}>
            <Sun /> Add to Today
          </button>
        )}
        {missed && (
          <button role="menuitem" onClick={() => o.reschedule({ i, p })}>
            <CalendarClock />
            Reschedule…
          </button>
        )}
        {!i.event && active && !missed && p.day <= today && (
          <button role="menuitem" onClick={() => o.defer(i, p, false)}>
            <Clock3 /> Later today
          </button>
        )}
        {active && !missed && (
          <button role="menuitem" onClick={() => o.defer(i, p, true)}>
            <CalendarClock /> Next week
          </button>
        )}
        <button role="menuitem" onClick={showList}>
          <ListTodo /> Show in {i.list}
        </button>
        {!i.event && (
          <button role="menuitem" onClick={() => o.duplicate(i)}>
            <Copy /> Duplicate task
          </button>
        )}
        {!i.event && (
          <button role="menuitem" onClick={() => o.removeFromRow(i, p)}>
            <CalendarMinus /> Unschedule
          </button>
        )}
        <button role="menuitem" className="danger" onClick={() => (i.event ? o.remove(i, p) : o.deleteTask(i))}>
          <Trash2 /> {i.event ? 'Delete appointment' : 'Delete task'}
        </button>
      </div>
    </Dialog>
  )
}

export function TaskActions({
  o,
  i,
  close,
  panel,
  show,
  placement,
  anchor,
  moveOnly,
  canSelect,
  planningDay,
  order,
}: MenuContext & {
  o: Organize
  i: Item
  close: () => void
  panel: TaskPanel
  show: (panel: TaskPanel) => void
  order?: { top?: () => void; bottom?: () => void }
}) {
  const { busy, catalog } = useLibrary()
  const [to, set] = useState(() => catalog.lists.find((l) => l.name === i.list)?.id)
  const target = catalog.lists.find((l) => l.id === to)
  const draft = useFormDraft(to, panel)
  const showKeys = usePreferences().device === 'desktop'
  const selector = useRef<HTMLButtonElement>(null)
  const planList = useRef<HTMLDivElement>(null)
  const removing = useRef<number | null>(null)
  const next = skipTo(i)
  const entry = placement && dayEntry(i, placement.day)
  const plans = plannedWork(i, placement)
  const keep = keepAction(i, useKeptLists())
  function back() {
    draft.discard()
    if (moveOnly) close()
    else show('actions')
  }
  useEffect(() => {
    if (panel === 'move') selector.current?.focus()
  }, [panel])
  useEffect(() => {
    const index = removing.current
    removing.current = null
    const list = planList.current
    if (!list || index === null) return
    if (document.activeElement !== document.body && !list.contains(document.activeElement)) return
    const buttons = list.querySelectorAll<HTMLButtonElement>('[data-remove-plan]')
    buttons[Math.min(index, buttons.length - 1)]?.focus()
  }, [panel, i])

  if (panel === 'move')
    return (
      <Dialog key="move" title="Move task" close={back} locked={busy}>
        <form
          className="stack"
          inert={busy}
          aria-busy={busy}
          onSubmit={(e) => {
            e.preventDefault()
            if (!draft.retryUnchanged() && target && target.name !== i.list) o.move(i, target.name, draft)
          }}
        >
          <b>{i.title}</b>
          <ListPicker
            label="Move to list"
            ref={selector}
            lists={catalog.lists}
            value={target?.id}
            onChange={set}
            disabled={busy}
          />
          <div className="actions">
            <button type="button" onClick={back}>
              Cancel
            </button>
            <button
              type="submit"
              className="primary"
              disabled={!draft.matches() && (!target || target.name === i.list)}
            >
              Move
            </button>
          </div>
        </form>
      </Dialog>
    )
  if (panel === 'plans')
    return (
      <Dialog key="plans" title="Planned work" close={close} onBack={back} dismissOnBackdrop>
        <div className="stack taskPlans" ref={planList}>
          <b>{i.title}</b>
          {plans.sort(planOrder).map((p, index) => (
            <div className="row wrap" key={p.id}>
              <button className="grow" disabled={busy} onClick={() => o.open(i, p)} title="Reschedule or defer">
                {dayLabel(p)} · {p.start === null ? 'Day list' : time(p.start)} <Pencil />
              </button>
              <button
                className="border"
                data-remove-plan
                disabled={busy}
                onKeyDown={(e) => {
                  if (e.repeat && e.key === 'Enter') e.preventDefault()
                }}
                onClick={() => {
                  removing.current = index
                  o.remove(i, p)
                }}
              >
                <CalendarMinus /> {p.start === null ? 'Remove from ' + dayLabel(p) : 'Unschedule'}
              </button>
            </div>
          ))}
          <small>Removing a plan keeps the task in {i.list}.</small>
        </div>
      </Dialog>
    )

  return (
    <Dialog key="actions" title={i.title} close={close} menu={{ anchor }}>
      <div className="taskActions" role="menu" aria-label="Task actions">
        <button
          role="menuitem"
          className={i.focus ? 'focused' : undefined}
          onClick={() => o.save({ ...i, focus: !i.focus }, i.focus ? 'Task unstarred' : 'Task starred')}
        >
          <Star fill={i.focus ? 'currentColor' : 'none'} />
          {i.focus ? 'Unstar task' : 'Star task'}
        </button>
        <button role="menuitem" onClick={() => o.open(i, placement, { showPlan: false })}>
          <Pencil />
          Edit task and tags
        </button>
        <button role="menuitem" onClick={() => o.checklist(i)}>
          <ListChecks /> {i.checklist.length ? 'Checklist' : 'Add checklist'}
          {i.checklist.length > 0 && <span className="stepCount">{progress(i.checklist)}</span>}
        </button>
        {!i.done && placement?.start != null && (
          <button role="menuitem" onClick={() => o.finish(i, placement)}>
            {placement.finished ? <Undo2 /> : <Check />}
            {placement.finished ? 'Reopen this session' : 'Finish this session'}
          </button>
        )}
        {!i.done && (placement?.start != null || (entry && isRoutine(entry))) && (
          <button role="menuitem" onClick={() => o.complete(i)}>
            <Check /> Complete task
          </button>
        )}
        {(planningDay !== undefined || (placement && isMissed(i, placement))) && (
          <button role="menuitem" onClick={() => o.reschedule({ i, p: placement, planningDay })}>
            <CalendarClock />
            Reschedule…
          </button>
        )}
        {planningDay !== undefined
          ? !dayBlockReason({ i, p: placement }, planningDay) && (
              <button role="menuitem" onClick={() => o.offer([{ i, p: placement }], planningDay)}>
                <Sun />
                {placement ? 'Move to ' : 'Add to '}
                {planningDay === today ? 'Today' : name(planningDay)}
              </button>
            )
          : !i.done &&
            !todaysEntry(i) && (
              <button role="menuitem" onClick={() => o.today(i)}>
                <Sun /> Add to Today {showKeys && <kbd aria-hidden="true">T</kbd>}
              </button>
            )}
        {!i.done && (
          <button role="menuitem" onClick={() => o.schedule(i, placement, planningDay)}>
            <CalendarClock /> {placement?.start != null && planningDay === undefined ? 'Add session' : 'Schedule'}
            {showKeys && (placement?.start == null || planningDay !== undefined) && (
              <kbd aria-hidden="true">S</kbd>
            )}
          </button>
        )}
        {placement?.start != null && entry && (
          <button role="menuitem" onClick={() => o.remove(i, entry)}>
            <CalendarMinus /> Remove from {dayLabel(entry)}
          </button>
        )}
        {next !== undefined && (
          <button role="menuitem" onClick={() => o.skip(i)}>
            <FastForward /> Skip to {next === today ? 'today' : datedLabel(next)}
          </button>
        )}
        {i.completions.length > 0 && (
          <button role="menuitem" onClick={() => o.history(i)}>
            <History /> Completion history ({i.completions.length})
          </button>
        )}
        {plans.length > 0 && (
          <button role="menuitem" onClick={() => show('plans')}>
            <CalendarDays /> Planned work ({plans.length}) <ChevronRight />
          </button>
        )}
        {placement && (
          <button role="menuitem" onClick={() => o.browse(i.list, '', i.id)}>
            <ListTodo /> Show in {i.list}
          </button>
        )}
        {order && (
          <>
            <button role="menuitem" disabled={busy || !order.top} onClick={order.top}>
              <ArrowUpToLine /> Move to top
            </button>
            <button role="menuitem" disabled={busy || !order.bottom} onClick={order.bottom}>
              <ArrowDownToLine /> Move to bottom
            </button>
          </>
        )}
        <button role="menuitem" onClick={() => show('move')}>
          <FolderInput /> Move to list {showKeys && <kbd aria-hidden="true">M</kbd>}
        </button>
        {keep && (
          <button role="menuitem" onClick={() => o.save(keep.next, keep.message)}>
            <ListX /> {keep.label}
          </button>
        )}
        <button role="menuitem" onClick={() => o.duplicate(i)}>
          <Copy /> Duplicate task
        </button>
        {canSelect && (
          <button role="menuitem" onClick={() => o.select(i)}>
            <CheckCheck /> Select tasks {showKeys && <kbd aria-hidden="true">X</kbd>}
          </button>
        )}
        <button role="menuitem" className="danger" onClick={() => o.deleteTask(i)}>
          <Trash2 /> Delete task
        </button>
      </div>
    </Dialog>
  )
}
