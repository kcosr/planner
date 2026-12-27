#!/usr/bin/env node
import { execFileSync } from 'node:child_process'

export function androidPackages(scopes) {
  const packages = new Set()
  for (const name of ['release', 'debug', 'unit', 'instrumentation', 'build', 'wrapper']) {
    const modules = scopes[name]
    if (!Array.isArray(modules) || !modules.length) throw new Error('Missing Android dependencies for ' + name)
    for (const module of modules) {
      if (typeof module !== 'string' || !/^[^:\s]+:[^:\s]+:[^:\s]+$/.test(module))
        throw new Error('Invalid Maven coordinate in ' + name)
      packages.add(module)
    }
  }
  return [...packages].sort()
}

export async function checkAndroid(packages, request = fetch) {
  const queries = packages.map((id) => {
    const [group, artifact, version] = id.split(':')
    return { package: { ecosystem: 'Maven', name: group + ':' + artifact }, version }
  })
  const response = await request('https://api.osv.dev/v1/querybatch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ queries }),
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error('OSV request failed with HTTP ' + response.status)
  const { results } = await response.json()
  if (!Array.isArray(results) || results.length !== packages.length) throw new Error('Incomplete OSV response')
  const findings = []
  for (const [index, result] of results.entries()) {
    // A clean query returns {}. Reject errors, unknown shapes and partial pages.
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      Object.keys(result).some((key) => key !== 'vulns') ||
      ('vulns' in result && !Array.isArray(result.vulns))
    )
      throw new Error('Invalid or incomplete OSV result for ' + packages[index])
    for (const entry of result.vulns ?? []) {
      if (!entry?.id || typeof entry.id !== 'string') throw new Error('Missing OSV advisory ID')
      findings.push(packages[index] + ' ' + entry.id)
    }
  }
  if (findings.length) throw new Error('Android advisories\n' + findings.join('\n'))
}

async function main() {
  process.chdir(import.meta.dirname + '/..')
  for (const file of ['Cargo.lock', 'offline/Cargo.lock']) {
    console.log('Auditing ' + file)
    execFileSync('cargo', ['audit', '--file', file, '--deny', 'unsound'], { stdio: 'inherit' })
  }
  execFileSync(
    'npm',
    [
      'audit',
      '--prefix',
      'web',
      '--package-lock-only',
      '--include=dev',
      '--include=optional',
      '--audit-level=low',
    ],
    { stdio: 'inherit' },
  )
  const flags = process.env.PLANNER_GRADLE_OFFLINE === '1' ? ['--offline'] : []
  const output = execFileSync('./gradlew', [...flags, '--quiet', '--max-workers=3', ':app:advisoryDependencies'], {
    cwd: 'android',
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const prefix = 'PLANNER_DEPENDENCIES '
  const line = output.split('\n').find((line) => line.startsWith(prefix))
  if (!line) throw new Error('Missing Android dependency report')
  const packages = androidPackages(JSON.parse(line.slice(prefix.length)))
  await checkAndroid(packages)
  console.log('Checked ' + packages.length + ' Android and build dependencies against OSV')
}

if (import.meta.main) {
  main().catch((error) => {
    console.error('Release advisory check failed. ' + error.message)
    process.exitCode = 1
  })
}
