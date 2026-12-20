import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Item } from './calendar'
import type { Organize } from './organizer'

// Match the before/after edge sent to reorder_task, even in a filtered list.
export function markInsertion(source: Element, target: HTMLElement) {
  if (source === target) return
  const below = source.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING
  target.dataset.insert = below ? 'after' : 'before'
}

// Mouse drags still use native drag and drop, including moves to the sidebar.
export function startTaskDrag(e: ReactPointerEvent, rows: Item[], order: Organize['order']) {
  const grip = (e.target as Element).closest<HTMLElement>('.reorder')
  if (!grip || rows.length < 2) return
  const list = e.currentTarget
  const viewport = list.closest<HTMLElement>('.catalog')!
  const source = grip.closest<HTMLElement>('[data-task]')!
  const from = rows.findIndex((i) => i.id === source.dataset.task)
  if (from < 0) return

  e.preventDefault()
  grip.draggable = false
  grip.setPointerCapture(e.pointerId)
  const listeners = new AbortController()
  const { signal } = listeners
  let ghost: HTMLElement | undefined
  let target: HTMLElement | undefined
  let frame = 0

  function preview(x: number, y: number) {
    cancelAnimationFrame(frame)
    const bounds = viewport.getBoundingClientRect()
    const inside = y >= bounds.top && y < bounds.bottom && x >= bounds.left && x < bounds.right
    // Follow the finger vertically, keeping the first and last positions
    // available when edge scrolling reaches the padding around the rows.
    const area = list.getBoundingClientRect()
    const hitY = Math.max(area.top + 2, Math.min(y, area.bottom - 2))
    const next = inside
      ? document
          .elementsFromPoint(bounds.left + bounds.width / 2, hitY)
          .find(
            (row): row is HTMLElement =>
              row.parentElement === list && row !== source && row.hasAttribute('data-task'),
          )
      : undefined
    if (target !== next) {
      target?.removeAttribute('data-insert')
      target = next
      if (target) markInsertion(source, target)
    }
    if (!inside) return
    const speed = Math.max(0, y - bounds.bottom + 48) - Math.max(0, bounds.top + 48 - y)
    if (speed) {
      frame = requestAnimationFrame(() => {
        const top = viewport.scrollTop
        viewport.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) / 4)
        if (top !== viewport.scrollTop) preview(x, y)
      })
    }
  }

  function move(ev: PointerEvent) {
    if (ev.pointerId !== e.pointerId) return
    if (!ghost) {
      if (Math.abs(ev.clientY - e.clientY) < 6) return
      ghost = document.createElement('div')
      ghost.className = 'dragGhost taskDrag'
      ghost.textContent = rows[from].title
      document.body.append(ghost)
      source.classList.add('dragging')
    }
    ghost.style.left = Math.max(4, Math.min(innerWidth - 184, ev.clientX + 12)) + 'px'
    ghost.style.top = Math.max(4, ev.clientY - ghost.offsetHeight - 12) + 'px'
    preview(ev.clientX, ev.clientY)
  }

  const cancel = () => {
    if (signal.aborted) return
    listeners.abort()
    cancelAnimationFrame(frame)
    ghost?.remove()
    source.classList.remove('dragging')
    target?.removeAttribute('data-insert')
    grip.draggable = true
    if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId)
  }
  function finish(ev: PointerEvent) {
    if (ev.pointerId !== e.pointerId) return
    if (ghost && ev.type === 'pointerup') preview(ev.clientX, ev.clientY)
    cancel()
    if (ev.type !== 'pointerup' || !target || !source.isConnected) return
    const neighbor = rows.find((i) => i.id === target?.dataset.task)
    if (neighbor) order(rows, rows[from], neighbor)
  }
  // A fast touch drag can otherwise start a browser fling that consumes the next tap.
  grip.addEventListener(
    'touchmove',
    (ev) => {
      if (ev.cancelable) ev.preventDefault()
    },
    { passive: false, signal },
  )
  grip.addEventListener('pointermove', move, { signal })
  grip.addEventListener('pointerup', finish, { signal })
  grip.addEventListener('pointercancel', finish, { signal })
  grip.addEventListener('lostpointercapture', finish, { signal })
  window.addEventListener('blur', cancel, { signal })
  document.addEventListener('visibilitychange', cancel, { signal })
  window.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key === 'Escape') cancel()
    },
    { signal },
  )
  return cancel
}
