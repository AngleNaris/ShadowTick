const path = require('node:path')
const { execFile } = require('node:child_process')
const run = require('node:util').promisify(execFile)

async function checkSidecar(sidecar, expected, required, execute = run) {
  const same = (a, b) => typeof a === 'string' && path.isAbsolute(a) && path.relative(a, b) === ''
  if (!expected || (required && !same(required, expected))) return { ok: false, message: '未找到指定的 FFmpeg' }
  try {
    const task = execute(sidecar.command, [...sidecar.args, '--check-ffmpeg'], {
      cwd: sidecar.cwd || path.dirname(sidecar.command), windowsHide: true, timeout: 10 * 60_000,
      env: { ...process.env, PYTHONUTF8: '1', ...(required && { SHADOWTICK_FFMPEG: required }) }, encoding: 'utf8',
    })
    // Legacy engines read JSON from stdin even when given an unknown flag.
    task.child?.stdin?.end()
    const { stdout } = await task
    const result = JSON.parse(stdout.trim().split(/\r?\n/).pop())
    if (result.type === 'result' && same(result.ffmpegPath, expected)) return { ok: true }
  } catch { /* A legacy engine may exit successfully without a response. */ }
  return { ok: false, message: 'AI 引擎未通过 FFmpeg 自检，请重新构建或修复引擎' }
}
module.exports = { checkSidecar }

if (require.main === module) {
  const [, , command, ffmpeg] = process.argv
  checkSidecar({ command, args: [] }, ffmpeg, ffmpeg).then(result => {
    if (!result.ok) { console.error(result.message); process.exitCode = 1 }
  })
}
