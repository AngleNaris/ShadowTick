import { build } from 'vite'
import { copyFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export async function buildAgent(outDir) {
  await build({
    configFile: false,
    define: { __VERSION__: JSON.stringify(JSON.parse(readFileSync('package.json','utf8')).version) },
    build: {
      commonjsOptions: { include: [/node_modules/, /desktop[/\\]sidecar\.cjs$/] },
      target: 'node22', outDir, emptyOutDir: true,
      lib: { entry: 'scripts/agent-entry.mjs', formats: ['es'], fileName: () => 'shadowtick-cli.mjs' },
      rollupOptions: { external: id => id.startsWith('node:') },
    },
  })
  copyFileSync('desktop/shared-ai.cjs', path.join(outDir, 'shared-ai.cjs'))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildAgent('build/agent')
