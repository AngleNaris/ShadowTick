import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { parseImportedFile } from '../src/lib/parsers.ts'
import { validateLines, buildLrc, buildSrt, buildAss } from '../src/lib/exporters.ts'

import {editWords, wordHelp} from './agent-words.mjs'

const usage = {
  words: wordHelp,
  models: 'models list | models verify ID... | models install ID...   Inspect installed packages, verify hashes, or download and verify using the desktop model manager.',
  import: 'import LYRICS_FILE   Read plain text, LRC, SRT or ASS and return editable lyric lines.',
  edit: 'edit JSON_FILE PATCH_FILE   Apply ordered edits to lyric lines. Each patch is {index,deleteCount,lines:[...]} (zero-based). Use - for one input. Output can be piped into validate or export.',
  validate: 'validate JSON_FILE|-   Check a JSON array of edited lyric lines.',
  export: 'export lrc|srt|ass JSON_FILE|- [OFFSET_MS]   Return formatted subtitles as data.text.',
  align: 'align REQUEST.json|-   Run the AI sidecar with a prepared media request and installed models. Set SHADOWTICK_AI_EXECUTABLE for a managed sidecar.',
}
const read = file => fs.readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, '')
const invalid = message => { throw Object.assign(new Error(message), {exit: 2}) }
function readLines(file) {
  const input = JSON.parse(read(file))
  const lines = input?.ok === true ? input.data : input
  if (!Array.isArray(lines) || lines.some(line => typeof line?.text !== 'string')) invalid('Expected an array of lyric lines')
  return lines
}
function modelEnvironment() {
  const env = {...process.env}
  const managed = env.SHADOW_MANAGED_PRODUCT_ID === 'shadowtick' && env.LOCALAPPDATA
  const root = path.resolve(env.SHADOWTICK_AI_MODEL_ROOT || env.SHADOWTICK_AI_CACHE_ROOT ||
    (managed ? path.join(env.LOCALAPPDATA, 'THE SHADOW', 'ShadowTick', 'ai-models') :
      path.join(env.APPDATA || path.join(os.homedir(), '.config'), 'ShadowTick', 'ai-models')))
  env.SHADOWTICK_SEPARATOR_MODEL_DIR ||= path.join(root, 'separator')
  env.SHADOWTICK_WHISPER_MODEL ||= path.join(root, 'whisper-large-v3-turbo')
  env.SHADOWTICK_WHISPER_CPU_MODEL ||= env.SHADOWTICK_WHISPER_MODEL
  for (const language of ['zh','en','ja','ko']) {
    const folder = path.join(root, language === 'zh' ? 'sofa' : 'sofa-' + language)
    for (const [kind,file] of [['ONNX','model.onnx'], ['DICTIONARY','dictionary.txt']]) {
      const resource = path.join(folder,file)
      if (fs.existsSync(resource)) env['SHADOWTICK_SOFA_' + language.toUpperCase() + '_' + kind] ||= resource
    }
  }
  return env
}
function execute([command, ...args]) {
  if (command === 'models') {
    const [action,...ids] = args
    if (!(action === 'list' && !ids.length || ['verify','install'].includes(action) && ids.length)) invalid(usage.models)
    const directory = path.dirname(fileURLToPath(import.meta.url))
    const packaged = path.join(directory, '..', 'ShadowTick.exe')
    const installed = fs.existsSync(packaged)
    const executable = installed ? packaged : process.env.SHADOWTICK_DESKTOP_EXECUTABLE || createRequire(import.meta.url)('electron')
    const root = path.resolve(directory, '../..')
    const env = {...process.env}
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(executable, [...(installed ? [] : [root]), '--shadow-model-cli', ...args],
      {env, encoding:'utf8', windowsHide:true, maxBuffer:8*1024*1024})
    if (result.error) throw result.error
    if (result.status !== 0) throw Error(result.stderr.trim() || 'Model command failed')
    const line = result.stdout.trim().split(/\r?\n/).findLast(value => value.startsWith('{"data":'))
    if (!line) throw Error('Model manager returned no result')
    const {data} = JSON.parse(line)
    if (action === 'verify' && !data.verified) throw Error('Model verification failed: ' + JSON.stringify(data.packages))
    return data
  }
  if (command === 'words' && args.length === 2) {
    if (args.every(arg => arg === '-')) invalid('Only one input may use stdin')
    const lines = readLines(args[0])
    const patches = JSON.parse(read(args[1]))
    try { return editWords(lines,patches) } catch (error) { invalid(error.message) }
  }
  if (command === 'edit' && args.length === 2) {
    if (args.every(arg => arg === '-')) invalid('Only one input may use stdin')
    const lines = readLines(args[0])
    const patches = JSON.parse(read(args[1]))
    if (!Array.isArray(patches)) invalid('Expected an array of patches')
    for (const patch of patches) {
      const {index,deleteCount,lines:insert} = patch || {}
      if (!Number.isInteger(index) || index < 0 || index > lines.length ||
          !Number.isInteger(deleteCount) || deleteCount < 0 || deleteCount > lines.length - index ||
          !Array.isArray(insert) || insert.some(line => typeof line?.text !== 'string')) invalid(usage.edit)
      lines.splice(index, deleteCount, ...insert)
    }
    const errors = validateLines(lines).errors
    if (errors.length) invalid(errors.join('\n'))
    return lines
  }
  if (command === 'import' && args.length === 1) return parseImportedFile(args[0],read(args[0]))
  if (command === 'align' && args.length === 1) {
    const request = JSON.parse(read(args[0]))
    if (typeof request?.mediaPath !== 'string' || !request.mediaPath) invalid('mediaPath is required')
    request.mediaPath = path.resolve(request.mediaPath)
    request.requestId ||= randomUUID()
    const dir = path.dirname(fileURLToPath(import.meta.url))
    const packagedSource = path.join(dir, 'ai-source')
    const source = fs.existsSync(packagedSource) ? packagedSource : path.resolve(dir,'../../ai-sidecar')
    const shared = createRequire(import.meta.url)('./shared-ai.cjs').sharedAi(source)
    const executable = shared?.command || process.env.SHADOWTICK_AI_EXECUTABLE || path.join(dir,'ai-sidecar','shadowtick-ai.exe')
    const result = spawnSync(executable, shared?.args || [], {cwd:shared?.cwd,env:modelEnvironment(),input: JSON.stringify({...request,command:'align'})+'\n',encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024})
    if (result.error) throw result.error
    // Some inference libraries write initialization logs to stdout alongside JSONL.
    let final
    for (const line of result.stdout.split(/\r?\n/)) {
      if (!line.trimStart().startsWith('{')) continue
      try {
        const event = JSON.parse(line)
        if (event.type === 'result' || event.type === 'error') final = event
      } catch { /* Third-party diagnostics may also contain braces. */ }
    }
    if (result.status !== 0 || final?.type !== 'result') throw Error(final?.message || result.stderr.trim().slice(-2000) || 'AI alignment failed')
    return final
  }
  if (command === 'validate' && args.length === 1 || command === 'export' && [2,3].includes(args.length)) {
    const exporting = command === 'export'
    const lines = readLines(args[exporting ? 1 : 0])
    const checks = validateLines(lines)
    if (checks.errors.length) invalid(checks.errors.join('\n'))
    if (!exporting) return checks
    const writers = {lrc:buildLrc,srt:buildSrt,ass:buildAss}
    const offset = Number(args[2] ?? 0)
    if (!Object.hasOwn(writers,args[0]) || !Number.isFinite(offset)) invalid(usage.export)
    return {format:args[0],text:writers[args[0]](lines,offset)}
  }
  invalid('See --help')
}
const args = process.argv.slice(2)
if (!args.length || args.includes('--help') || args[0] === 'help') {
  const name = args[0] === 'help' ? args[1] : args[0]
  console.log(Object.hasOwn(usage,name) ? usage[name] : Object.values(usage).join('\n'))
} else if (args.length === 1 && args[0] === '--version') {
  console.log(__VERSION__)
} else {
  try { console.log(JSON.stringify({schemaVersion:1,ok:true,data:execute(args)})) }
  catch (e) {
    const exit = e.exit || (e instanceof SyntaxError ? 2 : 1)
    console.error(JSON.stringify({schemaVersion:1,ok:false,error:{code:exit===2?'INVALID_INPUT':'OPERATION_FAILED',message:e.message}}))
    process.exitCode=exit
  }
}
