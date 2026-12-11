import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const scripts = readdirSync(new URL('./', import.meta.url)).filter(file =>
  /^check-.*\.[cm]js$/.test(file) && !file.endsWith('-browser.mjs') && file !== 'check-all.mjs')
for (const file of scripts) {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/' + file], { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(file + ' failed')
}
console.log(scripts.length + ' Node checks passed')
