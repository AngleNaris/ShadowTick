const LATEST_RELEASE_API = 'https://api.github.com/repos/AngleNaris/ShadowTick/releases/latest'
const RELEASES_URL = 'https://github.com/AngleNaris/ShadowTick/releases'

function parseStableVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value).trim())
  if (!match) throw new Error('GitHub Release 版本号格式无效')
  return {
    version: `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`,
    parts: match.slice(1).map(Number),
  }
}

function compareStableVersions(left, right) {
  const leftParts = parseStableVersion(left).parts
  const rightParts = parseStableVersion(right).parts
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] > rightParts[index] ? 1 : -1
  }
  return 0
}

async function readLatestReleaseResponse(response, currentVersion) {
  if (response.status === 404) {
    return { status: 'no-release', currentVersion, releaseUrl: RELEASES_URL }
  }
  if (!response.ok) throw new Error(`GitHub 更新检查失败：HTTP ${response.status}`)
  const payload = await response.json()
  const latestVersion = parseStableVersion(payload?.tag_name).version
  return {
    status: compareStableVersions(latestVersion, currentVersion) > 0 ? 'available' : 'up-to-date',
    currentVersion,
    latestVersion,
    releaseUrl: RELEASES_URL,
  }
}

module.exports = {
  LATEST_RELEASE_API,
  RELEASES_URL,
  compareStableVersions,
  readLatestReleaseResponse,
}
