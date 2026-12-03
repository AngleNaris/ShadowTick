import { build } from 'vite'
import { copyFileSync, readFileSync } from 'node:fs'
await build({
  configFile: false,
  define: { __VERSION__: JSON.stringify(JSON.parse(readFileSync('package.json','utf8')).version) },
  build: {
    target: 'node22', outDir: 'build/agent', emptyOutDir: true,
    lib: { entry: 'scripts/agent-entry.mjs', formats: ['es'], fileName: () => 'shadowtick-cli.mjs' },
    rollupOptions: { external: id => id.startsWith('node:') },
  },
})
copyFileSync('desktop/shared-ai.cjs', 'build/agent/shared-ai.cjs')
