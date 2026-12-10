const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, '../desktop/main.cjs'), 'utf8')

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `Missing function ${name}`)
  let depth = 0
  let inBody = false
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') {
      depth += 1
      inBody = true
    } else if (ch === '}') {
      depth -= 1
      if (inBody && depth === 0) {
        return source.slice(start, i + 1)
      }
    }
  }
  throw new Error(`Unterminated function ${name}`)
}

const runtimeCode = extractFunction('getAiRuntimeStatus')
const probeCode = extractFunction('runShadowProbeIfRequested')

function runProbe({ platform, sidecarExists, ffmpegOk }) {
  let report = null
  let exitCode = null
  const context = {
    fs: {
      existsSync: (target) => target === '/tmp/models' || (sidecarExists && target === '/opt/python'),
      mkdirSync: () => {},
    },
    process: {
      platform,
      argv: ['ShadowTick', '--shadow-self-test'],
      env: {},
    },
    app: {
      getVersion: () => '1.1.1',
      exit: (code) => { exitCode = code },
    },
    AI_MODEL_PACKAGES: [{ id: 'whisper', required: true }],
    resolveSidecarCommand: () => ({ command: sidecarExists ? '/opt/python' : '/missing/shadowtick-ai', args: [] }),
    resolveFfmpeg: () => '/opt/ffmpeg',
    spawnSync: () => ({ error: null, status: ffmpegOk ? 0 : 1 }),
    resolveAiModelResources: () => ({ modelRoot: '/tmp/models' }),
    inspectModelPackage: () => ({ invalid: ['model.bin'] }),
    emitProbeReport: (payload) => { report = payload },
  }
  vm.createContext(context)
  vm.runInContext(`${runtimeCode}\n${probeCode}`, context)
  const runtime = context.getAiRuntimeStatus()
  const handled = context.runShadowProbeIfRequested()
  return { handled, runtime, report, exitCode }
}

// 1. Clean macOS without Python AI sidecar: base playback/FFmpeg ready, optional AI clearly marked unconfigured.
const macClean = runProbe({ platform: 'darwin', sidecarExists: false, ffmpegOk: true })
assert.equal(macClean.handled, true)
assert.equal(macClean.runtime.ready, false)
assert.equal(macClean.runtime.optional, true)
assert.match(macClean.runtime.summary, /基础功能已就绪/)
assert.match(macClean.runtime.summary, /可选 AI 引擎尚未配置/)
assert.match(macClean.runtime.guidance, /ShadowManager/)
assert.equal(macClean.report.ok, true)
assert.equal(macClean.exitCode, 0)
const macSidecarCheck = macClean.report.checks.find((item) => item.id === 'ai-sidecar')
assert.equal(macSidecarCheck.ok, true)
assert.equal(macSidecarCheck.optionalMissing, true)

// 2. macOS with FFmpeg broken still fails self-test.
const macNoFfmpeg = runProbe({ platform: 'darwin', sidecarExists: false, ffmpegOk: false })
assert.equal(macNoFfmpeg.report.ok, false)
assert.equal(macNoFfmpeg.exitCode, 1)

// 3. Windows keeps bundled sidecar required.
const winMissing = runProbe({ platform: 'win32', sidecarExists: false, ffmpegOk: true })
assert.equal(winMissing.runtime.ready, false)
assert.equal(winMissing.runtime.optional, false)
assert.equal(winMissing.report.ok, false)
assert.equal(winMissing.exitCode, 1)

console.log('macOS optional AI status and self-test checks passed')
