const fs = require('node:fs')
const path = require('node:path')
const {spawnSync} = require('node:child_process')

function sharedAi(sourceRoot) {
  if (!fs.existsSync(path.join(sourceRoot, 'shadowtick_ai', '__main__.py'))) return null
  const candidates = new Set([process.env.SHADOW_RUNTIME_ONNX_PYTHON, process.env.SHADOW_RUNTIME_GPU_PYTHON])
  const check = [
    'import sys, importlib.util as u',
    'assert (3,11) <= sys.version_info[:2] < (3,13)',
    'import onnxruntime as ort',
    'assert ort.get_available_providers()',
    "assert all(u.find_spec(n) for n in ('audio_separator','ctranslate2','faster_whisper','numpy','pypinyin','pykakasi','g2p_en','g2pk2','textgrid','yaml'))",
  ].join('; ')
  for (const python of candidates) {
    if (!python || !path.isAbsolute(python) || !fs.existsSync(python)) continue
    const probe = spawnSync(python, ['-I','-c',check], {windowsHide:true,stdio:'ignore',timeout:10000})
    if (probe.status === 0) return {command:python,args:['-B','-E','-s','-m','shadowtick_ai'],cwd:sourceRoot}
  }
  return null
}
module.exports = {sharedAi}
