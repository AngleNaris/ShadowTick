import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { preview } from 'vite'
import { node, cli } from './runtime.mjs'

const dir = '.starcode/local/evidence/' + crypto.randomUUID()
await mkdir(dir, { recursive: true })
const { httpServer } = await preview({
  configFile: false, preview: { host: '127.0.0.1', port: 0, strictPort: true },
})
try {
  const route = 'http://127.0.0.1:' + httpServer.address().port + '/'
  console.log({ pid: process.pid, command: process.argv, started: new Date(), route, dir })
  const selector = '.lyrics-text-editor textarea'
  const value = '第一句\n第二句'
  const states = [
    {
      name: 'empty', kind: 'initial', route, screenshot: 'empty.png', actions: [],
      assertions: [{ type: 'visible', selector }, { type: 'value', selector, equals: '' }],
    },
    {
      name: 'loaded', kind: 'interaction', route, screenshot: 'loaded.png',
      actions: [
        { type: 'fill', selector, value },
        { type: 'click', selector: '.source-actions button:first-child' },
      ],
      assertions: [
        { type: 'value', selector, equals: value },
        { type: 'text', selector: 'span.visually-hidden[aria-live="polite"]', equals: '已从文本载入 2 行' },
      ],
    },
  ]
  const manifest = {
    viewport: { width: 1440, height: 900 }, geometry: 'square',
    // Lucide 的图标笔画沿用项目圆头，面板及按钮外框仍按直角检查。
    exemptions: ['file-text', 'clipboard-paste', 'folder-open'].map(icon => ({
      rule: 'RAD-4', check: 'rounded-rectangle', selector: '.lucide-' + icon,
      component: 'lyrics-import', disposition: 'inherited-baseline',
      reason: '保留现有 Lucide 字形的 stroke-linecap 和 stroke-linejoin，仅限该图标。',
    })),
    components: [{ name: 'lyrics-import', scopeSelector: '.source-panel:not(.media-source-panel)', states }],
  }
  const path = dir + '/affected.json'
  await writeFile(path, JSON.stringify(manifest, null, 2))
  const { stdout } = await promisify(execFile)(node, [cli, 'probe-kfl', '--manifest', path, '--json'],
    { windowsHide: true })
  await writeFile(dir + '/kfl.json', stdout)
  console.log(JSON.parse(stdout))
} finally {
  httpServer.closeAllConnections()
  await new Promise(resolve => httpServer.close(resolve))
}
