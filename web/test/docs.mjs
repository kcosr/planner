// Check the published schema catalog against this executable and follow local
// Markdown links in both Git checkouts and source-only exports.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import GitHubSlugger from 'github-slugger'
import { toString } from 'mdast-util-to-string'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

const root = fileURLToPath(new URL('../../', import.meta.url))
const binary = process.env.PLANNER_BINARY ?? join(root, 'target/debug/planner')
const schema = execFileSync(binary, ['schema'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
assert.equal(
  schema === readFileSync(join(root, 'docs/tools.json'), 'utf8'),
  true,
  'Refresh docs/tools.json with planner schema',
)
const catalog = JSON.parse(schema)
const source = unified().use(remarkParse).use(remarkGfm)
const anchors = new Map()
const links = []
function collect(file) {
  const doc = source.parse(readFileSync(file, 'utf8'))
  const ids = new Set()
  const slugger = new GitHubSlugger()
  function walk(node) {
    if (node.type === 'heading') ids.add(slugger.slug(toString(node)))
    if (node.url != null && !/^[a-z][a-z0-9+.-]*:/i.test(node.url)) links.push([file, node.url])
    // The README uses HTML for its navigation, theme-aware calendar and phone screenshots.
    if (file === join(root, 'README.md') && node.type === 'html') {
      for (const [, url] of node.value.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g)) {
        if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) links.push([file, url])
      }
    }
    if (node.type === 'code' && node.lang === 'json') JSON.parse(node.value)
    for (const child of node.children ?? []) walk(child)
  }
  walk(doc)
  anchors.set(file, ids)
}
for (const dir of ['', 'design', 'docs']) {
  const path = join(root, dir)
  for (const file of readdirSync(path).filter((f) => f.endsWith('.md'))) collect(join(path, file))
}
for (const [file, url] of links) {
  const [target, anchor] = decodeURIComponent(url).split('#')
  const dest = target ? resolve(dirname(file), target) : file
  const info = relative(root, file) + ' → ' + url
  assert.ok(!relative(root, dest).startsWith('..') && statSync(dest, { throwIfNoEntry: false }), info)
  if (anchor && dest.endsWith('.md')) assert.ok(anchors.get(dest)?.has(anchor), info)
}
const reference = readFileSync(join(root, 'design/mcp.md'), 'utf8')
for (const { name } of catalog.tools)
  assert.ok(reference.includes('`' + name + '`'), name + ' missing in MCP reference')
console.log(
  'Verified ' +
    anchors.size +
    ' documents, ' +
    links.length +
    ' local links and ' +
    catalog.tools.length +
    ' published tool contracts',
)
