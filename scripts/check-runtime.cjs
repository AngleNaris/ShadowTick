const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { PassThrough } = require('node:stream')
const { EventEmitter } = require('node:events')
const { verifyArtifact, digest } = require('./ai-artifact.cjs')
const { checkSidecar } = require('../desktop/runtime-check.cjs')
const { sharedAi } = require('../desktop/shared-ai.cjs')
const { decodePreview } = require('../desktop/preview.cjs')

async function main() {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'shadowtick-engine-'))
  try {
    const engine = path.join(root, 'shadowtick-ai.exe')
    const commit = 'a'.repeat(40)
    fs.writeFileSync(engine, 'old')
    await assert.rejects(verifyArtifact(engine, 'source', commit), /ENOENT/)
    fs.writeFileSync(engine + '.json', JSON.stringify({ commit, source: 'source', sha256: await digest(engine) }))
    assert.equal(await verifyArtifact(engine, 'source', commit), commit)
    assert.equal(await verifyArtifact(engine, 'source'), commit, 'app-only may retain the same engine source')
    await assert.rejects(verifyArtifact(engine, 'other'), /source mismatch/)
    await assert.rejects(verifyArtifact(engine, 'source', 'b'.repeat(40)), /source mismatch/)
    fs.writeFileSync(engine, 'new')
    await assert.rejects(verifyArtifact(engine, 'source', commit), /SHA-256/)
  } finally { fs.rmSync(root, { recursive: true }) }
  const ffmpeg = path.resolve('中文 音频', 'ffmpeg.exe')
  const binary = { command: process.execPath, args: [] }
  for (const stdout of ['', 'legacy', '{}', '{"type":"result","ffmpegPath":"wrong"}']) {
    assert.equal((await checkSidecar(binary, ffmpeg, ffmpeg, async () => ({ stdout }))).ok, false)
  }
  const legacy = { ...binary, args: ['-e', 'process.stdin.resume()', '--'] }
  assert.equal((await checkSidecar(legacy, ffmpeg, ffmpeg)).ok, false)
  const valid = await checkSidecar(binary, ffmpeg, ffmpeg, async (_, args) => {
    assert.deepEqual(args, ['--check-ffmpeg'])
    return { stdout: 'initializing\n' + JSON.stringify({ type: 'result', ffmpegPath: ffmpeg }) }
  })
  assert.ok(valid.ok)
  assert.ok(!(await checkSidecar(binary, ffmpeg, path.resolve('other'))).ok)
  assert.match(fs.readFileSync('scripts/package-manager.ps1', 'utf8'), /--shadow-check-packaged-ai/)
  const original = { ...process.env }
  try {
    process.env.SHADOW_RUNTIME_ONNX_PYTHON = process.execPath
    process.env.SHADOW_RUNTIME_GPU_PYTHON = path.resolve('package.json')
    for (const mode of ['prepare', 'align', 'word']) {
      const attempts = []
      const selected = await sharedAi(path.resolve('ai-sidecar'), mode, undefined, async (exe, args) => {
        attempts.push([exe, args[3]])
        if (exe === process.execPath) throw Error('missing dependency')
      })
      assert.equal(selected.command, process.env.SHADOW_RUNTIME_GPU_PYTHON)
      assert.equal(attempts.length, 2)
      assert.match(attempts[0][1], mode === 'prepare' ? /import export_onnx/ : /onnx_infer/)
    }
    assert.equal(await sharedAi(path.resolve('ai-sidecar'), 'word', undefined, async () => { throw Error('missing') }), null)
  } finally {
    for (const key of ['SHADOW_RUNTIME_ONNX_PYTHON', 'SHADOW_RUNTIME_GPU_PYTHON']) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
  }
  const fixture = (seconds, cancel, overflow = false) => {
    const controller = new AbortController()
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.kill = () => { child.emit('close', 1) }
    const job = decodePreview(ffmpeg, '中文 歌.wav', seconds, controller.signal, (cmd, args) => {
      assert.equal(cmd, ffmpeg)
      assert.ok(args.includes('中文 歌.wav'))
      assert.ok(Number(args[args.indexOf('-ar') + 1]) * seconds <= 12 * 1024 * 1024)
      return child
    })
    if (cancel) controller.abort()
    else if (overflow) child.stdout.write(Buffer.alloc(400000))
    else { child.stdout.write(Buffer.from(new Float32Array([0.25]).buffer)); child.emit('close', 0) }
    return job
  }
  assert.equal((await fixture(3600, false)).samples[0], 0.25)
  await assert.rejects(fixture(2, true), /取消/)
  await assert.rejects(fixture(1, false, true), /长度/)
  console.log('Sidecar identity, capability fallback and bounded large-file decode passed')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
