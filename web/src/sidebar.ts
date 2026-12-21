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
  const backlogKey = 'planner-backlog-open:' + device
  const [backlogOpen, setBacklogOpen] = useState(() => readStorage(backlogKey) === 'true')
  function toggleBacklog() {
    setBacklogOpen(!backlogOpen)
    writeStorage(backlogKey, backlogOpen ? null : 'true')
  }
  const [viewport, setViewport] = useState(window.innerWidth)
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const wide = viewport > 1120
  const visible = (wide && pinned) || overlay
  const enabled = visible && !mobile
  // On wide screens the toolbar aligns to the sidebar, even when a drawer
  // opened in a narrower window is still visible. Keep its controls in view.
  const limit = wide ? Math.min(sidebar.max, viewport - 860) : sidebar.max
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
  return { frame, wide, visible, dragging, separator: enabled && separator, backlogOpen, toggleBacklog }
}
