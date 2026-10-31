import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mergeAiWordDraft, hasWordTime, shiftWords, resizeWord, distributeWords, fillWordTimes, pasteWordRhythm, splitLyricWords, reconcileWords, normalizeLineWords, wordTimingStatus, placeWords, mergeWords, splitWordAt } from '../src/lib/wordTiming.ts'
import { magneticSnap, timelineWheelDelta } from '../src/lib/time.ts'
import { duplicateLyricLine } from '../src/lib/lyricRows.ts'
const bundled = await build({ entryPoints: ['src/lib/exporters.ts'], bundle: true, write: false, format: 'esm', platform: 'node' })
const { buildAss, buildLrc, buildSrt } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
const line = { id: 'one', text: '你，好🌙', startMs: 1000, endMs: 4000, source: 'manual', words: [
 {id:'a',text:'你，',startMs:200,endMs:700,review:false},
 {id:'b',text:'好🌙',startMs:1200,endMs:2100,review:false},
] }
const original = structuredClone(line)
assert.equal(timelineWheelDelta({ deltaX: 0, deltaY: -3, deltaMode: 1 }, 800), -48)
assert.equal(timelineWheelDelta({ deltaX: 120, deltaY: 2, deltaMode: 0 }, 800), 120)
assert.equal(timelineWheelDelta({ deltaX: NaN, deltaY: 1, deltaMode: 2 }, 800), 800)
{
  const units = splitLyricWords('你好世界')
  units[1] = { ...units[1], startMs: 600, endMs: 900, source: 'manual', review: false }
  const filled = fillWordTimes(units, 2000)
  assert.deepEqual(filled[1], units[1])
  assert.deepEqual(filled.map(word => [word.startMs, word.endMs]), [[0,600],[600,900],[900,1450],[1450,2000]])
  assert.equal(fillWordTimes(units, 901), units)
  const source = { ...line, text: '你好世界', startMs: 1000, endMs: 3000, words: filled }
  const target = { ...line, text: '春夏秋冬', startMs: 9000, endMs: 13000, words: undefined }
  const pasted = pasteWordRhythm(source, target)
  assert.equal(pasted.map(word => word.text).join(''), target.text)
  assert.deepEqual(pasted.map(word => [word.startMs, word.endMs]), [[0,1200],[1200,1800],[1800,2900],[2900,4000]])
  assert.equal(pasteWordRhythm(source, { ...target, text: '你好' }), null)
  assert.equal(pasteWordRhythm(source, { ...target, endMs: 9001 }), null)
  assert.equal(pasteWordRhythm({ ...source, words: units }, target), null)
  assert.equal(magneticSnap(792, [0,200], [1000], 10, 10), 800)
  assert.equal(magneticSnap(777, [0,200], [1000], 10, 10), 780)
  assert.equal(magneticSnap(1297, [0], [1300], 8, 10), 1300)
  assert.deepEqual(source.words, filled)
}
{
const units = splitLyricWords('你好世界')
const placed = placeWords(units, 1, 2, 700, 4000)
assert.deepEqual(placed.map(w => [w.startMs,w.endMs]), [[null,null],[700,1200],[1200,1700],[null,null]])
assert.deepEqual(placeWords(placed, 0, 0, 9999, 4000)[0].endMs, 700)
assert.equal(placeWords(units,0,3,0,2),units)
assert.equal(placeWords(units,0,1,NaN,4000),units)
const merged = mergeWords(placed,1,2)
assert.equal(merged[1].text,'好世')
assert.deepEqual([merged[1].startMs,merged[1].endMs],[700,1700])
const split = splitWordAt(merged,1,1,1100)
assert.equal(split.map(w=>w.text).join(''),'你好世界')
assert.equal(split[1].endMs,1100)
assert.equal(split[2].startMs,1100)
assert.notEqual(split[1].id,split[2].id)
const emoji = [{id:'e',text:'👨‍👩‍👧‍👦é你好',startMs:null,endMs:null}]
assert.deepEqual(splitWordAt(emoji,0,1).map(w=>w.text),['👨‍👩‍👧‍👦','é你好'])
assert.equal(splitWordAt(emoji,0,0),emoji)
assert.equal(splitWordAt(emoji,0,4),emoji)
}
assert.equal(wordTimingStatus(line), 'complete')
assert.equal(shiftWords(line.words, 0, 0, 9999, 3000)[0].endMs, 1200)
assert.equal(shiftWords(line.words, 0, 1, -9999, 3000)[0].startMs, 0)
assert.equal(resizeWord(line.words, 0, 'end', 9999, 3000)[0].endMs, 1200)
assert.equal(resizeWord(line.words, 0, 'end', NaN, 3000), line.words)
const joined = resizeWord(line.words, 0, 'join', 900, 3000)
assert.equal(joined[0].endMs, joined[1].startMs)
for (const text of ['我——想，见你', 'Shadow on the skyline', '在 midnight 等你🌙', '👨‍👩‍👧‍👦 é 你好', '']) {
 const units = splitLyricWords(text)
 assert.equal(units.map(w=>w.text).join(''),text)
 const timed = distributeWords(units, 4200)
 assert.ok(timed.every(hasWordTime))
 assert.equal(timed.at(-1)?.endMs ?? 4200, 4200)
}
const partial = {...line, words:resizeWord(splitLyricWords(line.text),0,'start',300,3000)}
assert.equal(wordTimingStatus(partial),'partial')
assert.throws(()=>buildAss([partial],0))
assert.ok(!buildAss([partial],0,true).includes('\\kf'))
assert.equal(wordTimingStatus({...line,endMs:2000}),'invalid')
assert.equal(wordTimingStatus({...line,words:[{...line.words[0],startMs:Infinity}]}),'invalid')
assert.equal(wordTimingStatus({...line,words:[line.words[0],{...line.words[1],startMs:500}]}),'invalid')
assert.ok(buildLrc([partial],0).includes(line.text))
assert.ok(buildSrt([partial],0).includes(line.text))
const ass=buildAss([line],0)
assert.ok(ass.includes('{\\k20}{\\kf50}你，{\\k50}{\\kf90}好🌙'))
assert.ok(buildAss([{...line,words:undefined}],0).includes(',,你，好🌙'))
assert.ok(buildAss([line],-1500).includes('{\\kf20}你，{\\k50}{\\kf90}好🌙'))
const copy=duplicateLyricLine([line],line.id,'copy')[1]
assert.notEqual(copy.words,line.words)
assert.notEqual(copy.words[0].id,line.words[0].id)
copy.words[0].startMs=99
assert.deepEqual(line,original)
const restored=normalizeLineWords(JSON.parse(JSON.stringify(line)))
assert.deepEqual(restored.words.map(w=>[w.text,w.startMs,w.endMs]),line.words.map(w=>[w.text,w.startMs,w.endMs]))
const changed=reconcileWords(line.words,'你，真好🌙')
assert.equal(changed.map(w=>w.text).join(''),'你，真好🌙')
assert.equal(changed[0].startMs,200)
assert.equal(changed[1].startMs,null)
assert.equal(changed[2].startMs,1200)
assert.deepEqual(reconcileWords(line.words,line.text),line.words)
console.log('Word timing: editing bounds, segmentation, source preservation, copy, roundtrip, partial export gates and exact ASS gaps passed')

const merged = [{id:'merged',text:'你好',startMs:100,endMs:500}]
assert.equal(reconcileWords(merged,'你好啊')[0].endMs,500)
assert.equal(reconcileWords(line.words,'你，好🌙你，')[0].startMs,200)
assert.equal(wordTimingStatus({...line,words:splitLyricWords(line.text)}),'none')

assert.equal(wordTimingStatus({...line,words:shiftWords(line.words,0,0,1000,3000)}),'complete')
assert.equal(wordTimingStatus({...line,words:line.words.map(w=>({...w,source:'manual',review:true}))}),'complete')
assert.equal(wordTimingStatus({...line,words:distributeWords(line.words,3000)}),'review')

const separated = [line.words[0], {id:'gap',text:'',startMs:null,endMs:null}, line.words[1]]
assert.equal(shiftWords(separated,0,0,9999,3000)[0].endMs,1200)
assert.equal(resizeWord(separated,0,'end',9999,3000)[0].endMs,1200)
assert.equal(resizeWord(separated,2,'start',0,3000)[2].startMs,700)
assert.equal(placeWords(separated,1,1,100,3000)[1].startMs,700)

let typed = splitLyricWords('你好世界 ')
for (const suffix of ['H','He','Hel','Hell','Hello','Hello ','Hello W','Hello Wo','Hello Wor','Hello Worl','Hello World']) typed = reconcileWords(typed, '你好世界 ' + suffix)
assert.deepEqual(typed.map(w=>w.text), ['你','好','世','界 ','Hello ','World'])
assert.equal(placeWords(typed,4,4,1000,5000)[4].text,'Hello ')

// AI candidates preserve existing edits and reject ambiguous or conflicting data.
{
  const base = { id: 'ai', text: '你好', startMs: 1000, endMs: 4000, source: 'manual', words: splitLyricWords('你好') }
  base.words[0] = { ...base.words[0], startMs: 100, endMs: 500, source: 'manual', review: false }
  const returned = base.words.map((word, i) => ({ ...word, startMs: i * 1000, endMs: i * 1000 + 800 }))
  const snapshot = structuredClone(base)
  const result = mergeAiWordDraft(base, returned)
  assert.deepEqual(result[0], base.words[0])
  assert.equal(result[1].source, 'ai')
  assert.equal(result[1].review, true)
  assert.deepEqual(base, snapshot)
  assert.throws(() => mergeAiWordDraft(base, returned.slice(1)))
  assert.throws(() => mergeAiWordDraft(base, returned.map(w => ({...w, text:'错'}))))
  assert.throws(() => mergeAiWordDraft(base, returned.map(w => ({...w, endMs:5000}))))
  assert.throws(() => mergeAiWordDraft(base, returned.map((w,i) => i ? {...w,startMs:300} : {...w,endMs:200})))
}

{
  const base = {id:'replace',text:'你好',startMs:0,endMs:2000,source:'manual',words:distributeWords(splitLyricWords('你好'),2000)}
  const before = structuredClone(base)
  const returned = base.words.map((word,i)=>({...word,startMs:i*400,endMs:i*400+300}))
  const replaced = mergeAiWordDraft(base,returned,true)
  assert.deepEqual(replaced.map(w=>[w.startMs,w.endMs]),[[0,300],[400,700]])
  assert.ok(replaced.every(w=>w.source==='ai'&&w.review))
  assert.deepEqual(base,before,'regeneration must not overwrite original before applying')
  assert.deepEqual(mergeAiWordDraft(base,returned),base.words,'fill-only mode preserves placed words')
}
