export type EditorMode = 'edit' | 'clip'
export type LineSource = 'manual' | 'imported' | 'ai'
export type WaveformPeak = [min: number, max: number]
export type WaveformChannels = WaveformPeak[][]

export interface LyricWord {
  id: string
  text: string
  // Milliseconds relative to the lyric line start; moving a line preserves its rhythm.
  startMs: number | null
  endMs: number | null
  source?: 'manual' | 'ai' | 'distributed'
  review?: boolean
}

export interface LyricLine {
  id: string
  text: string
  startMs: number
  endMs: number
  source: LineSource
  confidence?: number
  words?: LyricWord[]
}

export interface RecognitionState {
  status: 'idle' | 'running' | 'success' | 'error'
  progress: number
  message: string
  draft: LyricLine[]
  alignedIds: string[]
}

export interface ExportValidation {
  errors: string[]
  warnings: string[]
}
