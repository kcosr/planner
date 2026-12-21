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
