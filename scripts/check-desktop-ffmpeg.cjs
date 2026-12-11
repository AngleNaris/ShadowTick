const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { resolveDesktopFfmpeg } = require('../desktop/ffmpeg.cjs')

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowtick-desktop-ffmpeg-'))
const fileName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
function candidate(...directory) {
  const file = path.join(cwd, ...directory, fileName)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
  return file
}

try {
  const bad = candidate('Python312', 'Scripts')
  const system = candidate('System Tools')
  const bundle = candidate('resources', 'ffmpeg')
  const registered = candidate('Registry')
  const shared = candidate('Shared')
  const override = candidate('Override')
  const registry = path.join(cwd, 'local', 'THE SHADOW', 'Library', 'runtimes', 'registry.json')
  fs.mkdirSync(path.dirname(registry), { recursive: true })
  fs.writeFileSync(registry, JSON.stringify({ runtimes: { ffmpeg: { executables: { ffmpeg: registered } } } }))
  const env = {
    SHADOWTICK_FFMPEG: path.relative(cwd, override), SHADOW_RUNTIME_FFMPEG: shared,
    LOCALAPPDATA: path.join(cwd, 'local'), SHADOW_RUNTIMES_MANIFEST: registry,
    PATH: [path.dirname(bad), path.dirname(system)].join(path.delimiter),
  }
  let probed = []
  function expect(expected, ...visited) {
    probed = []
    assert.equal(resolveDesktopFfmpeg({ cwd, bundleRoots: [path.join(cwd, 'resources')], env }, (file) => {
      probed.push(file)
      return file !== bad
    }), expected)
    assert.deepEqual(probed, visited)
  }
  expect(override, override)
  delete env.SHADOWTICK_FFMPEG
  expect(shared, shared)
  delete env.SHADOW_RUNTIME_FFMPEG
  if (process.platform === 'win32') delete env.SHADOW_RUNTIMES_MANIFEST
  expect(registered, registered)
  fs.writeFileSync(registry, 'bad JSON')
  expect(bundle, bundle)
  fs.unlinkSync(bundle)
  expect(system, bad, system)
  fs.unlinkSync(system)
  expect(null, bad)
} finally {
  fs.rmSync(cwd, { recursive: true })
}
console.log('Desktop self-test checks override, shared runtime, registry, bundled and PATH FFmpeg without starting the AI engine')
