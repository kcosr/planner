import test from 'node:test'
import assert from 'node:assert/strict'
import { joinNote, linkMatches, noteFromShare, sameLink, sharedFields } from '../src/links.ts'

test('Android browser shares keep a single link and prefer the supplied title', () => {
  const url = 'https://example.test/path_(test)?q=a%20b&ref=two#here'
  assert.deepEqual(sharedFields('Article', url), { title: 'Article', url, notes: '' })
  assert.deepEqual(sharedFields('', 'Article\r\n' + url), { title: 'Article', url, notes: '' })
  assert.deepEqual(sharedFields(url, url), { title: 'example.test', url, notes: '' })
  assert.deepEqual(sharedFields('Article', 'Article\n' + url + '\nMore text'), {
    title: 'Article',
    url,
    notes: 'More text',
  })
  assert.deepEqual(sharedFields('', 'https://example.test/file\uFEFF'), {
    title: 'example.test',
    url: 'https://example.test/file\uFEFF',
    notes: '',
  })
})

test('plain text keeps details, long titles and non-web addresses intact', () => {
  assert.deepEqual(sharedFields('', 'Send report\nAsk about Wednesday'), {
    title: 'Send report',
    url: '',
    notes: 'Ask about Wednesday',
  })
  assert.deepEqual(sharedFields('Notes', 'javascript:example()\nfile:///readme'), {
    title: 'Notes',
    url: '',
    notes: 'javascript:example()\nfile:///readme',
  })
  const long = '🥭'.repeat(105)
  assert.deepEqual(sharedFields('', long), { title: '🥭'.repeat(99) + '…', url: '', notes: long })
})

test('a URL within a sentence leaves the original and any other links readable', () => {
  const text = 'Look here (https://example.test/new)\nAlso https://example.test/old.'
  assert.deepEqual(sharedFields('', text), { title: 'Look here', url: 'https://example.test/new', notes: text })
  assert.deepEqual(sharedFields('Read', 'https://\nhttps://example.test'), {
    title: 'Read',
    url: 'https://example.test',
    notes: 'https://',
  })
})

test('an embedded link keeps balanced parentheses and leaves sentence punctuation out of the title', () => {
  const url = 'https://example.test/wiki/Mercury_(planet)'
  for (const notes of ['Read (' + url + ').', 'Read ' + url + '.', 'Read – ' + url]) {
    assert.deepEqual(sharedFields('', notes), { title: 'Read', url, notes })
  }
})

test('a second shared link stays in notes and is never used as the task title', () => {
  const url = 'https://first.test/one'
  const notes = 'https://second.test/two'
  assert.deepEqual(sharedFields('', url + '\n' + notes), { title: 'first.test', url, notes })
})

test('a separator before a shared URL is omitted while title punctuation stays', () => {
  const url = 'https://example.test/post'
  for (const separator of [':', ',', ';', '—', '-']) {
    const notes = 'Check this out' + separator + ' ' + url
    assert.deepEqual(sharedFields('', notes), { title: 'Check this out', url, notes })
  }
  for (const title of ['Read this!', 'Worth it?', 'Version 2.']) {
    const notes = title + ' ' + url
    assert.deepEqual(sharedFields('', notes), { title, url, notes })
  }
})

// Keep these cases in step with the unit test in src/links.rs.
test('only spellings of the same address count as the same link', () => {
  assert.ok(sameLink('https://Example.test:443', 'https://example.test'))
  assert.ok(sameLink('https://example.test/', 'HTTPS://EXAMPLE.TEST'))
  const link = 'https://example.test/Read?a=1&b=2#top'
  assert.ok(sameLink(link, 'https://EXAMPLE.test/Read?a=1&b=2#top'))
  for (const other of [
    '',
    undefined,
    'http://example.test/Read?a=1&b=2#top',
    'https://www.example.test/Read?a=1&b=2#top',
    'https://example.test/read?a=1&b=2#top',
    'https://example.test/Read/?a=1&b=2#top',
    'https://example.test/Read?b=2&a=1#top',
    'https://example.test/Read?a=1&b=2',
    'https://example.test/Read?a=1&b=2#end',
  ])
    assert.equal(sameLink(link, other), false, other)
  assert.equal(sameLink('', ''), false)
  assert.equal(sameLink('not a link', 'not a link'), false)
})

test('matching tasks list open work first and leave out appointments', () => {
  const url = 'https://example.test/post'
  const row = (id: string, fields = {}) => ({
    id,
    revision: 1,
    title: id,
    url,
    event: false,
    done: false,
    ...fields,
  })
  const items = [
    row('done', { done: true, revision: 9 }),
    row('older'),
    row('meeting', { event: true }),
    row('newer', { revision: 5 }),
    row('elsewhere', { url: url + '?page=2' }),
    row('unlinked', { url: '' }),
  ]
  assert.deepEqual(
    linkMatches(items, url).map((i) => i.id),
    ['newer', 'older', 'done'],
  )
  assert.deepEqual(linkMatches(items, ''), [])
  assert.equal(items[0].id, 'done')
})

test('a proposed note keeps shared text that the saved task lacks and repeats nothing', () => {
  const url = 'https://example.test/post'
  const task = { title: 'Article', notes: 'Read by Friday' }
  const note = (subject: string, text: string, saved = task) => noteFromShare(sharedFields(subject, text), saved)
  assert.equal(note('', url), '')
  assert.equal(note('Article', url), '')
  assert.equal(note('New headline', url), 'New headline')
  assert.equal(note('New headline', url + '\nA quote'), 'New headline\n\nA quote')
  assert.equal(note('', 'A quote ' + url), 'A quote ' + url)
  assert.equal(note('', url + '\nRead by Friday'), '')
  assert.equal(note('Article', url + '\napproved', { ...task, notes: 'unapproved' }), 'approved')
  assert.equal(note('Article', url + '\napproved', { ...task, notes: 'First\r\napproved\r\nLast' }), '')
  assert.equal(note('approved', url + '\nunapproved', { ...task, notes: 'unapproved' }), 'approved')
  assert.equal(note('approved', url + '\nunapproved'), 'approved\n\nunapproved')
  assert.equal(note('approved', url + '\nIntro\napproved'), 'Intro\napproved')
  const long = 'x'.repeat(130)
  assert.equal(note('', long + '\n' + url), long)
})

test('an unfinished note joins the draft without losing or repeating a line', () => {
  assert.equal(joinNote('', 'Mine'), 'Mine')
  assert.equal(joinNote('A quote', 'Mine'), 'A quote\n\nMine')
  assert.equal(joinNote('A quote\n', '  Mine'), 'A quote\n\n  Mine')
  assert.equal(joinNote('A quote', 'Headline\n\nA quote\n- [ ] Check'), 'Headline\n\nA quote\n- [ ] Check')
  assert.equal(joinNote('First\nMine\nLast', 'Mine'), 'First\nMine\nLast')
  // Part of a longer line is not the same note.
  assert.equal(joinNote('Call Bob', 'Call'), 'Call Bob\n\nCall')
})
