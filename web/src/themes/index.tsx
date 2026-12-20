import { useLayoutEffect } from 'react'
import { Monitor, Sun, Moon } from 'lucide-react'
import { Dialog } from '../app/ui'
import { setPreference, useSettingsData } from '../store'
import { classic, modeFor, renderTheme } from './tokens'

export function useAppearance() {
  const mode = modeFor(useSettingsData().appearance)
  useLayoutEffect(() => {
    renderTheme(classic, mode)
    return () => renderTheme(classic, 'System')
  }, [mode])
  return mode
}

export function Appearance({ close }: { close: () => void }) {
  const mode = modeFor(useSettingsData().appearance)
  return (
    <Dialog title="Appearance" close={close}>
      <div className="stack appearance">
        <div className="themeChoices">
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
              onClick={() => void setPreference('appearance', choice)}
            >
              <span
                aria-hidden
                className="themePreview"
                style={{ colorScheme: choice === 'System' ? 'light dark' : choice.toLowerCase() }}
              >
                <i />
                <i />
                <i />
              </span>
              <span className="themeName">
                <Icon />
                {choice}
              </span>
            </button>
          ))}
        </div>
        <small>System follows the appearance of this device.</small>
      </div>
    </Dialog>
  )
}
