import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useId,
  type ReactNode,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type Ref,
  type RefCallback,
} from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function IconButton({
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className="icon" aria-label={label} title={label} {...props}>
      {children}
    </button>
  )
}

const DialogStatus = createContext<RefCallback<HTMLDivElement> | null>(null)

const ActiveDialog = createContext<HTMLDialogElement | null>(null)

/** Keep controls inside the active modal, where the page behind it is inert. */
export function DialogNotice({ children, header }: { children: ReactNode; header?: boolean }) {
  const dialog = useContext(ActiveDialog)
  const target = header ? dialog?.querySelector(':scope > header') : dialog
  return target && children ? createPortal(children, target) : children
}

export function ShellLayout({
  ref,
  children,
  toast,
  message,
}: {
  ref: Ref<HTMLDivElement>
  children: ReactNode
  toast: string
  message: (text: string) => void
}) {
  // A new dialog starts with an empty live region. Subsequent notices go
  // inside the active dialog because showModal makes the page inert.
  const [regions, setRegions] = useState<HTMLDivElement[]>([])
  const register = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      // A field picker stays within the current action. Keep its notices
      // reachable while the form underneath is inert.
      if (!node.closest('.pickerDialog')) message('')
      setRegions((current) => [...current, node])
      return () => setRegions((current) => current.filter((region) => region !== node))
    },
    [message],
  )
  const active = regions.at(-1)
  const notice = toast && <Toast text={toast} message={message} />
  return (
    <DialogStatus.Provider value={register}>
      <div className="app" ref={ref}>
        <ActiveDialog.Provider value={active?.closest('dialog') ?? null}>{children}</ActiveDialog.Provider>
        <div role="status" className="toast-region">
          {active ? createPortal(notice, active) : notice}
        </div>
      </div>
    </DialogStatus.Provider>
  )
}

function Toast({ text, message }: { text: string; message: (text: string) => void }) {
  const previous = useRef<HTMLElement | null>(null)
  const [focused, focus] = useState(false)
  const [hovered, hover] = useState(false)
  useEffect(() => {
    if (focused || hovered) return
    const timer = setTimeout(() => message(''), 3800)
    return () => clearTimeout(timer)
  }, [text, message, focused, hovered])
  return (
    <button
      type="button"
      className="toast"
      title="Dismiss notification"
      onClick={(e) => {
        if (e.currentTarget === document.activeElement) {
          const target = previous.current?.isConnected ? previous.current : e.currentTarget.closest('dialog')
          target?.focus({ preventScroll: true })
        }
        message('')
      }}
      onFocus={(e) => {
        previous.current = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null
        focus(true)
      }}
      onBlur={() => focus(false)}
      onPointerEnter={() => hover(true)}
      onPointerLeave={() => hover(false)}
    >
      {text}
      <X />
    </button>
  )
}

// Native dialog backdrops target the dialog itself, just like its padding.
function onBackdrop(e: MouseEvent<HTMLDialogElement>) {
  if (e.target !== e.currentTarget) return false
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom
}

export function Dialog({
  title,
  close,
  onBack = close,
  children,
  large,
  locked,
  menu,
  picker,
  headerAction,
  dismissOnBackdrop,
}: {
  title: string
  close: () => void
  onBack?: () => void
  children: ReactNode
  large?: boolean
  locked?: boolean
  menu?: { anchor?: HTMLElement }
  picker?: boolean
  headerAction?: ReactNode
  dismissOnBackdrop?: boolean
}) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const pressedOutside = useRef(false)
  const register = useContext(DialogStatus)
  useEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  const anchor = menu?.anchor
  const isMenu = !!menu
  useEffect(() => {
    if (!isMenu) return
    const dialog = ref.current!
    dialog.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
    if (!anchor?.isConnected) return
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const h = dialog.offsetHeight
      const below = innerHeight - rect.bottom
      const top = below >= h + 12 || below >= rect.top ? rect.bottom + 4 : rect.top - h - 4
      dialog.style.margin = '0'
      dialog.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px'
      dialog.style.left = Math.max(8, Math.min(rect.right, innerWidth - 8) - dialog.offsetWidth) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(dialog)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [anchor, isMenu])
  return (
    <dialog
      className={picker ? 'pickerDialog' : menu ? 'actionMenu' : large ? 'large' : ''}
      ref={ref}
      aria-labelledby={id}
      onPointerDown={(e) => {
        pressedOutside.current =
          !!(menu || dismissOnBackdrop) && !locked && e.button === 0 && e.isPrimary && onBackdrop(e)
      }}
      onPointerCancel={() => {
        pressedOutside.current = false
      }}
      onClick={(e) => {
        const outside = pressedOutside.current
        pressedOutside.current = false
        if (outside && !locked && onBackdrop(e)) close()
      }}
      onKeyDown={(e) => {
        // Events from the portaled picker also bubble through its form.
        if (picker) {
          e.stopPropagation()
          // The window shortcut handler won't receive this event.
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') e.preventDefault()
        }
        const target = e.target
        if (e.defaultPrevented || e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          // Let a search field clear itself first. Otherwise handle Escape here,
          // before the browser can force a close on a later press.
          if (target instanceof HTMLInputElement && target.type === 'search' && target.value) return
          e.preventDefault()
          if (!locked && !e.repeat) onBack()
          return
        }
        if (!(target instanceof HTMLButtonElement) || e.altKey || e.ctrlKey || e.metaKey) return
        if (
          !e.currentTarget.querySelector('.options, [role="menu"], .seriesPrompt') ||
          !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)
        )
          return
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>(
            menu ? '[role^="menuitem"]:not(:disabled)' : 'button:not(:disabled)',
          ),
        ).filter((b) => !b.closest('.toast-region, .plannerFault, .displayRequest') && b.getClientRects().length)
        const index = buttons.indexOf(target)
        if (index < 0) return
        e.preventDefault()
        const to =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        buttons[to].focus()
      }}
      onCancel={(e) => {
        // React also passes on the cancel of a menu or dialog opened from here.
        if (e.target !== e.currentTarget || !e.cancelable) return
        e.preventDefault()
        if (!locked) onBack()
      }}
      onClose={(e) => {
        // A native close request can be noncancelable. Restore the still-mounted
        // dialog before asking to go back, so a confirmation opens above it.
        const dialog = e.currentTarget
        if (e.target !== dialog || !dialog.isConnected || dialog.open) return
        dialog.showModal()
        if (!locked) onBack()
      }}
    >
      <header className="row">
        <h2 className="grow" id={id}>
          {title}
        </h2>
        {headerAction}
        <IconButton label="Close dialog" disabled={locked} onClick={close}>
          <X />
        </IconButton>
      </header>
      {children}
      {register && <div ref={register} role="status" className="toast-region" />}
    </dialog>
  )
}

/** Confirmation remains in the same dialog stack as edit forms on Android. */
export function Confirm({
  title,
  body,
  action,
  onAccept,
  close,
  locked,
}: {
  title: string
  body: ReactNode
  action: string
  onAccept: () => void
  close: () => void
  locked?: boolean
}) {
  return (
    <Dialog title={title} close={close} locked={locked}>
      <div className="stack">
        <div>{body}</div>
        <div className="actions">
          <button type="button" disabled={locked} onClick={close}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={locked} onClick={onAccept}>
            {action}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
