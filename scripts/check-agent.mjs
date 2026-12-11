import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildAgent } from './build-agent.mjs'

const root = mkdtempSync(path.join(os.tmpdir(), 'shadowtick-cli-'))
try {
  await buildAgent(root)
  const cli = path.join(root, 'shadowtick-cli.mjs')
  const run = (args, input) => {
    const result = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 10000 })
    if (result.error) throw result.error
    assert.ok([0, 2].includes(result.status), result.stderr)
    return JSON.parse(result.status === 0 ? result.stdout : result.stderr)
  }
  const file = path.join(root, '纯文本 歌词.txt')
  writeFileSync(file, '第一行\n第二行')
  const imported = run(['import', file])
  assert.equal(imported.data.length, 2)
  for (const format of ['srt', 'lrc', 'ass']) {
    assert.equal(run(['export', format, '-'], JSON.stringify(imported)).ok, false)
  }
  writeFileSync(file, '[00:01.00]第一行\n[00:04.00]第二行')
  const timed = run(['import', file])
  assert.match(run(['export', 'srt', '-'], JSON.stringify(timed)).data.text, /00:00:01,000 --> 00:00:04,000/)
  timed.data[1].startMs = 3000
  assert.equal(run(['export', 'srt', '-'], JSON.stringify(timed)).ok, false)
  console.log('CLI plain import, overlapping lyrics and timed SRT export passed')
} finally {
  rmSync(root, { recursive: true })
}
