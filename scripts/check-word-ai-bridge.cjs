// Exercise the actual desktop response/lifecycle code, not a renderer bridge stub.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { runJsonChild, sendIfAlive, watchOwner } = require('../desktop/sidecar.cjs')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const source = fs.readFileSync(path.join(__dirname, '../desktop/main.cjs'), 'utf8')
const implementation = source.slice(source.indexOf('async function runAiSidecar('), source.indexOf('\nfunction protectUnsavedEdits(', source.indexOf('async function runAiSidecar(')))
const words = [{ id: '0', text: '你', startMs: 0, endMs: 350, source: 'ai', review: true }]
const children = new Map()
let waitForCancel = false
let batch = false
const context = {
  fs, path, sendIfAlive, runJsonChild: options => runJsonChild({ ...options, launch: context.spawn, stop: context.stopSidecar }), process: { env: {} }, app: { isPackaged: false },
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
    child.stdin = new EventEmitter()
    child.stdin.end = raw => {
      const request = JSON.parse(raw)
      if (!waitForCancel) setImmediate(() => {
        if (batch) child.stdout.write(JSON.stringify({ type: 'word-result', requestId: request.requestId, id: 'one', words }) + '\n')
        child.stdout.write(JSON.stringify({ type: 'result', requestId: request.requestId, aligned: [], words, backend: 'sofa-zh',
          ...(batch ? { results: [{ id: 'one', words }], failures: [{ id: 'two', error: 'low confidence' }] } : {}) }) + '\n')
        child.emit('close', 0, null)
      })
    }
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
  contents.isDestroyed = () => false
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
  const owner = new EventEmitter()
  owner.isDestroyed = () => false
  const ownerAbort = new AbortController()
  const unwatch = watchOwner(owner, ownerAbort)
  owner.emit('render-process-gone')
  assert.ok(ownerAbort.signal.aborted)
  unwatch()
  assert.equal(owner.listenerCount('destroyed'), 0)
  assert.equal(sendIfAlive({ isDestroyed: () => true, send: () => assert.fail() }, 'late', {}), false)
  assert.equal(sendIfAlive({ isDestroyed: () => false, send() { throw Error('destroyed') } }, 'late', {}), false)

  function fake(options = {}) {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new PassThrough()
    let stops = 0
    const promise = runJsonChild({ command: 'fixture', args: [], active: children,
      timeoutMs: 500, stallMs: 200, graceMs: 20, launch: () => child,
      stop() { stops++; child.emit('close', null, 'SIGTERM') }, ...options })
    const emit = message => child.stdout.write(JSON.stringify(message) + '\n')
    return { child, emit, promise, stopped: () => stops }
  }
  const delayed = fake()
  delayed.emit({ type: 'result' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(children.size, 1, 'result must not free slot before close')
  delayed.child.emit('close', 0)
  await delayed.promise
  const stuck = fake()
  stuck.emit({ type: 'result' })
  await assert.rejects(stuck.promise, /退出/)
  assert.equal(stuck.stopped(), 1)
  const broken = fake()
  broken.child.stdin.emit('error', Error('EPIPE'))
  await assert.rejects(broken.promise, /EPIPE/)
  const noisy = fake({ stallMs: 25 })
  const noise = setInterval(() => { noisy.child.stderr.write('noise'); noisy.emit({ type: 'unknown' }) }, 5)
  try { await assert.rejects(noisy.promise, /进展/) } finally { clearInterval(noise) }
  const abort = new AbortController()
  const late = fake({ signal: abort.signal, onMessage: () => assert.fail('late message') })
  abort.abort()
  late.emit({ type: 'word-result' })
  await assert.rejects(late.promise, /取消/)
  assert.equal(children.size, 0)
  console.log('Desktop single/batch results, partial failures, streaming and cancellation passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
