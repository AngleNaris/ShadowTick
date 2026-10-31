import assert from 'node:assert/strict'
import { playbackLineAt } from '../src/lib/playbackClock.ts'

const lines = [100, 251, 390].map((startMs, index) => ({ line: { id: String(index), startMs } }))
assert.equal(playbackLineAt(lines, 99), undefined)
assert.equal(playbackLineAt(lines, 250.9), '0')
assert.equal(playbackLineAt(lines, 251), '1')
assert.equal(playbackLineAt(lines, 400), '2')
assert.equal(playbackLineAt(lines, 120), '0', 'backward seek must switch immediately')
assert.equal(playbackLineAt([], 1000), undefined)
console.log('Playback boundary, backward seek and empty timeline passed')
