import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { androidPackages, checkAndroid } from './release-advisories.mjs'
import { nextVersion } from './release-files.mjs'

const files = [
  'Cargo.toml',
  'Cargo.lock',
  'offline/Cargo.toml',
  'offline/Cargo.lock',
  'web/package.json',
  'web/package-lock.json',
  'android/app/build.gradle',
]
const notes = '### Added\n\n- See [the upgrade guide](docs/server.md).'
const log = '# Changelog\n\n## [Unreleased]\n\n' + notes + '\n'

// Exercise a real local Git remote with simulated GitHub and advisory services.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'planner-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'checkout')
  const env = {
    HOME: dir,
    PATH: dir + ':' + process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
  }
  const git = (...args) => execFileSync('git', args, { env, cwd, encoding: 'utf8' }).trim()
  function run(...args) {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/release.mjs', ...args], {
      cwd,
      env,
      encoding: 'utf8',
    })
    if (status !== 0) throw new Error(stderr)
    return stdout
  }
  const read = (file) => readFileSync(join(cwd, file), 'utf8')
  const write = (file, value) => writeFileSync(join(cwd, file), value)
  for (const path of [...files, 'scripts/release-files.mjs', 'scripts/release.mjs']) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    copyFileSync(join(import.meta.dirname, '..', path), join(cwd, path))
  }
  write(
    'scripts/release-advisories.mjs',
    `import { existsSync } from 'node:fs'
if (existsSync('../advisory')) throw new Error('Open advisory')
`,
  )
  write('CHANGELOG.md', log)
  const current = JSON.parse(read('web/package.json')).version
  const version = nextVersion(current, 'minor')
  const code = Number(/versionCode (\d+)/.exec(read('android/app/build.gradle'))[1])
  const origin = 'https://github.com/kcosr/planner.git'
  git('init', '-q', '-b', 'main')
  git('init', '--bare', '-q', '-b', 'main', join(dir, 'remote'))
  git('config', 'user.name', 'Release test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'url.' + join(dir, 'remote') + '.insteadOf', origin)
  git('remote', 'add', 'origin', origin)
  git('add', '.')
  git('commit', '-qm', 'Initial files')
  git('push', '-q', 'origin', 'main')
  git('switch', '-qc', 'release')
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh
set -eu
case "$1 $4" in
  "api user") echo '{"id":123,"login":"example"}' ;;
  "api repos/kcosr/planner/releases?per_page=100")
    if [ -f ../existing ]; then cat ../existing; fi ;;
  "release --repo")
    test "$2" = create
    test "$5" = github.com/kcosr/planner
    test "$6" = --verify-tag
    test "$9" = --notes-file
    test "\${10}" = -
    test ! -f ../fail || exit 1
    cat > ../notes ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  )
  return { git, run, read, write, version, code }
}

test('stable versions increase numerically and reset lower components', () => {
  assert.equal(nextVersion('0.3.9', 'patch'), '0.3.10')
  assert.equal(nextVersion('0.3.9', 'minor'), '0.4.0')
  assert.equal(nextVersion('0.3.9', 'major'), '1.0.0')
  assert.equal(nextVersion('0.3.9', '0.10.0'), '0.10.0')
  for (const v of ['0.3.9', '0.3.8', '0.4', '0.04.0', '0.4.0-dev', 'v0.4.0', '0.4.-1', '10000000000000000000.0.0'])
    assert.throws(() => nextVersion('0.3.9', v))
})

test('verify all product versions and reject malformed or inconsistent release notes', (t) => {
  const { read, write, run } = fixture(t)
  run('check')
  for (const path of files) {
    const original = read(path)
    write(
      path,
      original.replace(
        /(version = "|versionName '|"version": ")\d+\.\d+\.\d+/g,
        (_, prefix) => prefix + '99.99.99',
      ),
    )
    assert.throws(() => run('check'))
    write(path, original)
  }
  const lock = 'web/package-lock.json'
  const savedLock = read(lock)
  write(
    lock,
    savedLock.replace(/(      "version": ")\d+\.\d+\.\d+/, (_, prefix) => prefix + '99.99.99'),
  )
  assert.throws(() => run('check'), /package-lock/)
  const gradle = 'android/app/build.gradle'
  const original = read(gradle)
  write(gradle, original.replace(/versionCode \d+/, 'versionCode 0'))
  assert.throws(() => run('check'), /versionCode/)
  write(gradle, original)
  write(lock, savedLock)
  for (const invalid of [
    log + notes,
    log + '\n## [Unreleased]\n',
    log + '\n### Changed\n',
    log + '\n## [1.0.0] - 2026-02-30\n' + notes,
  ]) {
    write('CHANGELOG.md', invalid)
    assert.throws(() => run('check'), /changelog|release notes/i)
  }
})

test('preview is read-only and preparation rolls notes, locks and Android exactly once', (t) => {
  const { run, read, write, git, version, code } = fixture(t)
  assert.match(run('prepare', 'minor', '--dry-run'), /upgrade guide/)
  assert.equal(git('status', '--porcelain'), '')
  write('stray.txt', 'untracked')
  assert.throws(() => run('prepare', 'minor'), /pending edits/)
  git('add', 'stray.txt')
  git('commit', '-qm', 'Test fixture')
  run('prepare', version)
  run('check')
  assert.deepEqual(git('diff', '--name-only').split('\n').sort(), [...files, 'CHANGELOG.md'].sort())
  assert.equal(JSON.parse(read('web/package-lock.json')).packages[''].version, version)
  assert.ok(read('android/app/build.gradle').includes('versionCode ' + (code + 1)))
  assert.ok(read('CHANGELOG.md').includes('## [Unreleased]\n\n## [' + version + '] - '))
  assert.ok(read('CHANGELOG.md').endsWith(notes + '\n'))
  git('commit', '-qam', 'Prepare release')
  assert.throws(() => run('prepare', 'patch'), /No Unreleased/)
  assert.throws(() => run('publish', version), /from main/)
  assert.equal(git('tag'), '')
})

test('publish checks the merged commit, retries after a tag push and never overwrites a release', (t) => {
  const { run, write, git, read, version } = fixture(t)
  const publish = (...args) => run('publish', version, ...args)
  const tag = 'v' + version
  assert.throws(() => publish(), /prepared version/)
  run('prepare', 'minor')
  git('commit', '-qam', 'Release')
  git('switch', '-q', 'main')
  git('merge', '-q', '--no-ff', 'release', '-m', 'Merge release PR')
  assert.throws(() => publish(), /origin\/main/)
  git('push', '-q', 'origin', 'main')
  assert.throws(() => run('prepare', 'patch'), /release branch/)
  git('tag', tag, 'HEAD^')
  assert.throws(() => publish(), /annotated/)
  git('tag', '-d', tag)
  git('tag', '-a', tag, '-m', 'Planner ' + tag)
  assert.throws(() => publish(), /no-reply/)
  git('tag', '-d', tag)
  write('../advisory', '')
  assert.throws(() => publish('--dry-run'), /Open advisory/)
  assert.throws(() => publish(), /Open advisory/)
  assert.equal(git('tag'), '')
  assert.equal(git('ls-remote', '--tags', 'origin'), '')
  rmSync(join(git('rev-parse', '--show-toplevel'), '../advisory'))
  assert.match(publish('--dry-run'), /Would publish/)
  assert.equal(git('tag'), '')
  assert.equal(git('ls-remote', '--tags', 'origin'), '')
  write('../fail', '')
  assert.throws(() => publish())
  const oid = git('rev-parse', tag)
  assert.equal(git('rev-parse', tag + '^{}'), git('rev-parse', 'HEAD'))
  assert.equal(git('cat-file', '-t', tag), 'tag')
  assert.match(git('cat-file', '-p', tag), /123\+example@users\.noreply\.github\.com/)
  assert.ok(git('ls-remote', '--tags', 'origin').includes(oid))
  git('commit', '-q', '--allow-empty', '-m', 'main advances')
  git('push', '-q', 'origin', 'main')
  assert.throws(() => publish(), /Remote tag/)
  git('switch', '-q', '--detach', tag)
  write('../existing', '{"name":"other"}')
  assert.throws(() => publish(), /differs/)
  write('../existing', '')
  rmSync(join(git('rev-parse', '--show-toplevel'), '../fail'))
  publish()
  const body = read('../notes').trim()
  assert.equal(body, notes.replace('](docs/', '](https://github.com/kcosr/planner/blob/' + tag + '/docs/'))
  write('../existing', JSON.stringify({ name: tag, body, html_url: 'https://example.invalid' }))
  assert.match(publish(), /Already published/)
  assert.equal(oid, git('rev-parse', tag))
  assert.equal(git('status', '--porcelain'), '')
})

test('reject an Android downgrade against the previous remote tag', (t) => {
  const { git, run, read, write, version, code } = fixture(t)
  const previous = JSON.parse(read('web/package.json')).version
  git('tag', '-a', 'v' + previous, '-m', 'Previous release')
  git('push', '-q', 'origin', 'refs/tags/v' + previous)
  run('prepare', 'minor')
  const android = 'android/app/build.gradle'
  write(android, read(android).replace('versionCode ' + (code + 1), 'versionCode ' + code))
  git('commit', '-qam', 'Merge lost the Android code change')
  git('switch', '-q', 'main')
  git('merge', '-q', '--ff-only', 'release')
  git('push', '-q', 'origin', 'main')
  assert.throws(() => run('publish', version), /versionCode must exceed/)
  assert.equal(git('tag', '--list', 'v' + version), '')
})

test('Android advisory checks cover the resolved builds and reject missing scopes', async () => {
  const scopes = {
    release: ['test:app:1'],
    debug: ['test:app:1'],
    unit: ['test:unit:2'],
    instrumentation: ['test:app:1'],
    build: ['test:plugin:3'],
    wrapper: ['org.gradle:gradle-core:4'],
  }
  assert.throws(() => androidPackages({ ...scopes, build: [] }), /Missing Android/)
  assert.throws(() => androidPackages({ ...scopes, release: ['test:app'] }), /coordinate/)
  const packages = androidPackages(scopes)
  assert.deepEqual(packages, ['org.gradle:gradle-core:4', 'test:app:1', 'test:plugin:3', 'test:unit:2'])
  await checkAndroid(packages, async (url, { body }) => {
    assert.equal(url, 'https://api.osv.dev/v1/querybatch')
    const { queries } = JSON.parse(body)
    assert.deepEqual(queries[2], { package: { ecosystem: 'Maven', name: 'test:plugin' }, version: '3' })
    return Response.json({ results: queries.map(() => ({})) })
  })
})

test('OSV findings identify the affected version and incomplete scans block publication', async () => {
  const check = (results) => checkAndroid(['test:app:1'], async () => Response.json({ results }))
  await assert.rejects(check([{ vulns: [{ id: 'example' }] }]), /test:app:1 example/)
  for (const results of [[], [null], [{ error: 'failure' }], [{ vulns: [{}] }], [{ next_page_token: 'more' }]])
    await assert.rejects(check(results), /OSV/)
  await assert.rejects(
    checkAndroid(['test:app:1'], async () => new Response(null, { status: 503 })),
    /503/,
  )
})
