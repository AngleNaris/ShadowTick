import assert from 'node:assert/strict'
import {
  findTimingConflictIds,
  isValidTimingRange,
  retainValidTimedIds,
} from '../src/lib/time.ts'

const lines = [
  { id: '15', startMs: 60_480 },
  { id: '16', startMs: 64_330 },
  { id: '17', startMs: 67_040 },
  { id: '18', startMs: 70_910 },
  { id: '19', startMs: 73_160 },
]
const timedIds = new Set(lines.map((line) => line.id))

assert.deepEqual(
  [...findTimingConflictIds(lines.map((line) => ({ ...line, endMs: line.startMs + 1000 })), timedIds)],
  [],
)

const conflictingLines = lines.map((line) =>
  line.id === '17'
    ? { ...line, startMs: 64_000, endMs: 65_000 }
    : { ...line, endMs: line.startMs + 1000 },
)
assert.deepEqual(
  [...findTimingConflictIds(conflictingLines, timedIds)],
  ['17'],
)

const overlappingDraft = [
  { id: '29', startMs: 159_080, endMs: 161_170 },
  { id: '30', startMs: 160_900, endMs: 164_540 },
  { id: '31', startMs: 164_540, endMs: 166_000 },
]
const overlappingIds = new Set(overlappingDraft.map((line) => line.id))
assert.deepEqual([...findTimingConflictIds(overlappingDraft, overlappingIds)], ['30'])
assert.deepEqual(
  [...findTimingConflictIds(overlappingDraft.slice(1), new Set(['30', '31']))],
  [],
)

assert.equal(isValidTimingRange({ startMs: 64_598, endMs: 65_080 }, 231_920), true)
assert.equal(isValidTimingRange({ startMs: 231_920, endMs: 64_598 }, 231_920), false)
assert.equal(isValidTimingRange({ startMs: 64_598, endMs: 64_598 }), false)
assert.equal(isValidTimingRange({ startMs: Number.NaN, endMs: 65_080 }), false)
assert.equal(isValidTimingRange({ startMs: 230_000, endMs: 232_000 }, 231_920), false)

const damagedProjectLines = [
  { id: '30', startMs: 312_560, endMs: 164_540, source: 'ai' },
  { id: '31', startMs: 312_560, endMs: 312_560, source: 'ai' },
  { id: '32', startMs: 312_560, endMs: 169_677.36, source: 'ai' },
  { id: '33', startMs: 169_677.36, endMs: 170_376, source: 'ai' },
]
assert.deepEqual(
  [...retainValidTimedIds(damagedProjectLines, new Set(['30', '31', '32', '33']), 312_560)],
  ['33'],
)
assert.deepEqual(
  [...retainValidTimedIds(damagedProjectLines, new Set(['missing']), 312_560)],
  [],
)

console.log('timing conflict checks passed')
