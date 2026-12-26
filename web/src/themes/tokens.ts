// A single source for the default palette, editor controls and the app shell.
export const palette = [
  ['paper', 'Background', '#ffffff', '#181a1e'],
  ['ink', 'Text', '#24282d', '#f2f3f4'],
  ['sub', 'Secondary text', '#626974', '#afb6c1'],
  ['quiet', 'Muted icons', '#727b87', '#97a3b5'],
  ['line', 'Borders', '#e0e3e8', '#393e46'],
  ['shade', 'Panels', '#f6f7f9', '#202328'],
  ['nav-bg', 'Sidebar', '#f7f8fa', '#202328'],
  ['over', 'Hover', '#e9ebef', '#333841'],
  ['accent', 'Accent', '#214f9c', '#a4c4ff'],
  ['sel', 'Selection', '#e0e8f7', '#223a59'],
  ['focus-ring', 'Keyboard focus', '#2458b1', '#9fcbff'],
  ['danger', 'Errors', '#ae322d', '#ffaaa2'],
  ['mint', 'Success', '#1e6d5a', '#88d8bb'],
  ['tint', 'Success background', '#d8f1e9', '#1b473e'],
  ['today-bg', 'Today column', '#f7faff', '#1b2432'],
  ['now', 'Current time', '#bf3e3c', '#ff9694'],
  ['event', 'Appointment text', '#254e9b', '#bed3ff'],
  ['event-bg', 'Appointments', '#e7eeff', '#20395b'],
  ['event-line', 'Appointment stripe', '#6388dc', '#89b0fe'],
  ['session', 'Work session text', '#0e6c59', '#95e3d3'],
  ['session-bg', 'Work sessions', '#ddf3ed', '#193f3b'],
  ['session-line', 'Work session stripe', '#28a38b', '#61c9ba'],
  ['missed', 'Missed text', '#945409', '#ffcd87'],
  ['missed-bg', 'Missed work', '#fff4dd', '#403320'],
  ['missed-line', 'Missed stripe', '#e2a137', '#ffd280'],
  ['overdue', 'Overdue text', '#b73839', '#ff9ea0'],
  ['overdue-bg', 'Overdue background', '#fff0f0', '#441e26'],
  ['completed', 'Completed tasks', '#606d79', '#bcc4d0'],
  ['star', 'Starred', '#a36a11', '#f3c16c'],
  ['marker-0', 'List marker 1', '#4181d1', '#6ba0e2'],
  ['marker-1', 'List marker 2', '#9771c9', '#b58dd8'],
  ['marker-2', 'List marker 3', '#cf874c', '#ebac72'],
  ['marker-3', 'List marker 4', '#26997b', '#58bd9f'],
  ['marker-4', 'List marker 5', '#bd686e', '#dc888d'],
  ['marker-5', 'List marker 6', '#bb9837', '#d8b753'],
  ['marker-6', 'List marker 7', '#748fad', '#92a9c3'],
] as const
export type Color = (typeof palette)[number][0]
export type Colors = Record<Color, string>
export type Scheme = 'light' | 'dark'
export const fonts = {
  Inter: "'Inter Variable', Inter, system-ui, sans-serif",
  System: 'system-ui, sans-serif',
  Serif: 'Georgia, ui-serif, serif',
  Mono: 'ui-monospace, Menlo, Consolas, monospace',
  Rounded: "ui-rounded, 'Arial Rounded MT Bold', 'Inter Variable', system-ui, sans-serif",
}
export type Font = keyof typeof fonts
export const roles = {
  body: 'Body',
  heading: 'Headings',
  nav: 'Navigation',
  task: 'Tasks',
  block: 'Calendar entries',
  time: 'Time labels',
}
export type Role = keyof typeof roles
export type Style = { font: Font; size: number; weight: number; height: number }
export const layout = [
  ['spacing', 'Spacing', 4, 16, 8],
  ['radius', 'Corner radius', 0, 16, 6],
  ['row-padding', 'Row density', 4, 20, 8],
  ['hour-height', 'Calendar hour height', 56, 132, 72],
] as const
export type Dimension = (typeof layout)[number][0]
export type Theme = {
  id: string
  name: string
  base: string
  colors: Record<Scheme, Colors>
  text: Record<Role, Style>
  layout: Record<Dimension, number>
}

export const classic: Theme = {
  id: 'classic',
  name: 'Classic',
  base: 'classic',
  colors: {
    light: Object.fromEntries(palette.map(([key, , light]) => [key, light])) as Colors,
    dark: Object.fromEntries(palette.map(([key, , , dark]) => [key, dark])) as Colors,
  },
  text: {
    body: { font: 'Inter', size: 14, weight: 400, height: 1.5 },
    heading: { font: 'Inter', size: 28, weight: 650, height: 1.25 },
    nav: { font: 'Inter', size: 13, weight: 550, height: 1.35 },
    task: { font: 'Inter', size: 14.5, weight: 550, height: 1.35 },
    block: { font: 'Inter', size: 13, weight: 600, height: 1.35 },
    time: { font: 'Inter', size: 11.5, weight: 450, height: 1.35 },
  },
  layout: Object.fromEntries(layout.map(([key, , , , value]) => [key, value])) as Theme['layout'],
}
export function variables(theme: Theme) {
  const vars: Record<string, string> = {}
  for (const [key] of palette) {
    vars['--' + key] = 'light-dark(' + theme.colors.light[key] + ', ' + theme.colors.dark[key] + ')'
  }
  for (const key of Object.keys(roles) as Role[]) {
    const { font, size, weight, height } = theme.text[key]
    vars['--font-' + key] = fonts[font]
    vars['--' + key + '-size'] = size + 'px'
    vars['--' + key + '-weight'] = String(weight)
    vars['--' + key + '-height'] = String(height)
  }
  for (const [key] of layout) vars['--' + key] = theme.layout[key] + 'px'
  return vars
}

export type Mode = 'System' | 'Light' | 'Dark'
export const modeFor = (mode: unknown): Mode => (mode === 'Light' || mode === 'Dark' ? mode : 'System')

// The calendar uses this value for both layout and pointer hit testing,
// including while a custom theme is being previewed.
const hourListeners = new Set<() => void>()
let hour = classic.layout['hour-height']
export const calendarHour = () => hour
export function observeCalendarHour(listener: () => void) {
  hourListeners.add(listener)
  return () => hourListeners.delete(listener)
}

export function renderTheme(theme: Theme, mode: Mode) {
  const style = document.documentElement.style
  style.colorScheme = mode === 'System' ? 'light dark' : mode.toLowerCase()
  for (const [key, value] of Object.entries(variables(theme))) {
    if (style.getPropertyValue(key) !== value) style.setProperty(key, value)
  }
  if (hour !== theme.layout['hour-height']) {
    hour = theme.layout['hour-height']
    for (const notify of hourListeners) notify()
  }
}

// Pairing and startup have no authenticated settings yet.
if (typeof document !== 'undefined') renderTheme(classic, 'System')
