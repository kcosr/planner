import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  Monitor,
  Moon,
  Palette as PaletteIcon,
  RotateCcw,
  Sun,
  Trash2,
  Undo2,
} from 'lucide-react'
import { Dialog, IconButton } from '../app/ui'
import { uid } from '../calendar'
import { setPreference, useSettingsData } from '../store'
import { Fonts, Layout, Palette, TextSetting } from './controls'
import {
  baseTheme,
  copyTheme,
  currentTheme,
  nameInUse,
  presets,
  readShelf,
  updateTheme,
  type Shelf,
} from './presets'
import { classic, modeFor, renderTheme, variables, type Mode, type Scheme, type Theme } from './tokens'
import './builder.css'

function useSelection() {
  const settings = useSettingsData()
  const shelf = useMemo(() => readShelf(settings.themes), [settings.themes])
  const current = useMemo(() => signature(shelf), [shelf])
  return { shelf, current, selected: currentTheme(shelf), mode: modeFor(settings.appearance) }
}
export function useAppearance() {
  const { selected, current, mode } = useSelection()
  // Server refreshes deserialize a fresh theme object, even on unrelated task edits.
  // Repainting the saved theme then would erase an in-progress slider preview.
  useLayoutEffect(() => {
    renderTheme(selected, mode)
  }, [current, mode])
  useLayoutEffect(() => () => renderTheme(classic, 'System'), [])
  return mode
}

function useScheme(mode: Mode): Scheme {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const sync = () => setDark(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  return mode === 'Dark' || (mode === 'System' && dark) ? 'dark' : 'light'
}

export function useThemeColors() {
  const { selected, mode } = useSelection()
  return selected.colors[useScheme(mode)]
}

function Preview({ theme, scheme }: { theme: Theme; scheme: Scheme }) {
  return (
    <div
      className="themeSample"
      style={{ ...variables(theme), colorScheme: scheme }}
      aria-label={scheme + ' palette preview'}
    >
      <strong>Today</strong>
      <div>
        <i /> Send agenda <em>Overdue</em>
      </div>
      <div>
        <time>9:00</time>
        <span>Work session</span>
      </div>
      <div>
        <time>10:30</time>
        <span>Meeting</span>
      </div>
    </div>
  )
}

// A settings response can arrive with its JSON keys in a different order.
// Drop Undo history if another window really changed this collection.
function signature(value: Shelf) {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )
}
type History = { before: Shelf; after: string }
export function Appearance({ close }: { close: () => void }) {
  const { shelf, selected, mode, current } = useSelection()
  const appliedScheme = useScheme(mode)
  const [inspected, inspect] = useState<Scheme>()
  const scheme = inspected ?? appliedScheme
  const [history, remember] = useState<History[]>([])
  const [page, open] = useState<'Themes' | 'Colors' | 'Type' | 'Layout'>('Themes')
  const [confirm, ask] = useState(false)
  const [folded, fold] = useState(false)
  const [preview, paint] = useState<Theme>()
  const adjustment = useRef<Theme | null>(null)
  const last = history.at(-1)
  const undo = last?.after === current ? last : null
  const active = preview ?? selected
  const base = baseTheme(active)
  const custom = selected.id !== selected.base

  useLayoutEffect(() => {
    adjustment.current = null
    ask(false)
    paint(undefined)
    if (last && last.after !== current) remember([])
  }, [current])
  useLayoutEffect(() => {
    if (preview) renderTheme(preview, mode)
  }, [preview, mode])
  function save(next: Shelf) {
    const after = signature(next)
    if (after === current) return
    remember([...(undo ? history : []), { before: shelf, after }])
    void setPreference('themes', next)
  }
  function change(next: Theme, live = false) {
    if (live) {
      adjustment.current = next
      paint(next)
      return
    }
    adjustment.current = null
    paint(undefined)
    const updated = updateTheme(shelf, next, uid)
    if (updated === shelf) renderTheme(selected, mode)
    else save(updated)
  }
  function finish() {
    if (adjustment.current) change(adjustment.current)
  }
  function dismiss() {
    // Back and Escape can dismiss a dialog without the active input blurring.
    const field = document.activeElement
    if (field instanceof HTMLInputElement && field.closest('.themeBuilder')) field.blur()
    finish()
    close()
  }
  const editor = { theme: active, base, change, finish }

  return (
    <Dialog title="Appearance" close={dismiss}>
      <div className="themeBuilder" data-folded={folded}>
        <div className="themeControls row wrap">
          <strong className="grow">{active.name}</strong>
          <IconButton
            label="Undo theme change"
            disabled={!undo}
            onClick={() => {
              if (undo) {
                remember(history.slice(0, -1))
                void setPreference('themes', undo.before)
              }
            }}
          >
            <Undo2 />
          </IconButton>
          <IconButton
            label="Reset theme"
            disabled={!custom}
            onClick={() => change({ ...base, name: selected.name, id: selected.id })}
          >
            <RotateCcw />
          </IconButton>
          <IconButton
            className="icon foldBuilder"
            label={folded ? 'Expand appearance' : 'Collapse appearance'}
            aria-expanded={!folded}
            onClick={() => fold(!folded)}
          >
            {folded ? <ChevronUp /> : <ChevronDown />}
          </IconButton>
        </div>
        <div className="themeBody stack">
          <div className="modeChoices" role="group" aria-label="Appearance mode">
            {(
              [
                ['System', Monitor],
                ['Light', Sun],
                ['Dark', Moon],
              ] as const
            ).map(([choice, Icon]) => (
              <button
                key={choice}
                aria-pressed={mode === choice}
                onClick={() => {
                  inspect(undefined)
                  if (choice !== mode) void setPreference('appearance', choice)
                }}
              >
                <Icon />
                {choice}
              </button>
            ))}
          </div>
          <div className="themePages" role="group" aria-label="Theme settings">
            {(['Themes', 'Colors', 'Type', 'Layout'] as const).map((label) => (
              <button key={label} aria-pressed={page === label} onClick={() => open(label)}>
                {label}
              </button>
            ))}
          </div>
          {page === 'Themes' ? (
            <>
              <section className="stack compact">
                <h3>Built-in themes</h3>
                <div className="presetCards">
                  {presets.map((t) => (
                    <button
                      key={t.id}
                      aria-pressed={selected.id === t.id}
                      onClick={() => save({ ...shelf, selected: t.id })}
                    >
                      <span className="themePreview" aria-hidden style={{ ...variables(t) } as CSSProperties}>
                        <i />
                        <i />
                        <i />
                      </span>
                      <span className="themeName">
                        {t.name}
                        {selected.id === t.id && <Check />}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
              <section className="stack compact">
                <div className="row wrap">
                  <h3 className="grow">My themes</h3>
                  <button className="border" onClick={() => save(copyTheme(shelf, selected, uid()))}>
                    <CopyPlus /> Make a copy
                  </button>
                </div>
                {shelf.custom.length > 0 && (
                  <label>
                    Saved theme
                    <select
                      value={custom ? selected.id : ''}
                      onChange={(e) => save({ ...shelf, selected: e.target.value })}
                    >
                      {!custom && (
                        <option disabled value="">
                          Choose a saved theme
                        </option>
                      )}
                      {shelf.custom.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {custom ? (
                  <div className="stack compact">
                    <div className="row themeRename">
                      <label className="grow">
                        Theme name
                        <TextSetting
                          key={selected.id}
                          label="Theme name"
                          value={selected.name}
                          check={(name) =>
                            !name
                              ? 'Enter a name.'
                              : nameInUse(shelf, name, selected.id)
                                ? 'A theme already has this name.'
                                : ''
                          }
                          commit={(name) => change({ ...selected, name })}
                        />
                      </label>
                      <IconButton className="icon danger border" label="Delete theme" onClick={() => ask(true)}>
                        <Trash2 />
                      </IconButton>
                    </div>
                    <small>Based on {base.name}. Valid changes are saved as you edit.</small>
                  </div>
                ) : (
                  <small>Editing a built-in theme’s colors, type or layout creates a personal copy.</small>
                )}
              </section>
              <p className="notice">
                <PaletteIcon />
                Your theme is shared across devices. System, Light and Dark apply to this device only.
              </p>
            </>
          ) : (
            <>
              {page === 'Colors' && (
                <div className="row wrap palettePicker" role="group" aria-label="Palette to edit">
                  {(['light', 'dark'] as const).map((value) => (
                    <button key={value} aria-pressed={scheme === value} onClick={() => inspect(value)}>
                      {value === 'light' ? 'Light colors' : 'Dark colors'}
                    </button>
                  ))}
                </div>
              )}
              <Preview theme={active} scheme={page === 'Colors' ? scheme : appliedScheme} />
              {page === 'Colors' && scheme !== appliedScheme && (
                <small>Previewing {scheme} colors here. Your app uses the other palette.</small>
              )}
              {page === 'Colors' ? (
                <Palette editor={editor} scheme={scheme} />
              ) : page === 'Type' ? (
                <Fonts {...editor} />
              ) : (
                <Layout {...editor} />
              )}
              {!custom && <small>Your first change creates a copy of {selected.name}.</small>}
            </>
          )}
        </div>
        {confirm && (
          <Dialog title="Delete theme?" close={() => ask(false)}>
            <div className="stack">
              <p>
                Delete {selected.name} and switch to {base.name} on your devices?
              </p>
              <div className="actions">
                <button onClick={() => ask(false)}>Cancel</button>
                <button
                  className="primary danger"
                  onClick={() => {
                    ask(false)
                    save({ selected: base.id, custom: shelf.custom.filter((t) => t.id !== selected.id) })
                  }}
                >
                  Delete theme
                </button>
              </div>
            </div>
          </Dialog>
        )}
      </div>
    </Dialog>
  )
}
