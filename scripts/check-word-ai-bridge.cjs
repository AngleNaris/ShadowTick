// Exercise the actual desktop response/lifecycle code, not a renderer bridge stub.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const readline = require('node:readline')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const source = fs.readFileSync(path.join(__dirname, '../desktop/main.cjs'), 'utf8')
const implementation = source.slice(source.indexOf('async function runAiSidecar('), source.indexOf('\nfunction createWindow()', source.indexOf('async function runAiSidecar(')))
const words = [{ id: '0', text: '你', startMs: 0, endMs: 350, source: 'ai', review: true }]
const children = new Set()
let waitForCancel = false
let batch = false
const context = {
  fs, path, readline, process: { env: {} }, app: { isPackaged: false },
  setTimeout, clearTimeout, setInterval, clearInterval,
  DEFAULT_AI_TIMEOUT_MS: 5000, DEFAULT_AI_STALL_TIMEOUT_MS: 5000,
  validateAiRequest: () => {}, getAiLogPath: () => 'test.log',
  resolveSidecarCommand: () => ({ command: process.execPath, args: [] }),
  ensureAiModelResources: async () => ({ resources: { whisperModel: '', separatorModelDir: '' }, progressFloor: 1, sofaModels: {} }),
  appendAiLog: () => {}, sendAiProgress: () => {}, activeSidecars: children,
  stopSidecar: child => { child.emit('close', null, 'SIGTERM') },
  spawn: () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough(); child.stderr = new PassThrough()
    child.stdin = { end: raw => {
      const request = JSON.parse(raw)
      if (!waitForCancel) setImmediate(() => {
        if (batch) child.stdout.write(JSON.stringify({ type: 'word-result', requestId: request.requestId, id: 'one', words }) + '\n')
        child.stdout.write(JSON.stringify({ type: 'result', requestId: request.requestId, aligned: [], words, backend: 'sofa-zh',
          ...(batch ? { results: [{ id: 'one', words }], failures: [{ id: 'two', error: 'low confidence' }] } : {}) }) + '\n')
        child.emit('close', 0, null)
      })
    } }
    return child
  },
}
vm.createContext(context)
vm.runInContext(implementation, context)
;(async () => {
  const result = await context.runAiSidecar({ requestId: 'word-result', mode: 'word', mediaPath: 'input.wav', lines: [{}] }, new EventEmitter(), new AbortController().signal)
  assert.deepEqual(JSON.parse(JSON.stringify(result.words)), words, 'desktop must forward word timestamps')
  assert.equal(children.size, 0)
  batch = true
  const contents = new EventEmitter()
  const messages = []
  contents.send = (channel, message) => messages.push({ channel, message })
  const batchResult = await context.runAiSidecar({ requestId: 'batch', mode: 'word', mediaPath: 'input.wav', lines: [{}, {}] }, contents, new AbortController().signal)
  assert.equal(batchResult.results[0].id, 'one')
  assert.equal(batchResult.failures[0].id, 'two')
  assert.equal(messages[0].channel, 'ai:progress')
  assert.equal(messages[0].message.wordResult.id, 'one', 'completed rows must stream before batch ends')
  waitForCancel = true
  const controller = new AbortController()
  const pending = context.runAiSidecar({ requestId: 'cancel', mediaPath: 'input.wav', lines: [{}] }, new EventEmitter(), controller.signal)
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(pending, /取消/)
  assert.equal(children.size, 0, 'cancelled sidecar must be cleaned')
  console.log('Desktop single/batch results, partial failures, streaming and cancellation passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
