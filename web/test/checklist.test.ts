import test from 'node:test'
import assert from 'node:assert/strict'
import {
  missingText,
  moveStep,
  progress,
  progressLabel,
  readSteps,
  writeSteps,
  splitStep,
  stepCommands,
  tidy,
  type RawStep,
  type Step,
} from '../src/checklist.ts'

const saved = (ids: string): RawStep[] =>
  [...ids].map((id, k) => ({ id, revision: k + 1, title: id, done: false, order: (k + 1) * 1024 }))
const names = (steps: { id: string }[]) => steps.map((s) => s.id).join('')
const added = (id: string): Step => ({ id, title: id, done: false })

// The same rules as the server: a neighbor must exist when a command runs.
function apply(before: RawStep[], commands: ReturnType<typeof stepCommands>) {
  const steps = readSteps(before)
  for (const { name, arguments: a } of commands) {
    const index = steps.findIndex((s) => s.id === a.id)
    assert.equal(index < 0, name === 'create_step', name)
    const step = steps[index] ?? { id: String(a.id), title: String(a.title), done: false }
    if (index >= 0) assert.equal(a.expected_revision, before.find((s) => s.id === a.id)?.revision ?? 0)
    if (name === 'delete_step') steps.splice(index, 1)
    else if (name === 'rename_step') step.title = String(a.title)
    else if (name === 'complete_step' || name === 'reopen_step') step.done = name === 'complete_step'
    else {
      if (index >= 0) steps.splice(index, 1)
      const at = steps.findIndex((s) => s.id === (a.before ?? a.after))
      assert.ok(at >= 0 || (!a.before && !a.after), 'missing neighbor')
      steps.splice(at < 0 ? steps.length : at + (a.after ? 1 : 0), 0, step)
    }
  }
  return steps
}

function* orders(ids: string): Generator<string> {
  if (!ids) yield ''
  for (const id of ids) for (const rest of orders(ids.replace(id, ''))) yield id + rest
}

test('any rearrangement, addition and removal is reproduced by its own commands', () => {
  const before = saved('ABCD')
  for (const kept of ['ABCD', 'ABC', 'BD', 'C', ''])
    for (const ids of orders(kept + 'X')) {
      const after = [...ids].map((id) => readSteps(before).find((s) => s.id === id) ?? added(id))
      const commands = stepCommands('task', before, after)
      assert.equal(names(apply(before, commands)), ids)
      assert.equal(commands.filter((c) => c.name === 'delete_step').length, 4 - kept.length)
    }
})

test('a change names only the steps it touches', () => {
  const before = saved('ABCD')
  const steps = readSteps(before)
  assert.deepEqual(stepCommands('task', before, steps), [])
  assert.deepEqual(stepCommands('task', before, moveStep(steps, 'D', 1)), [
    { name: 'reorder_step', arguments: { id: 'D', expected_revision: 4, after: 'A' } },
  ])
  assert.deepEqual(stepCommands('task', before, moveStep(steps, 'A', 3)), [
    { name: 'reorder_step', arguments: { id: 'A', expected_revision: 1 } },
  ])
  assert.deepEqual(stepCommands('task', before, [...steps, { ...added('X'), done: true }]), [
    { name: 'create_step', arguments: { task_id: 'task', id: 'X', title: 'X' } },
    { name: 'complete_step', arguments: { id: 'X', expected_revision: 0 } },
  ])
  const renamed = steps.map((s) => (s.id === 'B' ? { ...s, title: 'b', done: true } : s))
  assert.deepEqual(stepCommands('task', before, renamed), [
    { name: 'rename_step', arguments: { id: 'B', expected_revision: 2, title: 'b' } },
    { name: 'complete_step', arguments: { id: 'B', expected_revision: 2 } },
  ])
  assert.deepEqual(
    stepCommands(
      'task',
      saved('A').map((s) => ({ ...s, done: true })),
      readSteps(saved('A')),
    ),
    [{ name: 'reopen_step', arguments: { id: 'A', expected_revision: 1 } }],
  )
})

test('line breaks split a step and a pasted list becomes one step per line', () => {
  let n = 0
  const id = () => 'new' + ++n
  const steps = [added('A'), added('B'), { id: 'end', title: '', done: false }]
  const split = (at: string, text: string) => {
    n = 0
    const next = splitStep(steps, at, text, 'end', id)
    return [next.steps.map((s) => s.title), next.focus]
  }
  assert.deepEqual(split('A', 'Pack\nbags'), [['Pack', 'bags', 'B', ''], 'new1'])
  assert.deepEqual(split('A', 'A\n'), [['A', '', 'B', ''], 'new1'])
  assert.deepEqual(split('B', 'B\n'), [['A', 'B', ''], 'end'])
  assert.deepEqual(split('A', '\nA'), [['', 'A', 'B', ''], 'A'])
  assert.deepEqual(split('B', 'one\r\n\r\ntwo\nthree\n'), [['A', 'one', 'two', 'three', ''], 'new2'])
})

test('progress counts checked steps and empty rows are never saved', () => {
  const steps: Step[] = [
    { ...added(' A '), done: true },
    { id: 'blank', title: '  ', done: true },
    { ...added('B'), revision: 4 },
  ]
  assert.deepEqual(tidy(steps, []), [{ ...added(' A '), title: 'A', done: true }, steps[2]])
  // The draft shows the same totals before the empty row is dropped.
  for (const shown of [steps, tidy(steps, [])]) {
    assert.equal(progress(shown), '1/2')
    assert.equal(progressLabel(shown), '1 of 2 done')
  }
  assert.equal(progress([steps[1]]), '0/0')
  assert.equal(missingText(steps), false)
  assert.equal(missingText([{ ...steps[2], title: ' ' }]), true)
})

test('a step left alone keeps its exact text through an unrelated save', () => {
  const before = saved('ABC').map((s) => ({ ...s, title: '  ' + s.id + '\t' }))
  const steps = readSteps(before)
  assert.deepEqual(stepCommands('task', before, tidy(steps, steps)), [])
  const edited = steps.map((s) => (s.id === 'B' ? { ...s, title: ' b ' } : s))
  assert.deepEqual(stepCommands('task', before, tidy(moveStep(edited, 'C', 0), steps)), [
    { name: 'reorder_step', arguments: { id: 'C', expected_revision: 3, before: 'A' } },
    { name: 'rename_step', arguments: { id: 'B', expected_revision: 2, title: 'b' } },
  ])
})

test('an adjacent move identifies the dragged step in both directions', () => {
  const before = saved('ABCDE')
  const draft = readSteps(before)
  for (const [id, index, after] of [
    ['C', 1, 'A'],
    ['B', 2, 'C'],
  ] as const) {
    const moved = moveStep(draft, id, index)
    const commands = stepCommands('task', before, writeSteps(moved, before))
    assert.deepEqual(commands, [
      { name: 'reorder_step', arguments: { id, expected_revision: id === 'C' ? 3 : 2, after } },
    ])
    assert.equal(names(apply(before, commands)), 'ACBDE')
    assert.deepEqual(stepCommands('task', before, moveStep(moved, id, id === 'C' ? 2 : 1)), [])
  }
})

test('a large checklist edit with no moves only sends the modified step', () => {
  const before = Array.from({ length: 10000 }, (_, k) => ({
    id: String(k),
    order: k,
    revision: 1,
    done: false,
    title: 'Step',
  }))
  const draft = readSteps(before)
  draft[8000].done = true
  assert.deepEqual(stepCommands('task', before, draft), [
    { name: 'complete_step', arguments: { id: '8000', expected_revision: 1 } },
  ])
})
