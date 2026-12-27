// Read the source manifests directly so release checks also work before npm ci.
import { readFileSync, writeFileSync } from 'node:fs'

function requireThat(condition, message) {
  if (!condition) throw new Error(message)
}

function parts(version) {
  const numbers = version.split('.').map(Number)
  requireThat(
    numbers.length === 3 &&
      numbers.every((n) => Number.isSafeInteger(n) && n >= 0) &&
      numbers.join('.') === version,
    'Expected a stable X.Y.Z version',
  )
  return numbers
}

export function newer(version, previous) {
  const a = parts(version)
  const b = parts(previous)
  const i = a.findIndex((n, i) => n !== b[i])
  return i !== -1 && a[i] > b[i]
}

export function nextVersion(current, request) {
  const i = ['major', 'minor', 'patch'].indexOf(request)
  if (i !== -1) {
    const v = parts(current)
    v[i]++
    v.fill(0, i + 1)
    request = v.join('.')
  }
  requireThat(newer(request, current), 'Choose a version newer than ' + current)
  return request
}

function checkNotes(body) {
  const headings = new Set()
  let items = 0
  for (const line of body.split('\n')) {
    if (!line.trim()) continue
    if (line.startsWith('### ')) {
      requireThat(!headings.has(line), 'Duplicate changelog heading ' + line)
      requireThat(!headings.size || items, 'Empty changelog category')
      requireThat(
        /^### (Upgrade notes|Breaking changes|Added|Changed|Fixed|Removed)$/.test(line),
        'Unknown changelog category ' + line,
      )
      headings.add(line)
      items = 0
    } else if (headings.size && /^- \S/.test(line)) {
      items++
    } else {
      requireThat(items && line.startsWith('  '), 'Expected a changelog heading or bullet')
    }
  }
  requireThat(!headings.size || items, 'Empty changelog category')
}

function changelog(text, version) {
  const [intro, pending, ...entries] = text.split(/^## /m)
  requireThat(
    intro.startsWith('# Changelog\n') && pending?.split('\n')[0] === '[Unreleased]',
    'Start CHANGELOG.md with ## [Unreleased]',
  )
  const notes = pending.slice('[Unreleased]'.length).trim()
  checkNotes(notes)
  let latest
  let previous
  for (const entry of entries) {
    const match = /^\[([^\]]+)\] - (\d{4}-\d{2}-\d{2})\n/.exec(entry)
    requireThat(match, 'Expected a dated changelog release, ## [X.Y.Z] - YYYY-MM-DD')
    const [, release, date] = match
    const body = entry.slice(match[0].length).trim()
    const day = new Date(date)
    requireThat(
      body && !Number.isNaN(day.valueOf()) && day.toISOString().startsWith(date),
      'Expected valid release notes and date',
    )
    requireThat(
      previous ? newer(previous, release) : release === version,
      'Changelog must start at ' + version + ' and descend',
    )
    checkNotes(body)
    latest ??= body
    previous = release
  }
  return { notes, latest }
}

export function androidCode(text) {
  const values = [...text.matchAll(/^ +versionCode (.+)$/gm)]
  const code = Number(values[0]?.[1])
  requireThat(
    values.length === 1 &&
      String(code) === values[0][1] &&
      Number.isSafeInteger(code) &&
      code > 0 &&
      code <= 2100000000,
    'Invalid Android versionCode',
  )
  return code
}

// Update only the named packages. Other packages can have the same version.
export function project() {
  const files = new Map()
  function read(path) {
    const text = readFileSync(path, 'utf8')
    files.set(path, text)
    return text
  }
  const version = /^version = "([^"]+)"$/m.exec(read('Cargo.toml'))?.[1]
  requireThat(version, 'Missing product version in Cargo.toml')
  parts(version)
  const android = 'android/app/build.gradle'
  const code = androidCode(read(android))
  const log = changelog(read('CHANGELOG.md'), version)
  const stamps = []
  function field(path, pattern, expected) {
    const text = files.get(path) ?? read(path)
    const matches = [...text.matchAll(pattern)]
    requireThat(
      matches.length === 1 && matches[0][2] === expected,
      path + ' must declare ' + expected + ' exactly once',
    )
    stamps.push({ path, pattern })
  }
  for (const [dir, name] of [
    ['', 'planner'],
    ['offline/', 'planner-offline'],
  ]) {
    const pattern = new RegExp('(^name = "' + name + '"\\nversion = ")([^"]+)"$', 'gm')
    for (const extension of ['toml', 'lock']) field(dir + 'Cargo.' + extension, pattern, version)
  }
  field(android, /^( +versionName ')([^']+)'$/gm, version)
  for (const path of ['web/package.json', 'web/package-lock.json']) {
    field(path, /^(  "version": ")([^"]+)",$/gm, version)
  }
  field(
    'web/package-lock.json',
    /^(    "": \{\n      "name": "planner-web",\n      "version": ")([^"]+)",$/gm,
    version,
  )
  return {
    version,
    code,
    ...log,
    prepare(next, date, dryRun) {
      requireThat(log.notes, 'No Unreleased notes to prepare')
      requireThat(code < 2100000000, 'Android versionCode exhausted')
      for (const { path, pattern } of stamps) {
        files.set(
          path,
          files
            .get(path)
            .replace(pattern, (match, prefix) => prefix + next + match.slice(prefix.length + version.length)),
        )
      }
      files.set(
        android,
        files.get(android).replace(/^( +versionCode )\d+$/m, (_, prefix) => prefix + (code + 1)),
      )
      const text = files.get('CHANGELOG.md')
      files.set('CHANGELOG.md', text.replace('## [Unreleased]', '## [Unreleased]\n\n## [' + next + '] - ' + date))
      changelog(files.get('CHANGELOG.md'), next)
      console.log(
        'Planner ' +
          version +
          ' → ' +
          next +
          ', Android versionCode ' +
          code +
          ' → ' +
          (code + 1) +
          '\n' +
          [...files.keys()].join('\n') +
          '\n\n' +
          log.notes,
      )
      if (!dryRun) for (const [file, contents] of files) writeFileSync(file, contents)
    },
  }
}
