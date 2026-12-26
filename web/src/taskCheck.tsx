import { CheckCircle2, Circle } from 'lucide-react'
import { IconButton } from './app/ui'
import { time, type Item, type Plan } from './calendar'
import { doneOn } from './deadlines'

// Completing a row can leave focus on its circle or move it to the next
// title. A held key should activate neither a second time.
export function preventRepeatedEnter(e: React.KeyboardEvent) {
  if (e.repeat && e.key === 'Enter') e.preventDefault()
}

// Each timed row has its own check even when it shares a Day routine.
export function rowDone(i: Item, p?: Plan) {
  return doneOn(i, p) || !!p?.finished
}

export function CheckTask({
  i,
  p,
  busy,
  check,
  block = false,
}: {
  i: Item
  p?: Plan
  busy: boolean
  check: () => void
  block?: boolean
}) {
  const done = rowDone(i, p)
  const action = done ? 'Reopen' : 'Complete'
  const timed = p?.start != null
  const sessionAction = doneOn(i, p) ? 'Reopen task' : done ? 'Reopen session' : 'Finish session'
  return (
    <IconButton
      label={timed ? sessionAction + ' · ' + i.title + ' · ' + time(p.start!) : action + ' ' + i.title}
      className={block ? 'icon sessionCheck' : 'icon doTask'}
      tabIndex={block ? -1 : undefined}
      aria-disabled={busy}
      style={busy ? { opacity: 0.55, cursor: 'wait' } : undefined}
      onKeyDown={preventRepeatedEnter}
      onClick={() => {
        if (!busy) check()
      }}
    >
      {done ? <CheckCircle2 /> : <Circle />}
    </IconButton>
  )
}
