import assert from 'node:assert/strict'
import { computeMediaAnalysis } from '../src/lib/mediaAnalysisCore.ts'

const sampleRate = 8_192
const left = Float32Array.from({ length: sampleRate }, (_, index) =>
  Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.5,
)
const right = Float32Array.from(left, (sample) => sample * 0.75)
const analysis = computeMediaAnalysis([left, right], sampleRate, 64, 16, 8)

assert.equal(analysis.waveform.length, 2)
assert.equal(analysis.waveform[0].length, 64)
assert.equal(analysis.spectrum.length, 16)
assert.equal(analysis.spectrum[0].length, 8)
assert.equal(
  analysis.spectrum.flat().every((value) => Number.isFinite(value) && value >= 0 && value <= 1),
  true,
)

console.log('media analysis checks passed')
