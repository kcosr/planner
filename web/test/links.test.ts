import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedFields } from '../src/links.ts'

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
