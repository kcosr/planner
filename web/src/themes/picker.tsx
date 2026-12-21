import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { IconButton } from '../app/ui'
import { presets } from './presets'
import type { Scheme, Theme } from './tokens'

const swatches = ['paper', 'nav-bg', 'ink', 'accent', 'session-bg', 'event-bg'] as const
// Two rows, two columns in view. Touch scrolling can advance one column at a time.
const visible = 4
const lastColumn = Math.ceil(presets.length / 2) - 2

export function PresetPicker({
  selected,
  scheme,
  choose,
}: {
  selected: Theme
  scheme: Scheme
  choose: (id: string) => void
}) {
  const rail = useRef<HTMLDivElement>(null)
  const [first, setFirst] = useState(0)
  const base = presets.findIndex((t) => t.id === selected.base)
  const [cursor, setCursor] = useState(base)
  const tabStop = cursor >= first && cursor < first + visible ? cursor : first

  function scrollTo(index: number) {
    const el = rail.current!
    const card = el.children[Math.max(0, Math.min(index, lastColumn * 2))] as HTMLElement
    el.scrollLeft = card.offsetLeft
  }

  useLayoutEffect(() => {
    setCursor(base)
    const el = rail.current!
    // The dialog opens after mounting. Also reveal the active theme after Undo
    // or a selection from another device, without scrolling the dialog vertically.
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth) return
      const card = el.children[base] as HTMLElement
      if (
        card.offsetLeft < el.scrollLeft - 1 ||
        card.offsetLeft + card.offsetWidth > el.scrollLeft + el.clientWidth + 1
      )
        scrollTo(base - (base % visible))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [base])

  function navigate(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.altKey || e.metaKey || e.ctrlKey) return
    const targets: Record<string, number> = {
      ArrowLeft: index - 2,
      ArrowRight: index + 2,
      ArrowUp: index - (index % 2),
      ArrowDown: index + 1 - (index % 2),
      Home: 0,
      End: presets.length - 1,
    }
    if (!Object.hasOwn(targets, e.key)) return
    e.preventDefault()
    const next = rail.current!.children[targets[e.key]] as HTMLButtonElement | undefined
    next?.focus()
  }

  return (
    <section className="stack compact">
      <div className="row presetNav">
        <h3 className="grow">Built-in themes</h3>
        <small aria-live="polite">
          {first + 1}–{Math.min(first + visible, presets.length)} of {presets.length}
        </small>
        <IconButton label="Previous themes" disabled={first === 0} onClick={() => scrollTo(first - visible)}>
          <ChevronLeft />
        </IconButton>
        <IconButton
          label="Next themes"
          disabled={first + visible >= presets.length}
          onClick={() => scrollTo(first + visible)}
        >
          <ChevronRight />
        </IconButton>
      </div>
      <div
        ref={rail}
        role="group"
        aria-label="Built-in themes"
        className="presetCards"
        onScroll={({ currentTarget: el }) => {
          const distance = el.scrollWidth - el.clientWidth
          if (distance > 0) {
            const fraction = Math.max(0, Math.min(el.scrollLeft / distance, 1))
            setFirst(Math.round(fraction * lastColumn) * 2)
          }
        }}
      >
        {presets.map((t, index) => (
          <button
            key={t.id}
            tabIndex={index === tabStop ? 0 : -1}
            aria-pressed={selected.id === t.id}
            onFocus={() => setCursor(index)}
            onKeyDown={(e) => navigate(e, index)}
            onClick={() => choose(t.id)}
          >
            <span className="themePreview" aria-hidden>
              {swatches.map((key) => (
                <i key={key} style={{ backgroundColor: t.colors[scheme][key] }} />
              ))}
            </span>
            <span className="themeName">
              {t.name}
              {selected.id === t.id && <Check />}
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}
