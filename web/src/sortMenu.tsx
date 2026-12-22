import { useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Check, X } from 'lucide-react'
import { Dialog, IconButton } from './app/ui'
import { directionLabel, sortInfo, sorts, type Sort } from './listSort'
import './sortMenu.css'

type Props = { sort?: Sort; change: (sort?: Sort) => void }

export function SortButton({ sort, change }: Props) {
  const [anchor, open] = useState<HTMLElement>()
  const close = () => open(undefined)
  const choices = [{ label: 'Manual order', next: undefined }, ...sorts.map((s) => ({ label: s.label, next: s }))]
  return (
    <>
      <IconButton
        label="Sort tasks"
        className={'icon sortButton' + (sort ? ' sorting' : '')}
        aria-haspopup="menu"
        onClick={(e) => open(e.currentTarget)}
      >
        <ArrowUpDown />
      </IconButton>
      {anchor && (
        <Dialog title="Sort tasks" close={close} menu={{ anchor }}>
          <div className="taskActions sortChoices" role="menu" aria-label="Sort tasks">
            {choices.map(({ label, next }) => {
              const current = sort?.by === next?.by
              return (
                <button
                  key={label}
                  role="menuitemradio"
                  aria-checked={current}
                  onClick={() => {
                    // Choosing the current sort again keeps its direction.
                    if (!current) change(next && { by: next.by, descending: next.descending })
                    close()
                  }}
                >
                  <Check aria-hidden="true" />
                  {label}
                </button>
              )
            })}
          </div>
        </Dialog>
      )}
    </>
  )
}

export function SortStatus({ sort, change }: { sort: Sort; change: Props['change'] }) {
  const { label } = sortInfo(sort)
  const direction = directionLabel(sort)
  return (
    <div className="row sortStatus">
      <button
        aria-label={'Sorted by ' + label.toLowerCase() + ' · ' + direction + ' · Reverse'}
        title="Reverse the sort"
        onClick={() => change({ ...sort, descending: !sort.descending })}
      >
        {sort.descending ? <ArrowDown /> : <ArrowUp />}
        {label} · {direction}
      </button>
      <IconButton label="Return to manual order" onClick={() => change(undefined)}>
        <X />
      </IconButton>
    </div>
  )
}
