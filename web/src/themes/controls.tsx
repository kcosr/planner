import { useState, type KeyboardEvent } from 'react'
import { RotateCcw } from 'lucide-react'
import { IconButton } from '../app/ui'
import { validColor } from './presets'
import { fonts, layout, palette, roles, type Color, type Font, type Role, type Scheme, type Theme } from './tokens'
import { sizes } from './presets'

type Editor = { theme: Theme; base: Theme; change: (theme: Theme, preview?: boolean) => void; finish: () => void }

// Invalid values stay local to their field and can be corrected or discarded.
export function TextSetting({
  label,
  value,
  check,
  commit,
  hex = false,
}: {
  label: string
  value: string
  check: (s: string) => string
  commit: (s: string) => void
  hex?: boolean
}) {
  const [text, edit] = useState<string>()
  const [issue, report] = useState('')
  function accept() {
    if (text === undefined) return
    const problem = check(text.trim())
    report(problem)
    if (!problem) {
      commit(text.trim())
      edit(undefined)
    }
  }
  function key(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault()
      accept()
    }
  }
  return (
    <>
      <input
        aria-label={label}
        type="text"
        className={hex ? 'hexValue' : ''}
        aria-invalid={!!issue}
        value={text ?? value}
        onChange={(event) => {
          edit(event.target.value)
          report('')
        }}
        onBlur={accept}
        onKeyDown={key}
      />
      {issue && (
        <small role="alert" className="danger">
          {issue}
        </small>
      )}
    </>
  )
}

// Native change fires at the end of a drag. React's range onChange fires on each
// step, which would produce a write and an Undo entry for every pixel.
function release(finish: () => void) {
  return (field: HTMLInputElement | null) => {
    if (!field) return
    field.addEventListener('change', finish)
    return () => field.removeEventListener('change', finish)
  }
}
function Reset({ label, disabled, reset }: { label: string; disabled: boolean; reset: () => void }) {
  return (
    <IconButton label={'Reset ' + label} disabled={disabled} onClick={reset}>
      <RotateCcw />
    </IconButton>
  )
}
type SliderProps = {
  label: string
  min: number
  max: number
  step?: number
  suffix?: string
  value: number
  initial: number
  change: (next: number, preview?: boolean) => void
  finish: () => void
}
function Slider({ label, min, max, step = 1, suffix = '', value, initial, change, finish }: SliderProps) {
  return (
    <div className="themeSlider">
      <label>
        {label}
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          ref={release(finish)}
          onChange={(e) => change(e.target.valueAsNumber, true)}
          onBlur={finish}
          onKeyUp={finish}
          onPointerUp={finish}
          onPointerCancel={finish}
        />
      </label>
      <output>
        {value}
        {suffix}
      </output>
      <Reset label={label} disabled={value === initial} reset={() => change(initial)} />
    </div>
  )
}
export function Layout(editor: Editor) {
  const { theme, base, change, finish } = editor
  return (
    <section className="themeRows">
      {layout.map(([key, label, min, max]) => (
        <Slider
          key={key}
          label={label}
          min={min}
          max={max}
          suffix=" px"
          value={theme.layout[key]}
          initial={base.layout[key]}
          finish={finish}
          change={(value, live) => change({ ...theme, layout: { ...theme.layout, [key]: value } }, live)}
        />
      ))}
      <button className="border" onClick={() => change({ ...theme, layout: base.layout })}>
        Reset layout
      </button>
    </section>
  )
}

export function Fonts(editor: Editor) {
  const { theme, base, finish, change } = editor
  const [role, pick] = useState<Role>('task')
  const style = theme.text[role],
    initial = base.text[role]
  const update = (patch: Partial<typeof style>, live?: boolean) =>
    change({ ...theme, text: { ...theme.text, [role]: { ...style, ...patch } } }, live)
  return (
    <section className="themeRows">
      <label>
        Text style
        <select value={role} onChange={(e) => pick(e.target.value as Role)}>
          {Object.entries(roles).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <div className="themeFace row">
        <label className="grow">
          Font family
          <select value={style.font} onChange={(e) => update({ font: e.target.value as Font })}>
            {Object.keys(fonts).map((font) => (
              <option key={font}>{font}</option>
            ))}
          </select>
        </label>
        <Reset
          label="Font family"
          disabled={style.font === initial.font}
          reset={() => update({ font: initial.font })}
        />
      </div>
      <span
        className="faceSample"
        style={{
          fontFamily: fonts[style.font],
          fontSize: style.size,
          fontWeight: style.weight,
          lineHeight: style.height,
        }}
      >
        Launch brief
        <br />
        Thursday · 10:30 AM
      </span>
      <Slider
        label="Font size"
        min={sizes[role][0]}
        max={sizes[role][1]}
        step={0.5}
        value={style.size}
        initial={initial.size}
        suffix=" px"
        finish={finish}
        change={(size, live) => update({ size }, live)}
      />
      <Slider
        label="Font weight"
        min={300}
        max={800}
        step={50}
        value={style.weight}
        initial={initial.weight}
        finish={finish}
        change={(weight, live) => update({ weight }, live)}
      />
      <Slider
        label="Line height"
        min={1}
        max={2}
        step={0.05}
        value={style.height}
        initial={initial.height}
        finish={finish}
        change={(height, live) => update({ height }, live)}
      />
      <button className="border" onClick={() => update(initial)}>
        Reset {roles[role].toLowerCase()} style
      </button>
    </section>
  )
}

function Swatch({ token, name, scheme, editor }: { token: Color; name: string; scheme: Scheme; editor: Editor }) {
  const { theme, base, change, finish } = editor
  const values = theme.colors[scheme]
  const value = values[token],
    initial = base.colors[scheme][token]
  function update(hex: string, live = false) {
    if (validColor(hex))
      change({ ...theme, colors: { ...theme.colors, [scheme]: { ...values, [token]: hex.toLowerCase() } } }, live)
  }
  return (
    <div className="themeSwatch">
      <label>
        <input
          type="color"
          aria-label={name}
          value={value}
          ref={release(finish)}
          onInput={(event) => update(event.currentTarget.value, true)}
          onBlur={finish}
        />
        {name}
      </label>
      <TextSetting
        value={value}
        label={name + ' hex'}
        check={(s) => (validColor(s) ? '' : 'Use a color like #1b5e78.')}
        commit={(hex) => update(hex)}
        hex
      />
      <Reset label={name} disabled={initial === value} reset={() => update(initial)} />
    </div>
  )
}

const groups = [
  ['General', 0, 14],
  ['Calendar', 14, 22],
  ['Tasks and status', 22, 29],
  ['List markers', 29, palette.length],
] as const
export function Palette({ editor, scheme }: { editor: Editor; scheme: Scheme }) {
  const [section, setSection] = useState(0)
  const [, start, end] = groups[section]!
  return (
    <section className="themeRows">
      <label>
        Colors
        <select value={section} onChange={(e) => setSection(Number(e.target.value))}>
          {groups.map(([label], i) => (
            <option key={label} value={i}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {palette.slice(start, end).map(([key, name]) => (
        <Swatch key={key + scheme} token={key} name={name} scheme={scheme} editor={editor} />
      ))}
      <button
        className="border"
        onClick={() =>
          editor.change({
            ...editor.theme,
            colors: { ...editor.theme.colors, [scheme]: editor.base.colors[scheme] },
          })
        }
      >
        Reset {scheme} colors
      </button>
    </section>
  )
}
