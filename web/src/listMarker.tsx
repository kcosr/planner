import { createContext, useContext, useId } from 'react'
import { useThemeColors } from './themes'
import { validColor } from './themes/presets'
import type { Color } from './themes/tokens'

export const ListColors = createContext<ReadonlyMap<string, string>>(new Map())

function marker(list: string): Color {
  const index = Array.from(list).reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 7, 0)
  return ('marker-' + index) as Color
}

export function ListDot({ list }: { list: string }) {
  const color = useContext(ListColors).get(list)
  return <i className="dot" aria-hidden style={{ backgroundColor: color || 'var(--' + marker(list) + ')' }} />
}

export function Origin({ list }: { list: string }) {
  return (
    <span className="source">
      <ListDot list={list} />
      {list}
    </span>
  )
}

export function ListColorPicker({
  name,
  color,
  change,
}: {
  name: string
  color: string
  change: (value: string) => void
}) {
  const id = useId()
  const automatic = useThemeColors()[marker(name)]
  const invalid = !!color && !validColor(color)
  return (
    <div className="stack compact">
      <label htmlFor={id}>List color</label>
      <div className="row listColor">
        <input
          id={id}
          type="color"
          value={color && !invalid ? color : automatic}
          onChange={(e) => change(e.target.value)}
        />
        <input
          className="grow"
          aria-label="Hex color"
          aria-invalid={invalid}
          placeholder={automatic}
          value={color}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => change(e.target.value.trim().toLowerCase())}
        />
        <button type="button" className="border" aria-pressed={!color} onClick={() => change('')}>
          Automatic
        </button>
      </div>
      {invalid && <small role="alert">Use a six-digit color such as #267b92.</small>}
    </div>
  )
}
