import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const version = JSON.parse(readFileSync(new URL('package.json', import.meta.url))).version
const host = ['.agents', '.codex'].map(dir => join(homedir(), dir, 'skills', 'starcode')).find(dir => {
  const manifest = join(dir, 'package.json')
  return existsSync(manifest) && JSON.parse(readFileSync(manifest)).version === version &&
    existsSync(join(dir, 'runtime/node.exe')) && existsSync(join(dir, 'dist/cli.js'))
})
if (!host) throw new Error(`需要 Windows 宿主 Starcode ${version} 技能包，请检查 ~/.agents 或 ~/.codex`)

// 原生 pytest 回执复核时会从 PATH 重新解析解释器，跨终端也要选择同一个环境。
const scripts = resolve('.starcode/local/venv/Scripts')
if (existsSync(join(scripts, 'python.exe'))) {
  process.env.PATH = scripts + delimiter + process.env.PATH
}

export const node = join(host, 'runtime/node.exe')
export const cli = join(host, 'dist/cli.js')
export function run(...args) {
  return JSON.parse(execFileSync(node, [cli, ...args, '--json'], {
    windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  }))
}
