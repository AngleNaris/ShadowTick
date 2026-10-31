import assert from 'node:assert/strict'
import { duplicateLyricLine, moveLyricLine } from '../src/lib/lyricRows.ts'
import { trackPointerDrag } from '../src/lib/pointerDrag.ts'
import { build } from 'esbuild'

const lines = ['a', 'b', 'c'].map((id, i) => ({ id, text: id, startMs: i * 1000, endMs: i * 1000 + 500, source: 'manual' }))
const copy = duplicateLyricLine(lines, 'b', 'copy')
assert.deepEqual(copy.map(x => x.id), ['a', 'b', 'copy', 'c'])
assert.deepEqual(copy[2], { ...lines[1], id: 'copy' })
assert.notEqual(copy[2], lines[1])
assert.deepEqual(moveLyricLine(lines, 'a', 'c', true).map(x => x.id), ['b', 'c', 'a'])
assert.deepEqual(moveLyricLine(lines, 'c', 'a', false).map(x => x.id), ['c', 'a', 'b'])
assert.equal(moveLyricLine(lines, 'a', 'a', false), lines)
assert.equal(moveLyricLine(lines, 'missing', 'a', false), lines)
assert.equal(moveLyricLine(lines, 'a', 'b', false), lines)
assert.deepEqual(lines.map(x => x.id), ['a', 'b', 'c'])

globalThis.window = new EventTarget()
let frame
globalThis.requestAnimationFrame = fn => { frame = fn; return 1 }
globalThis.cancelAnimationFrame = () => { frame = undefined }
const send = (type, x, pointerId = 7) => {
  const event = new Event(type)
  Object.assign(event, { clientX: x, pointerId })
  window.dispatchEvent(event)
}
const moves = [], ends = []
trackPointerDrag(7, event => moves.push(event.clientX), cancelled => ends.push(cancelled))
for (let i = 0; i < 100; i++) send('pointermove', i)
assert.equal(moves.length, 0)
frame()
assert.deepEqual(moves, [99])
send('pointerup', 120, 8)
assert.deepEqual(ends, [])
send('pointerup', 121)
assert.deepEqual(moves, [99, 121])
assert.deepEqual(ends, [false])
send('pointermove', 200)
assert.equal(frame, undefined)
const cancel = trackPointerDrag(7, () => assert.fail('cancel must not commit pending input'), value => ends.push(value))
send('pointermove', 300)
window.dispatchEvent(new Event('blur'))
cancel()
assert.deepEqual(ends, [false, true])
const bundle = await build({ entryPoints: ['src/lib/mediaScrub.ts'], bundle: true, write: false, format: 'esm', platform: 'node' })
const { beginMediaScrub } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)
for (const playing of [false,true]) {
  const media = { currentTime: 1, paused: !playing, play() { this.paused=false; return Promise.resolve() }, pause() { this.paused=true } }
  const positions=[]
  const opts={media,playing,position:x=>x*10,seek:(ms,sync=true)=>{media.currentTime=ms/1000;positions.push([ms,sync])},onPlaying:()=>{},onFinish:()=>{}}
  beginMediaScrub({pointerId:7,clientX:100},opts)
  send('pointermove',120);frame();send('pointerup',140)
  assert.deepEqual(positions.at(-1),[1400,true])
  assert.equal(media.paused,!playing)
  const cancelScrub=beginMediaScrub({pointerId:7,clientX:200},opts)
  cancelScrub()
  assert.equal(media.currentTime,1.4)
  assert.equal(media.paused,!playing)
}
console.log('Lyric duplicate/reorder and pointer coalescing/release/cancellation checks passed')
