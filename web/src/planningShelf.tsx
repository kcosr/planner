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
import { CheckTask } from './taskCheck'
import { Estimate, RowTitle, Source, TaskTags, type Organize } from './organizer'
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
  reveal?: Section['kind']
  shortcuts: Shortcuts
  review: () => void
  preview: (i: Item, p: Plan | undefined, day: number, start: number | null) => string
  drop: (entry: Entry, day: number, start: number | null, before?: string) => void
  check: (i: Item, day: number) => void
}

export function PlanningShelf({ sections, ...props }: PlanningProps & { sections: Section[] }) {
  // Menu, keyboard and footer actions can remove a row or the entire panel.
  // Leave focus alone if the user, or a newly opened dialog, has taken it.
  const recover = useRef<{ target: HTMLElement; restore: () => void } | null>(null)
  useLayoutEffect(() => () => {
    const restore = recover.current
    if (restore) queueMicrotask(restore.restore)
  })
  function remember(target: HTMLElement, shelf: HTMLElement) {
    const section = target.closest<HTMLElement>('.planningSection')
    if (!section) return
    const row = target.closest<HTMLElement>('.planningRow')
    const index = row ? Array.from(section.querySelectorAll('.planningRow')).indexOf(row) : -1
    const position = Array.from(shelf.children).indexOf(section)
    const date = shelf
      .closest('.dayPage, .planner')
      ?.querySelector<HTMLElement>('.dayStepper h1 button, .todayBtn')
    recover.current = {
      target,
      restore: () => {
        if (
          target.isConnected ||
          document.activeElement !== document.body ||
          document.querySelector('dialog[open]')
        )
          return
        recover.current = null
        const titles = section.isConnected && index >= 0 ? section.querySelectorAll<HTMLElement>('.listTitle') : []
        const next = shelf.children[Math.min(position, shelf.children.length - 1)]
        const toggle = next?.querySelector<HTMLElement>('.planningToggle')
        const fallback = titles[Math.min(index, titles.length - 1)] ?? toggle
        const destination = fallback?.isConnected ? fallback : date
        destination?.focus({ preventScroll: true })
      },
    }
  }
  if (!sections.length) return null
  return (
    <div
      className="planningShelf"
      onClickCapture={(e) => {
        const action = (e.target as Element).closest<HTMLElement>(
          '.doTask, .planningFooter button, .rowTools button',
        )
        if (action) remember(action, e.currentTarget)
      }}
      onKeyDownCapture={(e) => {
        const target = e.target as HTMLElement
        if (
          !e.repeat &&
          target.matches('.listTitle') &&
          [' ', 'enter', 's', 't', '.', 'contextmenu', 'f10'].includes(e.key.toLowerCase())
        )
          remember(target, e.currentTarget)
      }}
      onFocusCapture={(e) => {
        // Confirming a move can return focus to its trigger before the
        // save finishes. Only a different control cancels recovery.
        if (recover.current?.target !== e.target) recover.current = null
      }}
      onBlurCapture={(e) => {
        if (e.relatedTarget || props.shortcuts.busy) return
        const target = e.target
        queueMicrotask(() => {
          if (
            recover.current?.target === target &&
            target.isConnected &&
            !target.matches(':disabled') &&
            document.activeElement === document.body
          )
            recover.current = null
        })
      }}
    >
      {sections.map((section) => (
        <PlanningSection {...props} {...section} single={sections.length === 1} key={section.kind} />
      ))}
    </div>
  )
}

function PlanningSection(props: PlanningProps & Section & { single: boolean }) {
  const { o, date, device, week, rows, kind, shortcuts, review } = props
  const key = 'planner-expanded:' + device + ':' + kind
  const [expanded, setExpanded] = useState(() =>
    week ? props.single : props.reveal === kind || readStorage(key) === 'true',
  )
  const id = useId()
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (props.reveal === kind) section.current?.scrollIntoView({ block: 'start' })
  }, [props.reveal, kind])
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
  const eligible = date < today ? [] : rows.filter((row) => !row.checkedRoutine)
  const text =
    (moving ? 'Move' : 'Add') +
    (eligible.length > 1 ? ' all' : '') +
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
            {eligible.length > 0 && (
              <div className="planningFooter">
                <button disabled={shortcuts.busy} onClick={() => o.offer(eligible, date)}>
                  {moving ? <ArrowDown /> : <Plus />}
                  {text}
                </button>
                {date === today && (
                  <IconButton label="Plan multiple tasks" onClick={review} disabled={shortcuts.busy}>
                    <ListChecks />
                  </IconButton>
                )}
              </div>
            )}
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
  const menu = (anchor: HTMLElement) => o.more(i, { placement: p, anchor, planningDay: Math.max(date, today) })
  const complete = () => check(i, date)
  return (
    <div
      className="planningRow"
      data-owner={i.id}
      data-placement={p?.id}
      data-planning-day={date}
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
        {!entry.checkedRoutine && date >= today && (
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
        )}
        <CheckTask busy={o.group.busy} i={i} check={complete} />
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
              else if (key === 's') o.schedule(i, p, Math.max(date, today))
              else menu(e.currentTarget)
            }}
          />
        </LinkedTitle>
        <div className="itemMeta">
          <ChecklistLink i={i} open={() => o.checklist(i)} />
          {showSource && <Source o={o} i={i} />}
          {settings.showTags && i.tags.length > 0 && <TaskTags o={o} i={i} />}
          {settings.showEstimates && <Estimate i={i} />}
          {p && (
            <small className="missedDate">
              {dateLabel(p.day)}
              {p.start !== null && ' · ' + range(p.start, p.minutes, p.day)}
            </small>
          )}
          {entry.checkedRoutine && <small>Day entry complete</small>}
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
