import type { Colors, Scheme } from './tokens.ts'

type Swatches = [page: string, sidebar: string, text: string, accent: string, session: string, event: string]

export const palettes: [name: string, light: Swatches, dark: Swatches][] = [
  [
    'Silverpoint',
    ['#fafbfc', '#eff1f4', '#222932', '#465c74', '#dce4ee', '#e6e5e2'],
    ['#191c21', '#21252b', '#e3e7ee', '#acc1da', '#303e50', '#393a3d'],
  ],
  [
    'Oat',
    ['#fcfaf5', '#f2eee5', '#373229', '#756044', '#ece1ce', '#e0e2d6'],
    ['#201e1a', '#2b2823', '#f2ede2', '#d9c09a', '#493e30', '#383b31'],
  ],
  [
    'Carbon',
    ['#ffffff', '#f4f4f4', '#181818', '#393939', '#e9e9e9', '#cfcfcf'],
    ['#111111', '#1e1e1e', '#f3f3f3', '#c6c6c6', '#2c2c2c', '#444444'],
  ],
  [
    'Basalt',
    ['#f7f8f6', '#e9ece9', '#242b28', '#4c625c', '#d9e3de', '#e1e3e6'],
    ['#191e1c', '#222926', '#e1e7e3', '#a9c6bb', '#30433c', '#343a41'],
  ],
  [
    'Delft',
    ['#f9fbff', '#ebf0f8', '#192b46', '#315991', '#d6e4fa', '#e1e4ef'],
    ['#121c2d', '#1b283d', '#e3edff', '#9dbff5', '#24416c', '#323955'],
  ],
  [
    'Umber',
    ['#fcf8f5', '#f2eae5', '#382a25', '#824c37', '#efdbd1', '#ece3d4'],
    ['#241c1a', '#302622', '#f4e9e3', '#e5ae97', '#53352b', '#453a2e'],
  ],
  [
    'Lichen',
    ['#f9f9f3', '#eeefe4', '#2f3326', '#596230', '#e2e7cc', '#eae2d4'],
    ['#1b1e16', '#25291e', '#e9ecda', '#c1cc8f', '#3b4529', '#453c2f'],
  ],
  [
    'Damson',
    ['#fbf9fc', '#efeaf1', '#312637', '#704f79', '#e9ddef', '#e0e2ee'],
    ['#201b24', '#2c2531', '#f1e8f5', '#cdaed8', '#493552', '#37384e'],
  ],
  [
    'Juniper',
    ['#f7fbfa', '#e8f1f0', '#1f3536', '#305f61', '#d1e6e3', '#dde5ec'],
    ['#131f21', '#1b2c2d', '#dfedeb', '#99cac7', '#254444', '#2c3b49'],
  ],
  [
    'Port',
    ['#fdfafa', '#f4ebec', '#34252b', '#833c52', '#f0dce0', '#e6e3e9'],
    ['#241c20', '#302329', '#f2e7eb', '#e7a9ba', '#54303d', '#3e3742'],
  ],
  [
    'Chalk & Graphite',
    ['#fcfcfc', '#f2f2f2', '#1c1c1c', '#3b3b3b', '#dfe5ec', '#e8e8e6'],
    ['#161616', '#202020', '#ededed', '#b8b8b8', '#28323e', '#303030'],
  ],
  [
    'Warm Paper',
    ['#fbf9f5', '#f1ede4', '#26231f', '#7c5838', '#dde4e8', '#ece3d3'],
    ['#1b1916', '#24211d', '#ece7df', '#c89d74', '#2a343b', '#3c3429'],
  ],
  [
    'Limestone',
    ['#f7f6f2', '#eceae3', '#232320', '#4e594c', '#dde4dc', '#e6e1d8'],
    ['#181816', '#22221e', '#e8e7e1', '#9eb09b', '#2d3a2d', '#3a342c'],
  ],
  [
    'Silver Mist',
    ['#f7f9fb', '#ebf0f4', '#1a222b', '#3b5875', '#d8e5f0', '#e2e6ec'],
    ['#14181d', '#1d232b', '#e5ebf1', '#88a9c9', '#233c52', '#343942'],
  ],
  [
    'Putty & Ash',
    ['#f9f7f5', '#efeae6', '#282220', '#7f4b3e', '#e1e3e4', '#ecdcd5'],
    ['#1c1817', '#26211f', '#ede8e5', '#cd9182', '#303437', '#46312b'],
  ],
  [
    'Linen & Ink',
    ['#faf9f6', '#eff0ee', '#1b2028', '#2d4369', '#dce3f0', '#ebe6da'],
    ['#15181e', '#1f232b', '#e8eaee', '#8ba7d6', '#253147', '#37332a'],
  ],
  [
    'Sage & Birch',
    ['#f7f9f6', '#ebf0ea', '#1d251f', '#3b5e4b', '#d6e6dc', '#e8e6da'],
    ['#151a17', '#1e2521', '#e5ece7', '#88b59b', '#24382d', '#34332a'],
  ],
  [
    'Pewter & Brass',
    ['#f8f8f9', '#ededf0', '#1e2024', '#7a602b', '#dfe3ea', '#efe6cf'],
    ['#16171a', '#202227', '#e9eaee', '#cca95e', '#2d3542', '#3d3524'],
  ],
  [
    'Dusk Mauve',
    ['#f9f8fa', '#f0edf2', '#231f26', '#5d476b', '#e3dceb', '#e8e4e0'],
    ['#19171c', '#232028', '#ece9ef', '#b298c4', '#362d42', '#393431'],
  ],
  [
    'Oat & Umber',
    ['#f5f1e8', '#eae4d7', '#26211c', '#634a39', '#dbe1d8', '#e6d9c5'],
    ['#1a1714', '#24201b', '#ebe5dc', '#be9b82', '#2d362c', '#3f3426'],
  ],
  [
    'Ivory',
    ['#fbf9f4', '#f0ebe1', '#2b2620', '#8a5a2b', '#ecdfc4', '#dfe5e6'],
    ['#1c1915', '#25211c', '#eee8de', '#d9a66b', '#3b3222', '#2a3134'],
  ],
  [
    'Graphite',
    ['#f8f9fa', '#eceef0', '#1d2025', '#4a5d75', '#dde4ec', '#e8e5df'],
    ['#131416', '#1c1e21', '#e6e8eb', '#a3b5cc', '#27303b', '#302e2a'],
  ],
  [
    'Stone',
    ['#f5f3ef', '#e9e5de', '#2a2825', '#3e6763', '#d5e2dd', '#e8dccf'],
    ['#1a1917', '#24221f', '#e8e4dd', '#8fbfb8', '#263431', '#3a322b'],
  ],
  [
    'Mono',
    ['#f5f5f4', '#e9e9e7', '#1c1c1c', '#555555', '#d6d6d4', '#e2e2e0'],
    ['#121212', '#1c1c1c', '#ededed', '#bdbdbd', '#333333', '#282828'],
  ],
  [
    'Ink',
    ['#ffffff', '#f4f4f2', '#121212', '#8c2f2b', '#e6e6e3', '#f3e1dc'],
    ['#0e0e0e', '#181818', '#f2f2f2', '#d97c73', '#2b2b2b', '#3a2422'],
  ],
  [
    'Sage',
    ['#f4f6f2', '#e6ebe3', '#222a24', '#4d6e55', '#d8e5d5', '#e9e0cc'],
    ['#151916', '#1d231f', '#e1e9e2', '#93bb9c', '#25352a', '#37332a'],
  ],
  [
    'Harbor',
    ['#f4f6f9', '#e5eaf1', '#1c2531', '#34618f', '#d6e2ef', '#ece6dc'],
    ['#131820', '#1a212b', '#e1e7ef', '#88afdc', '#213148', '#35302a'],
  ],
  [
    'Clay',
    ['#faf6f2', '#f1e7df', '#2e2420', '#9e5236', '#f1dfd2', '#e3e6dc'],
    ['#1d1714', '#271f1b', '#f0e6df', '#e39a7d', '#3e2c23', '#2f3229'],
  ],
  [
    'Heather',
    ['#f8f6f8', '#ede8ee', '#29222e', '#744a78', '#e8ddeb', '#dfe5ea'],
    ['#19161b', '#221e25', '#ebe3ed', '#c59cc9', '#372b3c', '#252d36'],
  ],
  [
    'Dune',
    ['#f6f1e7', '#ebe3d3', '#28251f', '#535b8f', '#d9dbec', '#e8dbc0'],
    ['#1b1915', '#24211c', '#ece6da', '#a3aae0', '#2a2d45', '#3a3324'],
  ],
]

// Resolve derived colors to editable hex values so copies and resets use the same palette.
function mix(from: string, to: string, amount: number) {
  let result = '#'
  for (const i of [1, 3, 5]) {
    const a = parseInt(from.slice(i, i + 2), 16)
    const b = parseInt(to.slice(i, i + 2), 16)
    result += Math.round(a + (b - a) * amount)
      .toString(16)
      .padStart(2, '0')
  }
  return result
}

export function colorsFor([paper, sidebar, ink, accent, session, event]: Swatches, mode: Scheme): Partial<Colors> {
  return {
    paper,
    'nav-bg': sidebar,
    ink,
    accent,
    'focus-ring': accent,
    sub: mix(paper, ink, 0.76),
    quiet: mix(paper, ink, 0.6),
    completed: mix(paper, ink, 0.8),
    line: mix(paper, ink, 0.14),
    shade: mix(paper, sidebar, 0.8),
    over: mix(paper, ink, mode === 'light' ? 0.075 : 0.12),
    sel: mix(paper, accent, mode === 'light' ? 0.1 : 0.2),
    'today-bg': mix(paper, accent, 0.055),
    session: ink,
    'session-bg': session,
    'session-line': accent,
    event: ink,
    'event-bg': event,
    'event-line': mix(event, ink, 0.58),
  }
}
