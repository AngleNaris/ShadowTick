const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const sharedKey = 'SHADOW_RUNTIME_FFMPEG'
const absolute = (value) => typeof value === 'string' && path.isAbsolute(value)

function* registeredFfmpeg(env) {
  const { SHADOW_RUNTIMES_MANIFEST: manifest, SHADOW_RUNTIMES_ROOT: root } = env
  const local = absolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : null
  const xdg = absolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : null
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : local || (process.platform === 'linux' ? xdg || path.join(os.homedir(), '.local', 'share') : null)
  const registries = new Set([
    absolute(manifest) && manifest,
    absolute(root) && path.join(root, 'registry.json'),
    base && path.join(base, 'THE SHADOW', 'Library', 'runtimes', 'registry.json'),
  ])
  for (const registry of registries) {
    if (!registry) continue
    try {
      const data = JSON.parse(fs.readFileSync(registry, 'utf8').replace(/^\uFEFF/, ''))
      const entries = [data?.env?.[sharedKey], data?.runtimes?.ffmpeg?.executables?.ffmpeg]
      yield* entries.filter(absolute)
    } catch {
      // Missing, inaccessible or malformed registries don't block local tools.
    }
  }
}

function* candidates(env, bundleRoots) {
  if (env.SHADOWTICK_FFMPEG) yield env.SHADOWTICK_FFMPEG
  if (absolute(env[sharedKey])) yield env[sharedKey]
  yield* registeredFfmpeg(env)

  const names = process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg.com'] : ['ffmpeg']
  for (const root of bundleRoots) yield path.join(root, 'ffmpeg', names[0])
  for (const part of (env.PATH || '').split(path.delimiter)) {
    const directory = process.platform === 'win32' ? part.replace(/^"+|"+$/g, '') : part
    if (directory) for (const name of names) yield path.join(directory, name)
  }
}

function isFfmpeg(file, cwd, env) {
  const probe = spawnSync(file, ['-hide_banner', '-version'], {
    cwd, env, windowsHide: true, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 3000, maxBuffer: 128 * 1024,
  })
  return !probe.error && probe.status === 0 && /^ffmpeg version /im.test(probe.stdout + '\n' + probe.stderr)
}

// Mirror the sidecar's priority here so installation self-tests don't have to unpack the one-file AI engine.
function resolveDesktopFfmpeg({ cwd, bundleRoots, env = process.env }, probe = isFfmpeg) {
  const seen = new Set()
  for (const candidate of candidates(env, bundleRoots)) {
    const file = path.resolve(cwd, candidate)
    if (seen.has(file)) continue
    seen.add(file)
    try {
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue
    } catch {
      continue
    }
    if (probe(file, cwd, env)) return file
  }
  return null
}

module.exports = { resolveDesktopFfmpeg }
