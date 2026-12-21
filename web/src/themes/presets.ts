import { colorsFor, palettes } from './palettes.ts'
import { classic, fonts, layout, palette, roles, type Colors, type Role, type Theme } from './tokens.ts'

function preset(
  name: string,
  light: Partial<Colors>,
  dark: Partial<Colors>,
  text: Partial<Theme['text']> = {},
  spacing: Partial<Theme['layout']> = {},
): Theme {
  const id = name.toLowerCase().replace(/[ &]+/g, '-')
  return {
    id,
    name,
    base: id,
    colors: { light: { ...classic.colors.light, ...light }, dark: { ...classic.colors.dark, ...dark } },
    text: { ...classic.text, ...text },
    layout: { ...classic.layout, ...spacing },
  }
}

export const presets = [
  classic,
  preset(
    'Cedar',
    {
      paper: '#fbfdf9',
      ink: '#1c342d',
      sub: '#526959',
      line: '#d6e3d7',
      shade: '#eef5ee',
      'nav-bg': '#edf4ed',
      accent: '#116147',
      'focus-ring': '#167255',
      sel: '#d2eadf',
      over: '#dfeee3',
      'today-bg': '#f1f8ed',
      session: '#386113',
      'session-bg': '#e6f2d6',
      'session-line': '#59903a',
      event: '#76472c',
      'event-bg': '#f9e9d5',
      'event-line': '#ca8d54',
    },
    {
      paper: '#101e19',
      ink: '#e0f2e5',
      sub: '#a6bfb4',
      line: '#34493f',
      shade: '#192d24',
      'nav-bg': '#162820',
      accent: '#86d8b0',
      'focus-ring': '#6feaa9',
      sel: '#254d39',
      over: '#2e4439',
      'today-bg': '#1a3024',
      session: '#c1df90',
      'session-bg': '#2b4324',
      'session-line': '#79bb68',
      event: '#f6cc98',
      'event-bg': '#482e23',
      'event-line': '#da9157',
    },
    {
      heading: { ...classic.text.heading, font: 'Serif' },
      task: { ...classic.text.task, size: 15, font: 'System' },
    },
    { radius: 10, 'row-padding': 10 },
  ),
  preset(
    'Twilight',
    {
      paper: '#fcfaff',
      ink: '#312444',
      sub: '#655772',
      line: '#e3d9ee',
      shade: '#f4eefb',
      'nav-bg': '#f4eefb',
      accent: '#6a399d',
      'focus-ring': '#8251ba',
      sel: '#ece0fa',
      over: '#efe6f9',
      'today-bg': '#f5f0fd',
      session: '#683992',
      'session-bg': '#eee1fa',
      'session-line': '#9c69b6',
      event: '#8d395c',
      'event-bg': '#fbe0eb',
      'event-line': '#c2638c',
    },
    {
      paper: '#191623',
      ink: '#f5edf9',
      sub: '#beaecf',
      line: '#41374d',
      shade: '#251f32',
      'nav-bg': '#251f32',
      accent: '#d9b8f9',
      'focus-ring': '#cea2ff',
      sel: '#48345d',
      over: '#39304c',
      'today-bg': '#282038',
      session: '#dfc1ff',
      'session-bg': '#44325a',
      'session-line': '#af84ea',
      event: '#ffc0df',
      'event-bg': '#552c41',
      'event-line': '#e97aa9',
    },
    { heading: { ...classic.text.heading, font: 'Rounded' }, time: { ...classic.text.time, font: 'Mono' } },
    { radius: 12, 'hour-height': 84 },
  ),
  preset(
    'Paper',
    {
      paper: '#fffdf7',
      ink: '#39342b',
      sub: '#6c6351',
      line: '#e1dcce',
      shade: '#f5f1e7',
      'nav-bg': '#f5f1e7',
      accent: '#894312',
      'focus-ring': '#9d581f',
      sel: '#fae7cb',
      over: '#f4ecdb',
      'today-bg': '#fdf6e5',
      session: '#824519',
      'session-bg': '#fae7cb',
      'session-line': '#bb702b',
      event: '#265463',
      'event-bg': '#dfedf3',
      'event-line': '#5591ad',
    },
    {
      paper: '#211e1a',
      ink: '#f7f2e4',
      sub: '#c1b69f',
      line: '#443b33',
      shade: '#2b261f',
      'nav-bg': '#2b261f',
      accent: '#ffbe77',
      'focus-ring': '#ffbc7f',
      sel: '#493421',
      over: '#403528',
      'today-bg': '#32271b',
      session: '#f4d2ab',
      'session-bg': '#4b3627',
      'session-line': '#eba870',
      event: '#bfdfeb',
      'event-bg': '#1b3c48',
      'event-line': '#76b4c9',
    },
    {
      heading: { ...classic.text.heading, font: 'Serif' },
      task: { ...classic.text.task, font: 'Serif', size: 16 },
      block: { ...classic.text.block, font: 'System' },
    },
    { spacing: 6, radius: 3, 'row-padding': 6 },
  ),
  ...palettes.map(([name, light, dark]) => preset(name, colorsFor(light, 'light'), colorsFor(dark, 'dark'))),
]
export type Shelf = { selected: string; custom: Theme[] }
export const sizes: Record<Role, [number, number]> = {
  task: [12, 22],
  nav: [12, 16],
  time: [10, 14],
  body: [12, 18],
  heading: [19, 34],
  block: [11, 18],
}
export const validColor = (value: string) => /^#[\da-f]{6}$/i.test(value)
const isNumber = (x: unknown, low: number, high: number) =>
  typeof x === 'number' && Number.isFinite(x) && x >= low && x <= high
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

// Settings are persistent JSON. Only known tokens, bounded numbers and palette values
// can become CSS. A malformed custom theme must never prevent opening Appearance.
function validTheme(v: unknown): v is Theme {
  if (
    !isObject(v) ||
    typeof v.id !== 'string' ||
    !v.id ||
    typeof v.name !== 'string' ||
    !v.name.trim() ||
    !presets.some((t) => t.id === v.base)
  )
    return false
  const { colors, text, layout: dimensions } = v
  if (!isObject(colors) || !isObject(text) || !isObject(dimensions)) return false
  for (const scheme of ['light', 'dark']) {
    const values = colors[scheme]
    if (!isObject(values)) return false
    for (const [key] of palette) {
      const value = values[key]
      if (typeof value !== 'string' || !validColor(value)) return false
    }
  }
  for (const role of Object.keys(roles) as Role[]) {
    const style = text[role]
    if (
      !isObject(style) ||
      typeof style.font !== 'string' ||
      !Object.hasOwn(fonts, style.font) ||
      !isNumber(style.size, ...sizes[role]) ||
      !isNumber(style.weight, 300, 800) ||
      !isNumber(style.height, 1, 2)
    )
      return false
  }
  return layout.every(([key, , min, max]) => isNumber(dimensions[key], min, max))
}
export function readShelf(data: unknown): Shelf {
  const seen = new Set(presets.map((t) => t.id))
  const custom: Theme[] = []
  if (isObject(data) && Array.isArray(data.custom)) {
    for (const t of data.custom)
      if (validTheme(t) && !seen.has(t.id)) {
        seen.add(t.id)
        custom.push(t)
      }
  }
  const id = isObject(data) ? data.selected : undefined
  return { selected: typeof id === 'string' && seen.has(id) ? id : classic.id, custom }
}
export const currentTheme = (shelf: Shelf) =>
  shelf.custom.find((t) => t.id === shelf.selected) ?? presets.find((t) => t.id === shelf.selected) ?? classic
export const baseTheme = (theme: Theme) => presets.find((t) => t.id === theme.base) ?? classic
export const nameInUse = (shelf: Shelf, name: string, except?: string) =>
  [...presets, ...shelf.custom].some((t) => t.id !== except && t.name.toLowerCase() === name.trim().toLowerCase())
export function copyTheme(shelf: Shelf, theme: Theme, id: string): Shelf {
  const root = 'My ' + baseTheme(theme).name
  let name = root,
    index = 2
  while (nameInUse(shelf, name)) name = root + ' ' + index++
  return { selected: id, custom: [...shelf.custom, { ...theme, id, name }] }
}
export function updateTheme(shelf: Shelf, next: Theme, id: () => string): Shelf {
  const previous = currentTheme(shelf)
  if (previous.id !== next.id || JSON.stringify(next) === JSON.stringify(previous)) return shelf
  if (previous.id === previous.base) return copyTheme(shelf, next, id())
  return { selected: next.id, custom: shelf.custom.map((t) => (t.id === next.id ? next : t)) }
}
