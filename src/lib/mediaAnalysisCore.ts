import type { WaveformChannels, WaveformPeak } from '../types'

export interface MediaAnalysis {
  waveform: WaveformChannels
  spectrum: number[][]
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max)

const calculateFftMagnitudes = (
  channel: Float32Array,
  center: number,
  windowSize: number,
) => {
  const real = new Float64Array(windowSize)
  const imaginary = new Float64Array(windowSize)
  const start = center - Math.floor(windowSize / 2)

  for (let index = 0; index < windowSize; index += 1) {
    const sourceIndex = start + index
    const sample =
      sourceIndex >= 0 && sourceIndex < channel.length ? channel[sourceIndex] : 0
    const window =
      0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, windowSize - 1))
    real[index] = sample * window
  }

  for (let index = 1, reversed = 0; index < windowSize; index += 1) {
    let bit = windowSize >> 1
    for (; reversed & bit; bit >>= 1) reversed ^= bit
    reversed ^= bit
    if (index < reversed) {
      const value = real[index]
      real[index] = real[reversed]
      real[reversed] = value
    }
  }

  for (let length = 2; length <= windowSize; length <<= 1) {
    const angle = (-2 * Math.PI) / length
    const baseReal = Math.cos(angle)
    const baseImaginary = Math.sin(angle)
    for (let offset = 0; offset < windowSize; offset += length) {
      let phaseReal = 1
      let phaseImaginary = 0
      for (let index = 0; index < length / 2; index += 1) {
        const even = offset + index
        const odd = even + length / 2
        const oddReal = real[odd] * phaseReal - imaginary[odd] * phaseImaginary
        const oddImaginary =
          real[odd] * phaseImaginary + imaginary[odd] * phaseReal
        real[odd] = real[even] - oddReal
        imaginary[odd] = imaginary[even] - oddImaginary
        real[even] += oddReal
        imaginary[even] += oddImaginary
        const nextPhaseReal =
          phaseReal * baseReal - phaseImaginary * baseImaginary
        phaseImaginary = phaseReal * baseImaginary + phaseImaginary * baseReal
        phaseReal = nextPhaseReal
      }
    }
  }

  return Array.from({ length: windowSize / 2 }, (_, index) =>
    Math.hypot(real[index], imaginary[index]),
  )
}

export const computeMediaAnalysis = (
  channels: readonly Float32Array[],
  sampleRate: number,
  waveformBins = 32_768,
  spectrumColumns = 6_144,
  spectrumBands = 112,
): MediaAnalysis => {
  if (!channels.length || !channels[0].length || sampleRate <= 0) {
    throw new Error('媒体没有可分析的音频声道')
  }

  const waveform = channels.map((channel) =>
    Array.from({ length: waveformBins }, (_, index): WaveformPeak => {
      const start = Math.floor((index / waveformBins) * channel.length)
      const end = Math.max(
        start + 1,
        Math.min(
          channel.length,
          Math.ceil(((index + 1) / waveformBins) * channel.length),
        ),
      )
      let minimum = 1
      let maximum = -1
      for (let cursor = start; cursor < end; cursor += 1) {
        const sample = channel[cursor]
        minimum = Math.min(minimum, sample)
        maximum = Math.max(maximum, sample)
      }
      return [minimum, maximum]
    }),
  )
  const analysisChannel =
    channels.length === 1
      ? channels[0]
      : Float32Array.from(
          { length: channels[0].length },
          (_, index) =>
            channels.reduce(
              (sum, channel) => sum + (channel[index] ?? 0),
              0,
            ) / channels.length,
        )
  const windowSize = 2_048
  const minFrequency = 35
  const maxFrequency = Math.min(20_000, sampleRate / 2)
  const minimumDb = -96
  const windowGain = Array.from({ length: windowSize }, (_, index) =>
    0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, windowSize - 1)),
  ).reduce((sum, value) => sum + value, 0)
  const spectrum = Array.from({ length: spectrumColumns }, (_, columnIndex) => {
    const center = Math.round(
      (columnIndex / Math.max(1, spectrumColumns - 1)) *
        Math.max(0, analysisChannel.length - 1),
    )
    const magnitudes = calculateFftMagnitudes(analysisChannel, center, windowSize)
    return Array.from({ length: spectrumBands }, (_, bandIndex) => {
      const lowRatio = bandIndex / spectrumBands
      const highRatio = (bandIndex + 1) / spectrumBands
      const lowFrequency =
        minFrequency * Math.pow(maxFrequency / minFrequency, lowRatio)
      const highFrequency =
        minFrequency * Math.pow(maxFrequency / minFrequency, highRatio)
      const lowBin = clamp(
        Math.floor((lowFrequency * windowSize) / sampleRate),
        1,
        magnitudes.length - 1,
      )
      const highBin = clamp(
        Math.ceil((highFrequency * windowSize) / sampleRate),
        lowBin,
        magnitudes.length - 1,
      )
      let energy = 0
      for (let bin = lowBin; bin <= highBin; bin += 1) {
        energy = Math.max(energy, magnitudes[bin])
      }
      const amplitude = Math.max(1e-8, (energy * 2) / windowGain)
      const decibels = 20 * Math.log10(amplitude)
      return clamp((decibels - minimumDb) / -minimumDb, 0, 1)
    })
  })

  return { waveform, spectrum }
}
