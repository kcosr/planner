import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  CalendarDays,
  CalendarMinus,
  ChevronRight,
  FolderInput,
  ListTodo,
  Pencil,
  Sun,
  Trash2,
} from 'lucide-react'
import { Dialog } from './app/ui'
import { name, planOrder, time, today, upcoming, type Item, type Plan } from './calendar'
import { todaysEntry, type Organize } from './organizer'
import { usePreferences } from './preferences'

export type MenuContext = {
  anchor?: HTMLElement
  rows?: Item[]
  placement?: Plan
  moveOnly?: boolean
}

function dayLabel(p: Plan) {
  return p.day === today ? 'Today' : name(p.day)
}

export function TaskActions({
  o,
  i,
  close,
  rows,
  placement,
  anchor,
  moveOnly,
}: MenuContext & { o: Organize; i: Item; close: () => void }) {
  const [panel, show] = useState<'actions' | 'move' | 'plans'>(moveOnly ? 'move' : 'actions')
  const [to, set] = useState(i.list)
  const showKeys = usePreferences().device === 'desktop'
  const selector = useRef<HTMLSelectElement>(null)
  const index = rows?.indexOf(i) ?? -1
  const entry = placement && i.plans.find((p) => p.start === null && p.day === placement.day)
  const back = () => (moveOnly ? close() : show('actions'))
  useEffect(() => {
    if (panel === 'move') selector.current?.focus()
  }, [panel])

  if (panel === 'move')
    return (
      <Dialog key="move" title="Move task" close={back}>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (to !== i.list) o.move(i, to)
          }}
        >
          <b>{i.title}</b>
          <label>
            Move to list
            <select ref={selector} value={to} onChange={(e) => set(e.target.value)}>
              {o.lists.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </label>
          <div className="actions">
            <button type="button" onClick={back}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={to === i.list}>
              Move
            </button>
          </div>
        </form>
      </Dialog>
    )
  if (panel === 'plans')
    return (
      <Dialog key="plans" title="Planned work" close={back}>
        <div className="stack taskPlans">
          <b>{i.title}</b>
          {i.plans
            .map(upcoming)
            .sort(planOrder)
            .map((p) => (
              <div className="row wrap" key={p.id}>
                <button className="grow" onClick={() => o.open(i, p)} title="Reschedule or defer">
                  {dayLabel(p)} · {p.start === null ? 'Day list' : time(p.start)} <Pencil />
                </button>
                <button className="border" onClick={() => o.remove(i, p)}>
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
        <button role="menuitem" onClick={() => o.open(i, placement)}>
          <Pencil />
          Edit task and tags
        </button>
        {!i.done && !todaysEntry(i) && (
          <button role="menuitem" onClick={() => o.today(i)}>
            <Sun /> Add to Today {showKeys && <kbd aria-hidden="true">T</kbd>}
          </button>
        )}
        {!i.done && (
          <button role="menuitem" onClick={() => o.schedule(i, placement)}>
            <CalendarClock /> {placement?.start != null ? 'Add session' : 'Schedule'}
            {showKeys && placement?.start == null && <kbd aria-hidden="true">S</kbd>}
          </button>
        )}
        {placement?.start != null && entry && (
          <button role="menuitem" onClick={() => o.remove(i, entry)}>
            <CalendarMinus /> Remove from {dayLabel(entry)}
          </button>
        )}
        {i.plans.length > 0 && (
          <button role="menuitem" onClick={() => show('plans')}>
            <CalendarDays /> Planned work ({i.plans.length}) <ChevronRight />
          </button>
        )}
        {placement && (
          <button role="menuitem" onClick={() => o.browse(i.list, '', i.id)}>
            <ListTodo /> Show in {i.list}
          </button>
        )}
        <button role="menuitem" onClick={() => show('move')}>
          <FolderInput /> Move to list {showKeys && <kbd aria-hidden="true">M</kbd>}
        </button>
        {rows && rows.length > 1 && index >= 0 && (
          <>
            <button role="menuitem" disabled={index === 0} onClick={() => o.order(rows, i, rows[index - 1])}>
              <ArrowUp /> Move up
            </button>
            <button
              role="menuitem"
              disabled={index === rows.length - 1}
              onClick={() => o.order(rows, i, rows[index + 1])}
            >
              <ArrowDown /> Move down
            </button>
          </>
        )}
        <button role="menuitem" className="danger" onClick={() => o.deleteTask(i)}>
          <Trash2 /> Delete task
        </button>
      </div>
    </Dialog>
  )
}
