import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const runAi = process.env.SHADOWTICK_SMOKE_AI === "1"
const app = path.resolve(process.argv[2] || 'release/mac-arm64/ShadowTick.app')
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'shadowtick-smoke-'))
const profile = path.join(temp, 'profile')
const wav = path.join(temp, '本地 音频.wav')
const lyrics = path.join(temp, '本地 歌词.lrc')
const waitFor = async (get, message) => {
  for (let i = 0; i < 100; i++) {
    const value = await get().catch(() => null)
    if (value) return value
    await delay(100)
  }
  throw Error(message)
}
let appProcess, socket
try {
  await fs.writeFile(lyrics, '[00:00.625]第一句\n[00:01.000]第二句\n')
  execFileSync('codesign', ['--verify', '--deep', '--strict', app])
  execFileSync(path.join(app, 'Contents/Resources/media/ffmpeg'), [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.25', wav,
  ])
  appProcess = spawn(path.join(app, 'Contents/MacOS/ShadowTick'), [
    '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  ], { env: { ...process.env, HOME: temp }, stdio: ['ignore', 'ignore', 'inherit'] })
  const port = await waitFor(async () =>
    Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]),
    'Electron did not open a local debug port')
  const page = await waitFor(async () => {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    return pages.find(p => p.type === 'page' && p.url.endsWith('/dist/index.html'))
  }, 'Packaged renderer was not loaded')
  socket = new WebSocket(page.webSocketDebuggerUrl)
  await once(socket, 'open')
  let id = 0
  const cdp = (method, params = {}, timeoutMs = 3000) => new Promise((resolve, reject) => {
    const request = ++id
    const cleanup = () => {
      clearTimeout(timeout)
      socket.removeEventListener('message', receive)
      socket.removeEventListener('close', closed)
    }
    const closed = () => {
      cleanup()
      reject(Error(`CDP disconnected: ${method}`))
    }
    const receive = event => {
      const report = JSON.parse(event.data)
      if (report.id !== request) return
      cleanup()
      if (report.error) reject(Error(report.error.message))
      else resolve(report.result)
    }
    const timeout = setTimeout(() => {
      cleanup()
      reject(Error(`CDP timed out: ${method}`))
    }, timeoutMs)
    socket.addEventListener('message', receive)
    socket.addEventListener('close', closed)
    socket.send(JSON.stringify({ id: request, method, params }))
  })
  const evaluate = async (expression, timeoutMs) => {
    const report = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs)
    if (report.exceptionDetails) throw Error(report.exceptionDetails.text)
    return report.result.value
  }
  const appInfo = await waitFor(() => evaluate('window.shadowtickDesktop?.getAppInfo()'), 'Missing desktop preload bridge')
  assert.equal(appInfo.name, 'ShadowTick')
  const setInput = async (selector, file) => {
    const nodeId = await waitFor(async () => {
      const { root } = await cdp('DOM.getDocument')
      return (await cdp('DOM.querySelector', { nodeId: root.nodeId, selector })).nodeId
    }, `React input was not mounted: ${selector}`)
    await cdp('DOM.setFileInputFiles', { nodeId, files: [file] })
  }
  await setInput('input[accept="audio/*,video/*"]', wav)
  await setInput('input[accept^=".txt,.lrc"]', lyrics)
  const duration = await waitFor(async () => {
    const state = await evaluate(`({
      loaded: document.querySelector('.media-dropzone')?.textContent.includes('本地 音频.wav'),
      analyzed: document.querySelector('.analysis-status')?.getAttribute('aria-hidden') === 'true',
      duration: document.querySelector('audio')?.duration
    })`)
    return state.loaded && state.analyzed && state.duration
  }, 'Real local WAV was not decoded and analyzed')
  assert.equal(duration, 1.25)
  await evaluate(`document.querySelectorAll('.step-rail button')[2].click()`)
  await waitFor(() => evaluate(`Boolean(
    document.querySelector('.step-3 .timeline-segment[title="第一句"]') &&
    document.querySelector('.step-3 .waveform-view canvas')
  )`), 'LRC segment or real waveform canvas did not appear')
  await evaluate(`document.querySelector('.timeline-segment[title="第一句"]').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  )`)
  const seek = await waitFor(async () => {
    const time = await evaluate(`document.querySelector('audio')?.currentTime`)
    return Math.abs(time - 0.625) < 0.001 ? time : null
  }, 'Timeline did not seek to the selected LRC timestamp')
  console.log(JSON.stringify({ ...appInfo, duration, seek, waveformAnalysis: 'ready', timeline: 'ready' }))
  if (runAi) {
    assert.ok(process.env.SHADOWTICK_AI_PYTHON && process.env.SHADOWTICK_AI_MODEL_ROOT,
      'Configure the arm64 Python and verified model root to run the AI smoke.')
    const text = 'The quick brown fox jumps over the lazy dog.'
    const speech = path.join(temp, 'speech.aiff')
    const mediaPath = path.join(temp, '样片 音频.wav')
    execFileSync('/usr/bin/say', ['-o', speech, text])
    execFileSync(path.join(app, 'Contents/Resources/media/ffmpeg'),
      ['-loglevel', 'error', '-i', speech, '-ac', '2', '-ar', '44100', mediaPath])
    const request = { requestId: 'macos-smoke', mediaPath, durationMs: 4000, lines: [{ id: 'line', text }] }
    const result = await evaluate(`window.shadowtickDesktop.alignLyrics(${JSON.stringify(request)})`, 180_000)
    assert.match(result.backend, /mdx-vocal.*faster-whisper-cpu-int8/)
    assert.ok(result.aligned.some(line => line.id === 'line' && line.endMs > line.startMs))
    execFileSync('codesign', ['--verify', '--deep', '--strict', app])
    console.log(JSON.stringify({ backend: result.backend, aligned: result.aligned }))
  }
} finally {
  socket?.close()
  if (appProcess?.pid && appProcess.exitCode === null && appProcess.signalCode === null) {
    const exited = once(appProcess, 'exit')
    appProcess.kill('SIGTERM')
    const stopped = await Promise.race([exited.then(() => true), delay(3000, false)])
    if (!stopped) {
      appProcess.kill('SIGKILL')
      await exited
    }
  }
  await fs.rm(temp, { recursive: true, force: true })
}
