const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()

async function digest(file) {
  const hash = createHash('sha256')
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}

async function verifyArtifact(file, source, commit) {
  const manifest = JSON.parse(fs.readFileSync(file + '.json', 'utf8'))
  if (!/^[a-f0-9]{40}$/.test(manifest.commit) || (commit && manifest.commit !== commit) || manifest.source !== source)
    throw Error('AI engine source mismatch')
  if (manifest.sha256 !== await digest(file)) throw Error('AI engine SHA-256 mismatch')
  return manifest.commit
}

async function main([action, file, revision]) {
  const inputs = ['ai-sidecar', 'scripts/build-ai.ps1']
  if (git('status', '--porcelain', '--', ...inputs)) throw Error('AI build inputs have uncommitted changes')
  const commit = git('rev-parse', 'HEAD')
  const source = inputs.map(name => git('rev-parse', 'HEAD:' + name)).join(':')
  if (action === 'record') {
    if (commit !== revision) throw Error('Source revision changed during AI build')
    const sha256 = await digest(file)
    fs.writeFileSync(file + '.json', JSON.stringify({ commit, source, sha256 }) + '\n')
  } else if (action === 'verify' || action === 'retained') {
    console.log(await verifyArtifact(file, source, action === 'verify' ? commit : undefined))
  } else throw Error('Unknown AI artifact operation')
}

module.exports = { verifyArtifact, digest }
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message + '. Rebuild with npm run ai:bundle.')
  process.exitCode = 1
})
