import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['src/lib/parsers.ts'], format: 'esm', bundle: true, write: false,
})
const { parseLyricsText, detectLyricsTextFormat } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
console.log(JSON.stringify(['', '第一句\n第二句'].map(value =>
  parseLyricsText(value, detectLyricsTextFormat(value)).map(line => line.text))))
