import test from 'node:test'
import assert from 'node:assert/strict'
import { baseTheme, copyTheme, currentTheme, presets, readShelf } from '../src/themes/presets.ts'
import { palettes } from '../src/themes/palettes.ts'

test('every built-in theme has a distinct name and survives selection, copying and reload', () => {
  assert.equal(new Set(presets.map((t) => t.id)).size, presets.length)
  assert.equal(new Set(presets.map((t) => t.name.toLowerCase())).size, presets.length)
  for (const theme of presets) {
    const shelf = readShelf({ selected: theme.id, custom: [] })
    assert.equal(currentTheme(shelf), theme)
    const copy = copyTheme(shelf, theme, 'copy')
    const saved = currentTheme(readShelf(JSON.parse(JSON.stringify(copy))))
    assert.equal(saved.id, 'copy')
    assert.equal(baseTheme(saved), theme)
    assert.deepEqual(saved.colors, theme.colors)
  }
})

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return r * 0.2126 + g * 0.7152 + b * 0.0722
}

test('the new themes use all six swatches and keep text legible on both palettes', () => {
  assert.equal(palettes.length, 30)
  for (const [name, light, dark] of palettes) {
    const theme = presets.find((t) => t.name === name)!
    for (const scheme of ['light', 'dark'] as const) {
      const c = theme.colors[scheme]
      assert.deepEqual(
        [c.paper, c['nav-bg'], c.ink, c.accent, c['session-bg'], c['event-bg']],
        scheme === 'light' ? light : dark,
      )
      function readable(text: string, surface: string) {
        const a = luminance(text) + 0.05
        const b = luminance(surface) + 0.05
        assert.ok(Math.max(a / b, b / a) >= 4.5, name + ' ' + scheme + ' ' + text + ' on ' + surface)
      }
      for (const background of [c.paper, c['nav-bg'], c.sel, c.over]) {
        readable(c.ink, background)
        readable(c.sub, background)
        readable(c.accent, background)
      }
      readable(c.session, c['session-bg'])
      readable(c.event, c['event-bg'])
    }
  }
})
