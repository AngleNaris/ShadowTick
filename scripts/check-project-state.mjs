import assert from 'node:assert/strict'
import { analysisNeedsStreaming, checkedLines, createSaveQueue, exportIssue } from '../src/lib/projectState.ts'
import { retainValidTimedIds } from '../src/lib/time.ts'

const line = { id: 'long', text: '保留', startMs: 190000, endMs: 192000 }
const timed = new Set([line.id])
const empty = new Set()
assert.match(exportIssue([], empty, empty), /导入/)
assert.match(exportIssue([line], empty, empty), /打轴/)
assert.match(exportIssue([line], timed, timed), /重叠/)
assert.match(exportIssue([line], timed, empty, 180000), /超出/)
assert.equal(exportIssue([line], retainValidTimedIds([line], timed), empty, 240000), '')
assert.throws(() => checkedLines([line, line]))
assert.throws(() => checkedLines([{ id: 'x' }]))
assert.equal(analysisNeedsStreaming(1, 3600), true)
assert.equal(analysisNeedsStreaming(1024 ** 3, 5), true)
assert.equal(analysisNeedsStreaming(1024, 0), true)
assert.equal(analysisNeedsStreaming(1024, 5), false)
let release, fail = false
const values = []
const queue = createSaveQueue(async value => {
  values.push(value)
  if (value === 1) await new Promise(resolve => { release = resolve })
  if (fail) throw Error('quota')
}, () => assert.fail('unexpected background failure'), 10)
queue.schedule(1)
const flush = queue.flush()
queue.schedule(2)
queue.schedule(3)
release()
await Promise.all([flush, queue.flush()])
assert.deepEqual(values, [1, 3])
fail = true
queue.schedule(4)
await assert.rejects(queue.flush(), /quota/)
assert.ok(queue.dirty)
fail = false
await queue.flush()
assert.equal(queue.dirty, false)
assert.deepEqual(values, [1, 3, 4, 4])
queue.schedule(5)
await new Promise(resolve => setTimeout(resolve, 25))
assert.equal(values.at(-1), 5)
console.log('Project validation, duration, streaming budget and bounded autosave passed')
