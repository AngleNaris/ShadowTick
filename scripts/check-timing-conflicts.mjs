import assert from 'node:assert/strict'
import { build } from 'esbuild'
import {
  findTimingConflictIds,
  isValidTimingRange,
  retainValidTimedIds,
} from '../src/lib/time.ts'

const parserBundle = await build({ entryPoints: ['src/lib/parsers.ts'], bundle: true, write: false, format: 'esm', platform: 'node' })
const { parseLrc, parseImportedFile, parseLyricsText, restoreLrcTiming } = await import(`data:text/javascript;base64,${Buffer.from(parserBundle.outputFiles[0].text).toString('base64')}`)
const denseLrc = '[01:07.85]有些房间从没有署名\n[01:09.44]有些记忆只留下外形\n[01:11.16]你把沉默逐句译清\n[01:12.62]以为真相总会有回应'
for (const parsed of [parseLrc(denseLrc), parseImportedFile('song.lrc',denseLrc),parseLyricsText(denseLrc)]) {
  assert.deepEqual([...findTimingConflictIds(parsed,new Set(parsed.map(l=>l.id)))],[])
  assert.equal(parsed[0].endMs,parsed[1].startMs)
}
const reportedLrc = '[01:14.25]可人不是待读取的指令\n[01:15.72]也不是供你校准的模型\n[01:17.62]它把我的名字写进终端\n[01:19.94]别替它补完'
for (const parsed of [parseImportedFile('reported.lrc', reportedLrc), parseLyricsText(reportedLrc)]) {
  const validIds = retainValidTimedIds(parsed, new Set(parsed.map(line => line.id)))
  assert.equal(findTimingConflictIds(parsed, validIds).size, 0)
  assert.deepEqual(parsed.slice(0, -1).map(line => line.endMs), parsed.slice(1).map(line => line.startMs))
}
const simultaneous = parseLrc('[00:01.00]a\n[00:01.00]b\n[00:02.00]c')
const legacy = parseLrc(reportedLrc).map(line => ({ ...line, endMs: line.startMs + 2600 }))
assert.ok(findTimingConflictIds(legacy, new Set(legacy.map(line => line.id))).size > 0)
const restored = restoreLrcTiming(legacy, reportedLrc)
assert.equal(findTimingConflictIds(restored, new Set(restored.map(line => line.id))).size, 0)
assert.deepEqual(restored.map(line => line.id), legacy.map(line => line.id))
assert.equal(restoreLrcTiming(restored, reportedLrc), restored)
const edited = legacy.map((line, index) => index ? line : { ...line, endMs: line.startMs + 1000 })
assert.equal(restoreLrcTiming(edited, reportedLrc), edited)
assert.equal(restoreLrcTiming(legacy, 'plain lyrics'), legacy)
assert.equal(simultaneous[0].endMs,2000)
assert.equal(findTimingConflictIds(simultaneous,new Set(simultaneous.map(l=>l.id))).size,1)
const repeated = parseLrc('[00:03.00][00:01.00]repeat\n[00:02.00]\n[00:04.00]end')
assert.deepEqual(repeated.map(l=>[l.startMs,l.endMs]),[[1000,2000],[2000,3000],[3000,4000],[4000,6600]])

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
