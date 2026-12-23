import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  AlarmClock,
  ArrowDown,
  ListChecks,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Flag,
  GripVertical,
  Plus,
  TriangleAlert,
} from 'lucide-react'
import { IconButton } from './app/ui'
import { ChecklistLink } from './checklistField'
import { dateLabel, name, range, today, type Entry, type Item, type Plan } from './calendar'
import { LinkedTitle } from './itemLink'
import { CheckTask, RowTitle, Source, TaskTags, type Organize } from './organizer'
import { dueLabel, type Group, type Section } from './planning'
import { usePreferences } from './preferences'
import { DueDate } from './recurrence'
import { OlderPlans, type Shortcuts } from './reschedule'
import { useRows } from './rows'
import { dragPlanning } from './schedule'
import { readStorage, writeStorage } from './workbench'
import './planningShelf.css'

type PlanningProps = {
  o: Organize
  date: number
  device: string
  showSource: boolean
  week: boolean
  shortcuts: Shortcuts
  review: () => void
  preview: (i: Item, p: Plan | undefined, day: number, start: number | null) => string
  drop: (entry: Entry, day: number, start: number | null, before?: string) => void
  check: (i: Item, day: number) => void
}

export function PlanningShelf({ sections, ...props }: PlanningProps & { sections: Section[] }) {
  if (!sections.length) return null
  return (
    <div className="planningShelf">
      {sections.map((section) => (
        <PlanningSection {...props} {...section} single={sections.length === 1} key={section.kind} />
      ))}
    </div>
  )
}

function PlanningSection(props: PlanningProps & Section & { single: boolean }) {
  const { o, date, device, week, rows, kind, shortcuts, review } = props
  const key = 'planner-expanded:' + device + ':' + kind
  const [expanded, setExpanded] = useState(() => (week ? props.single : readStorage(key) === 'true'))
  const id = useId()
  const section = useRef<HTMLElement>(null)
  const opening = useRef(false)
  useLayoutEffect(() => {
    if (!opening.current || !expanded) return
    opening.current = false
    // Keep Calendar’s bounded panel on the opened rows, leaving Day and
    // the time grid at their existing scroll positions.
    const node = section.current
    const panel = node?.closest<HTMLElement>('.planner > .planningShelf, .weekPlanning')
    if (node && panel) {
      const offset = node.getBoundingClientRect().top - panel.getBoundingClientRect().top
      const overflow = offset + node.offsetHeight - panel.clientHeight
      panel.scrollTop += Math.min(offset, Math.max(0, overflow))
    }
  }, [expanded])
  const list = useRows('.planningRow', '.listTitle')
  const label = kind === 'overdue' ? 'Overdue' : kind === 'missed' ? 'Missed' : dueLabel(date)
  const Symbol = kind === 'overdue' ? TriangleAlert : kind === 'missed' ? AlarmClock : Flag
  const moving = kind === 'missed'
  const text =
    (moving ? 'Move' : 'Add') +
    (rows.length > 1 ? ' all' : '') +
    ' to ' +
    (date === today ? 'today' : date === today + 1 ? 'tomorrow' : name(date))
  return (
    <section ref={section} className={'planningSection ' + kind}>
      <button
        className="planningToggle"
        aria-expanded={expanded}
        aria-controls={id}
        aria-label={label + ' (' + rows.length + ')'}
        onClick={() => {
          if (!week) writeStorage(key, expanded ? null : 'true')
          opening.current = !expanded
          setExpanded(!expanded)
        }}
      >
        {expanded ? <ChevronDown /> : <ChevronRight />}
        <Symbol className="planningIcon" />
        {label}
        <span className="count">{rows.length}</span>
      </button>
      <div id={id} hidden={!expanded}>
        {expanded && (
          <>
            <div {...list}>
              {rows.map((row) => (
                <PlanningRow key={row.i.id} {...props} entry={row} />
              ))}
            </div>
            <div className="planningFooter">
              <button disabled={shortcuts.busy} onClick={() => o.offer(rows, date)}>
                {moving ? <ArrowDown /> : <Plus />}
                {text}
              </button>
              {date === today && (
                <IconButton label="Plan multiple tasks" onClick={review} disabled={shortcuts.busy}>
                  <ListChecks />
                </IconButton>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  )
}

function PlanningRow({
  o,
  entry,
  date,
  showSource,
  drop,
  preview,
  shortcuts,
  check,
}: PlanningProps & { entry: Group }) {
  const { i, p, older } = entry
  const { settings } = usePreferences()
  const menu = (anchor: HTMLElement) => o.more(i, { placement: p, anchor, planningDay: date })
  const complete = () => check(i, date)
  return (
    <div
      className="planningRow"
      role="group"
      aria-label={i.title}
      onContextMenu={(e) => {
        if ((e.target as Element).closest('a')) return
        e.preventDefault()
        if (!(e.target as Element).closest('.planningGrip') && !document.body.classList.contains('moving'))
          menu(e.currentTarget)
      }}
    >
      <div className="taskInfo">
        <span
          className="planningGrip reorder handleGrip"
          title="Drag to plan this task"
          onPointerDown={(e) =>
            !shortcuts.busy &&
            dragPlanning(
              e,
              entry,
              (day, start, before) => drop(entry, day, start, before),
              (day, start) => preview(i, p, day, start),
            )
          }
        >
          <GripVertical />
        </span>
        <CheckTask o={o} i={i} check={complete} />
      </div>
      <div className="agendaSummary">
        <LinkedTitle item={i}>
          <RowTitle
            o={o}
            i={i}
            placement={p}
            planning
            onKeyDown={(e) => {
              if (e.altKey || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return
              const key = e.key.toLowerCase()
              if (
                ![' ', 'contextmenu'].includes(key) &&
                !(settings.singleKeys && ['.', 't', 's'].includes(key)) &&
                !(e.shiftKey && key === 'f10')
              )
                return
              e.preventDefault()
              if (e.repeat || shortcuts.busy) return
              if (key === ' ') complete()
              else if (key === 't') o.offer([entry], today)
              else if (key === 's') o.schedule(i, p, date)
              else menu(e.currentTarget)
            }}
          />
        </LinkedTitle>
        <div className="itemMeta">
          <ChecklistLink i={i} open={() => o.checklist(i)} />
          {showSource && <Source o={o} i={i} />}
          {settings.showTags && i.tags.length > 0 && <TaskTags o={o} i={i} />}
          {p && (
            <small className="missedDate">
              {dateLabel(p.day)}
              {p.start !== null && ' · ' + range(p.start, p.minutes, p.day)}
            </small>
          )}
          {(p || (date === today && i.due !== null && i.due < date)) && <DueDate i={i} date={date} />}
          {older.length > 0 && <OlderPlans i={i} older={older} actions={shortcuts} />}
        </div>
      </div>
      <div className="rowTools">
        <IconButton label={'Actions for ' + i.title} aria-haspopup="menu" onClick={(e) => menu(e.currentTarget)}>
          <Ellipsis />
        </IconButton>
      </div>
    </div>
  )
}
