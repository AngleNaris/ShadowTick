const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const entry = path.resolve('desktop/main.cjs')
const local = createRequire(entry)
const app = new EventEmitter()
app.whenReady = () => new Promise(() => {})
const ipcMain = new EventEmitter()
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowtick-state-'))
let choice = 0
const context = {
  __dirname: path.dirname(entry), setTimeout, clearTimeout, AbortController, AbortSignal,
  process: { platform: process.platform, env: { SHADOWTICK_AI_MODEL_ROOT: root } },
  require: name => name === 'electron' ? { app, ipcMain, dialog: { showMessageBox: async () => ({ response: choice }) } } : local(name),
}
vm.createContext(context)
async function main() {
  vm.runInContext(fs.readFileSync(entry, 'utf8') + '\nthis.packages = AI_MODEL_PACKAGES;', context)
  const model = context.packages[0]
  const data = Buffer.from('valid')
  const hash = require('node:crypto').createHash('sha256').update(data).digest('hex').toUpperCase()
  model.entries = [{ relativePath: 'model.bin', size: data.length, sha256: hash, url: 'fixture' }]
  const filename = path.join(root, 'model.bin')
  fs.writeFileSync(filename, 'wrong')
  const resources = context.resolveAiModelResources()
  assert.equal(context.getAiModelStatus().packages[0].verified, false)
  assert.equal((await context.verifyModelPackage(resources, model)).invalid.length, 1)
  assert.equal(context.getAiModelStatus().packages[0].ready, false)
  assert.equal(context.getAiModelStatus().packages[0].corrupt, true)
  fs.writeFileSync(filename, data)
  await context.verifyModelPackage(resources, model)
  assert.equal(context.getAiModelStatus().packages[0].ready, true)

  assert.equal(context.getAiModelStatus().packages[0].verified, true)
  let reused = false
  await context.downloadModelFile(model.entries[0], filename, () => { reused = true })
  assert.ok(reused, 'conversion retries must reuse an intact archive')
  const sofa = context.packages.find(pkg => pkg.prepare)
  const owner = { isDestroyed: () => true }
  context.downloadModelFileWithRetry = async () => {}
  context.prepareSofaModel = async () => { throw Error('conversion timed out') }
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(context.downloadAiModelPackages([sofa.id], owner), /conversion timed out/)
    assert.equal(context.getAiModelStatus().downloading, false, 'retry must acquire the real SQLite lock')
  }
  const window = new EventEmitter()
  window.webContents = { isDestroyed: () => false, send(channel, id) {
    assert.equal(channel, 'app:flush')
    queueMicrotask(() => ipcMain.emit('app:flushed', { sender: window.webContents }, id, false))
  } }
  let closed = false
  window.isDestroyed = () => false
  window.close = () => { closed = true }
  context.protectUnsavedEdits(window)
  const close = window.listeners('close')[0]
  await close({ preventDefault() {} })
  assert.equal(closed, false)
  choice = 1
  await close({ preventDefault() {} })
  assert.equal(closed, true)
  assert.equal(ipcMain.listenerCount('app:flushed'), 0)
  const worker = new EventEmitter()
  let prevented = false, quit = false, stopping = false
  app.quit = () => { quit = true }
  vm.runInContext('activeSidecars', context).set(worker, () => { stopping = true })
  app.emit('will-quit', { preventDefault() { prevented = true } })
  assert.ok(prevented && stopping && !quit)
  worker.emit('close', 0)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(quit, 'quit must wait for actual child close')
  console.log('Model corruption, repair, installation lock release and failed close flush passed')
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => fs.rmSync(root, { recursive: true, force: true }))
