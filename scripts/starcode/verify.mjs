import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { run } from './runtime.mjs'

const schema = JSON.parse(readFileSync('.starcode/schema.json'))
assert.equal(schema.layoutVersion, 3)
assert.equal(schema.activationState, 'v3_active')
assert.equal(run('--version').version, '0.6.13')
const status = run('adapter', 'status')
for (const host of ['codex', 'claude-code']) {
  const adapter = status.adapters[host]
  assert.equal(adapter.ready, true, host)
  assert.equal(adapter.targets.filter(t => t.status === 'ready').length, 6)
}
for (const dir of ['.starcode/local', '.starcode/runtime']) {
  execFileSync('git', ['check-ignore', '--no-index', dir + '/probe.json'])
  assert.equal(execFileSync('git', ['ls-files', dir]).length, 0)
}
const { documents } = run('documents')
for (const path of ['PROJECT.md', 'README.md', 'verification.md', 'docs/project-context.md',
  'docs/word-timing-plan.md', 'docs/releases/v1.1.0.md']) {
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
  assert.equal(documents.find(doc => doc.path === path)?.sha256, digest, path + ' 请运行 npm run starcode:docs')
}
assert(!documents.some(doc => /^(dist-release|release)\//.test(doc.path)))
const index = run('context', 'index', '--purpose', 'orient', '--document', 'word-timing', '--document', 'release-110')
for (const id of ['word-timing', 'release-110', 'shadowtick']) {
  assert(index.entries.some(entry => entry.ref === 'document:' + id), id)
}
// 请求一个不存在的任务，确保无法靠省略账本获得许可。
const missing = spawnSync(process.execPath, ['scripts/starcode/gate.mjs', 'local:' + '0'.repeat(26)],
  { encoding: 'utf8', windowsHide: true })
assert.equal(missing.status, 1)
assert.match(missing.stderr, /STARCODE_.*TASK/)
console.log('Starcode 0.6.13 · V3 · 2 adapters / 10 skills · documents & isolation OK · missing task rejected')
