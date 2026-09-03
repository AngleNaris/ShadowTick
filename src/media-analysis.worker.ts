import { computeMediaAnalysis } from './lib/mediaAnalysisCore'

interface AnalysisRequest {
  channels: Float32Array[]
  sampleRate: number
  waveformBins: number
  spectrumColumns: number
  spectrumBands: number
}

type AnalysisResponse =
  | { type: 'result'; analysis: ReturnType<typeof computeMediaAnalysis> }
  | { type: 'error'; message: string }

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null
  postMessage: (message: AnalysisResponse) => void
}

workerScope.onmessage = ({ data }) => {
  try {
    workerScope.postMessage({
      type: 'result',
      analysis: computeMediaAnalysis(
        data.channels,
        data.sampleRate,
        data.waveformBins,
        data.spectrumColumns,
        data.spectrumBands,
      ),
    })
  } catch (error) {
    workerScope.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : '波形分析失败',
    })
  }
}
