const assert = require('node:assert/strict')
const {
  compareStableVersions,
  readLatestReleaseResponse,
} = require('../desktop/update.cjs')

async function main() {
  assert.equal(compareStableVersions('0.1.10', '0.1.9'), 1)
  assert.equal(compareStableVersions('v1.0.0', '1.0.0'), 0)
  assert.equal(compareStableVersions('1.0.0', '2.0.0'), -1)
  assert.deepEqual(
    await readLatestReleaseResponse({ status: 404 }, '1.0.0'),
    {
      status: 'no-release',
      currentVersion: '1.0.0',
      releaseUrl: 'https://github.com/AngleNaris/ShadowTick/releases',
    },
  )
  assert.equal(
    (await readLatestReleaseResponse({
      status: 200,
      ok: true,
      json: async () => ({ tag_name: 'v1.1.0' }),
    }, '1.0.0')).status,
    'available',
  )
  console.log('desktop update checks passed')
}

void main()
