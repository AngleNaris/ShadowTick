const { spawn } = require('node:child_process')

// Bound both the FFmpeg pipe and the transferable PCM, even for a wrong duration.
const MAX_SAMPLES = 12 * 1024 * 1024
function decodePreview(ffmpeg, file, seconds, signal, launch = spawn) {
  signal.throwIfAborted()
  const sampleRate = Math.min(24000, Math.floor(MAX_SAMPLES / Math.ceil(seconds + 2)))
  if (!Number.isFinite(seconds) || seconds <= 0 || sampleRate < 1000) throw new Error('无法在当前时长下生成波形')
  return new Promise((resolve, reject) => {
    const child = launch(ffmpeg, ['-nostdin', '-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar',
      String(sampleRate), '-f', 'f32le', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const buffer = new Float32Array(Math.min(MAX_SAMPLES, Math.ceil((seconds + 2) * sampleRate)))
    const bytes = new Uint8Array(buffer.buffer)
    let size = 0, failure
    const stop = reason => {
      if (failure) return
      failure = new Error(reason)
      child.kill()
    }
    const abort = () => stop('已取消媒体分析')
    const timer = setTimeout(() => stop('媒体分析超时'), 5 * 60 * 1000)
    signal.addEventListener('abort', abort, { once: true })
    child.on('error', error => { failure = error })
    child.stdout.on('error', () => stop('读取音频失败'))
    child.stdout.on('data', chunk => {
      if (failure) return
      if (size + chunk.length > bytes.length) return stop('媒体长度与文件信息不符')
      bytes.set(chunk, size)
      size += chunk.length
    })
    child.once('close', code => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (failure) reject(failure)
      else if (code !== 0 || !size || size % 4) reject(new Error('无法解码媒体，请检查音轨'))
      else resolve({ samples: buffer.subarray(0, size / 4), sampleRate })
    })
  })
}
module.exports = { decodePreview }
