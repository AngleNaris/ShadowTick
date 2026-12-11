const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const run = require('node:util').promisify(execFile)

async function sharedAi(sourceRoot, mode = 'align', signal, probe = run) {
  if (!fs.existsSync(path.join(sourceRoot, 'shadowtick_ai', 'ffmpeg.py'))) return null
  const candidates = new Set([process.env.SHADOW_RUNTIME_ONNX_PYTHON, process.env.SHADOW_RUNTIME_GPU_PYTHON])
  const check = [
    'import sys, os',
    'assert (3,11) <= sys.version_info[:2] < (3,13)',
    'sys.path.insert(0, sys.argv[1])',
    'import shadowtick_ai.pipeline, shadowtick_ai.ffmpeg, shadowtick_ai.word_alignment',
    "sys.path.insert(0, os.path.join(sys.argv[1], 'vendor', 'SOFA'))",
    ...(mode === 'prepare' ? ['import export_onnx'] : [
      'from shadowtick_ai.pronunciation import _offline_data',
      '_offline_data()',
      'import onnxruntime as ort, onnx_infer, g2p_en, g2pk2',
      'from audio_separator.separator import Separator',
      'assert ort.get_available_providers()',
      ...(mode === 'word' ? [] : ['from faster_whisper import WhisperModel']),
    ]),
  ].join('; ')
  for (const python of candidates) {
    signal?.throwIfAborted()
    if (!python || !path.isAbsolute(python) || !fs.existsSync(python)) continue
    try {
      await probe(python, ['-I', '-B', '-c', check, sourceRoot], { windowsHide: true, timeout: 30000, signal })
      return { command: python, args: ['-B', '-E', '-s', '-m', 'shadowtick_ai'], cwd: sourceRoot }
    } catch { signal?.throwIfAborted() }
  }
  return null
}
module.exports = { sharedAi }
