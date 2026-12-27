#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { androidCode, newer, nextVersion, project } from './release-files.mjs'

process.chdir(import.meta.dirname + '/..')
const repository = 'kcosr/planner'
const usage =
  'Usage: scripts/release.mjs check | prepare <patch|minor|major|X.Y.Z> [--dry-run] | publish X.Y.Z [--dry-run]'

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options }).trim()
}
const git = (...args) => run('git', args)
function check(condition, message) {
  if (!condition) throw new Error(message)
}
function cleanBranch() {
  check(!git('status', '--porcelain', '--untracked-files=normal'), 'Commit or set aside pending edits first')
  return git('branch', '--show-current')
}

function remote() {
  const allowed = ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].map(
    (prefix) => prefix + repository,
  )
  const urls = git('config', '--get-regexp', '^remote\\.origin\\.(url|pushurl)$').split('\n')
  for (const line of urls) {
    const url = line.slice(line.indexOf(' ') + 1).replace(/\.git$/, '')
    check(allowed.includes(url), 'Check the origin URL for ' + repository)
  }
  const refs = new Map()
  for (const line of git('ls-remote', 'origin', 'refs/heads/main', 'refs/tags/v*').split('\n')) {
    const [oid, ref] = line.split('\t')
    refs.set(ref, oid)
  }
  check(refs.has('refs/heads/main'), 'Missing origin/main')
  return refs
}

function checkUpgrade(refs, release) {
  let previous
  for (const ref of refs.keys()) {
    const version = /^refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(ref)?.[1]
    if (!version || version === release.version) continue
    check(newer(release.version, version), 'A newer tag already exists')
    if (!previous || newer(version, previous)) previous = version
  }
  // Android 0.3.1 (code 10) predates the first product tag.
  let code = 10
  if (previous) {
    const ref = 'refs/tags/v' + previous
    const oid = refs.get(ref + '^{}') ?? refs.get(ref)
    code = androidCode(git('show', oid + ':android/app/build.gradle'))
  }
  check(release.code > code, 'Android versionCode must exceed ' + code)
}

const api = (...args) => run('gh', ['api', '--hostname', 'github.com', ...args])

function tagIdentity() {
  const { login, id } = JSON.parse(api('user', '--jq', '{id, login}'))
  check(Number.isSafeInteger(id) && /^[a-zA-Z0-9-]+$/.test(login), 'Check GitHub identity')
  return { GIT_COMMITTER_NAME: login, GIT_COMMITTER_EMAIL: id + '+' + login + '@users.noreply.github.com' }
}

function publish(release, version, dryRun) {
  check(
    release.version === version && release.latest && !release.notes,
    'Publish only the latest prepared version, with Unreleased empty',
  )
  const branch = cleanBranch()
  const head = git('rev-parse', 'HEAD')
  const tag = 'v' + version
  const ref = 'refs/tags/' + tag
  const refs = remote()
  const main = refs.get('refs/heads/main')
  const pushed = refs.get(ref)
  const local = git('tag', '--list', tag)
  if (pushed) {
    // A pushed tag pins the release even if main advances before the notes are published.
    check(refs.get(ref + '^{}') === head, 'Remote tag must be annotated at HEAD')
    git('merge-base', '--is-ancestor', head, main)
  } else {
    check(branch === 'main', 'Publish from main')
    check(head === main, 'Local main must match origin/main')
  }
  if (local) {
    check(
      git('cat-file', '-t', ref) === 'tag' && git('rev-parse', ref + '^{}') === head,
      'Local tag must be annotated at HEAD',
    )
    if (pushed) check(git('rev-parse', ref) === pushed, 'Local and remote tag objects differ')
  }
  const base = 'https://github.com/' + repository + '/blob/' + tag + '/'
  const notes = release.latest.replace(/\]\(([^\s)]+)\)/g, (link, target) =>
    target.includes(':') ? link : '](' + new URL(target, base).href + ')',
  )
  const found = api(
    'repos/' + repository + '/releases?per_page=100',
    '--paginate',
    '--jq',
    '.[] | select(.tag_name == "' + tag + '")',
  )
  if (found) {
    const item = JSON.parse(found)
    check(
      pushed &&
        !item.draft &&
        !item.prerelease &&
        item.name === tag &&
        item.body?.replaceAll('\r\n', '\n').trim() === notes,
      'GitHub release differs. Inspect it before continuing.',
    )
    console.log('Already published ' + item.html_url)
    return
  }
  checkUpgrade(refs, release)
  const identity = !pushed && tagIdentity()
  const message = 'Planner ' + tag
  if (local && !pushed) {
    const existing = git('for-each-ref', '--format=%(taggername) %(taggeremail)%0a%(contents)', ref)
    const expected = identity.GIT_COMMITTER_NAME + ' <' + identity.GIT_COMMITTER_EMAIL + '>\n' + message
    check(existing === expected, 'Local tag must match the GitHub no-reply identity and release message')
  }
  if (!pushed) execFileSync(process.execPath, ['scripts/release-advisories.mjs'], { stdio: 'inherit' })
  console.log(
    (dryRun ? 'Would publish ' : 'Publishing ') + repository + ' ' + tag + ' at ' + head + '\n\n' + notes,
  )
  if (dryRun) return
  check(cleanBranch() === branch && git('rev-parse', 'HEAD') === head, 'Checkout changed during release checks')
  if (!pushed) {
    const live = remote()
    check(live.get('refs/heads/main') === head && !live.has(ref), 'Branch or tag changed during release checks')
    if (!local) run('git', ['tag', '-a', tag, head, '-m', message], { env: { ...process.env, ...identity } })
    git('push', '--no-follow-tags', 'origin', ref + ':' + ref)
  }
  const tagged = remote()
  check(
    tagged.get(ref + '^{}') === head && tagged.get(ref) === (pushed || git('rev-parse', ref)),
    'Check the pushed tag',
  )
  console.log(
    run(
      'gh',
      [
        'release',
        'create',
        tag,
        '--repo',
        'github.com/' + repository,
        '--verify-tag',
        '--title',
        tag,
        '--notes-file',
        '-',
      ],
      { input: notes + '\n' },
    ),
  )
}

function main([command, argument, flag, ...extra]) {
  check(!extra.length && (flag === undefined || flag === '--dry-run'), usage)
  const dryRun = flag === '--dry-run'
  const release = project()
  if (command === 'check' && !argument) {
    console.log(
      'Planner ' + release.version + ', Android versionCode ' + release.code + '. Versions and changelog agree.',
    )
    return
  }
  check(argument, usage)
  if (command === 'prepare') {
    const branch = cleanBranch()
    check(branch, 'Prepare on a branch')
    check(dryRun || branch !== 'main', 'Prepare on a release branch')
    const next = nextVersion(release.version, argument)
    check(!git('tag', '--list', 'v' + next), 'Release tag already exists')
    release.prepare(next, new Date().toISOString().slice(0, 10), dryRun)
  } else if (command === 'publish') {
    publish(release, argument, dryRun)
  } else throw new Error(usage)
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error.stderr?.toString().trim() || error.message)
  process.exitCode = 1
}
