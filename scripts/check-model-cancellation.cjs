const assert = require('node:assert/strict')
const fs = require('node:fs')
const crypto = require('node:crypto')
const vm = require('node:vm')
const path = require('node:path')
const os = require('node:os')
const source = fs.readFileSync(path.join(__dirname, '../desktop/main.cjs'), 'utf8')
const context = { fs, crypto, path, verifiedModelPackages: new Map(), corruptPackages: new Map(), inspectModelPackage: () => ({ invalid: [], signature: 'v1' }) }
vm.createContext(context)
vm.runInContext(source.slice(source.indexOf('async function hashFile('), source.indexOf('async function downloadModelFile(')), context)
;(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowtick-hash-check-'))
  try {
    const data = Buffer.alloc(1024 * 1024, 42)
    fs.writeFileSync(path.join(temp, 'model.bin'), data)
    const controller = new AbortController()
    let chunks = 0
    await assert.rejects(context.verifyModelPackage({ modelRoot: temp }, {
      id: 'test', entries: [{ relativePath: 'model.bin', size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex').toUpperCase() }],
    }, () => { chunks++; controller.abort() }, controller.signal), /abort/i)
    assert.equal(chunks, 1)
    assert.equal(context.verifiedModelPackages.size, 0, 'cancelled verification must not be cached')
    assert.equal(await context.hashFile(path.join(temp, 'model.bin')), crypto.createHash('sha256').update(data).digest('hex').toUpperCase())
    console.log('Model verification aborts during streaming hash; retry succeeds')
  } finally { fs.rmSync(temp, { recursive: true }) }
})().catch(error => { console.error(error); process.exitCode = 1 })
