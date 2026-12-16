import { writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { run } from './runtime.mjs'

// 0.6.13 的 documents 只读。复用 init 返回的原始路径、大小和摘要。
const map = run('init', '--dry-run', '--platform', 'codex,claude-code', '--lang', 'zh-CN').documentAccess
if (map.truncated) throw new Error('文档发现不完整，保留已有映射')
map.documents = map.documents.filter(({ path }) =>
  ['PROJECT.md', 'README.md', 'verification.md'].includes(path) || path.startsWith('docs/'))
const dir = '.starcode/local'
mkdirSync(dir, { recursive: true })
const target = dir + '/document-map.json'
const temp = target + '.' + process.pid
writeFileSync(temp, JSON.stringify(map, null, 2) + '\n', { flag: 'wx' })
renameSync(temp, target)
console.log(map.documents.map(item => item.path).join('\n'))
