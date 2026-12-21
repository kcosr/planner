import { useEffect, useRef, useState } from 'react'
import { readStorage, usePaneResize, writeStorage } from './workbench'

const sidebar = {
  label: 'Resize sidebar',
  controls: 'library',
  className: 'sidebarGrip',
  cssVar: '--nav',
  min: 224,
  max: 480,
  grow: 1,
} as const
const standard = 242

export function useSidebar(device: string, pinned: boolean, overlay: boolean, mobile: boolean) {
  const frame = useRef<HTMLDivElement>(null)
  const key = 'planner-sidebar-width:' + device
  const [preferred, setPreferred] = useState(() => {
    const value = Number(readStorage(key))
    return Number.isInteger(value) && value >= sidebar.min && value <= sidebar.max ? value : standard
  })
  const [viewport, setViewport] = useState(window.innerWidth)
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const wide = viewport > 1120
  const visible = (wide && pinned) || overlay
  const enabled = visible && !mobile
  // Fit the current window without shrinking the preference for larger windows.
  const limit = overlay ? sidebar.max : Math.max(standard, Math.min(sidebar.max, viewport - 860))
  function save(width: number) {
    setPreferred(width)
    writeStorage(key, width === standard ? null : String(width))
  }
  const { separator, dragging } = usePaneResize(sidebar, frame, {
    enabled,
    preferred,
    width: enabled ? Math.min(preferred, limit) : standard,
    limit,
    save,
    reset: () => save(standard),
  })
  return { frame, wide, visible, dragging, separator: enabled && separator }
}
