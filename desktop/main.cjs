const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, screen, shell } = require('electron')
const { spawn, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const {
  LATEST_RELEASE_API,
  RELEASES_URL,
  readLatestReleaseResponse,
} = require('./update.cjs')

const projectRoot = path.resolve(__dirname, '..')
if (process.env.SHADOW_MANAGED_PRODUCT_ID === 'shadowtick') {
  const base = process.platform === 'darwin' ? app.getPath('appData') : process.env.APPDATA
  if (base) app.setPath('userData', path.join(base, 'THE SHADOW', 'ShadowTick'))
}

function resolveFfmpeg() {
  const shared = process.env.SHADOW_RUNTIME_FFMPEG
  if (shared && path.isAbsolute(shared) && fs.statSync(shared, { throwIfNoEntry: false })?.isFile()) return shared
  if (process.env.SHADOWTICK_FFMPEG) return process.env.SHADOWTICK_FFMPEG
  if (process.platform === 'darwin') {
    const candidates = [
      app.isPackaged && path.join(process.resourcesPath, 'media', 'ffmpeg'),
      '/opt/homebrew/bin/ffmpeg',
      '/usr/local/bin/ffmpeg',
    ]
    for (const candidate of candidates) {
      if (candidate && fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate
    }
  }
  return 'ffmpeg'
}
const activeSidecars = new Set()
const alignmentRequests = new Map()
const DEFAULT_AI_TIMEOUT_MS = 4 * 60 * 60 * 1000
const DEFAULT_AI_STALL_TIMEOUT_MS = 45 * 60 * 1000
const MAX_WINDOW_HEIGHT = 735
const MAX_AI_LOG_BYTES = 5 * 1024 * 1024
const WHISPER_MODEL_REVISION = '0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf'
const WHISPER_MODEL_BASE_URL = `https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/${WHISPER_MODEL_REVISION}`
const AI_MODEL_PACKAGES = [
  {
    id: 'whisper',
    name: 'Whisper 多语种字符识别',
    description: '中 / 英 / 日 / 韩共享识别核心',
    required: true,
    languages: ['zh', 'en', 'ja', 'ko'],
    entries: [
      ['whisper-large-v3-turbo/config.json', 2263, 'B0253EA6C0D3BEA6B1E19E91A02ACFD3B53F4467362EFCB5A3E6B16C9B3A9B7E', `${WHISPER_MODEL_BASE_URL}/config.json?download=true`],
      ['whisper-large-v3-turbo/model.bin', 1617884929, 'E76620F83D5F5B69EFD3D87E3DC180C1BD21DF9FBEBACFD4335E5E1EFCC018DA', `${WHISPER_MODEL_BASE_URL}/model.bin?download=true`],
      ['whisper-large-v3-turbo/preprocessor_config.json', 340, '7CCC62C6F2765AF1F3B46C00C9B5894426835A05021C8B9C01EECB6DFB542711', `${WHISPER_MODEL_BASE_URL}/preprocessor_config.json?download=true`],
      ['whisper-large-v3-turbo/tokenizer.json', 2710337, '297B13372AC43916285644FB9687ADD3CC62EE2A1ADB60DA3DC25CC94C1871FD', `${WHISPER_MODEL_BASE_URL}/tokenizer.json?download=true`],
      ['whisper-large-v3-turbo/vocabulary.json', 1068114, 'C69260F2AB26D659B7C398F9A2B2B48ED0DF16C3B47D7326782FD9CBA71690C1', `${WHISPER_MODEL_BASE_URL}/vocabulary.json?download=true`],
    ],
  },
  {
    id: 'separator',
    name: 'Kim Vocal 2',
    description: '人声分离',
    required: true,
    entries: [
      ['separator/Kim_Vocal_2.onnx', 66759214, 'CE74EF3B6A6024CE44211A07BE9CF8BC6D87728CC852A68AB34EB8E58CDE9C8B', 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx'],
      ['separator/download_checks.json', 28267, 'D3622E1FA19C161D3CF704927711B453D593A3F1EB0F2E0838C3136907935151', 'https://raw.githubusercontent.com/TRvlvr/application_data/main/filelists/download_checks.json'],
      ['separator/mdx_model_data.json', 15358, '1ACA8F9BCC57233BC714029663A9EC2345D9C7721F91E5E08F46392A879C6A9A', 'https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/model_data_new.json'],
      ['separator/vr_model_data.json', 4380, '6A2021B9AA355C10F845B68C73944D47BD9E1FDF37B8A584B14CE8F88B09BB2F', 'https://raw.githubusercontent.com/TRvlvr/application_data/main/vr_model_data/model_data_new.json'],
    ],
  },
  {
    id: 'sofa',
    name: 'SOFA 普通话歌声对齐',
    description: '普通话歌声强制对齐（可选精修）',
    required: false,
    languages: ['zh'],
    alignerLanguage: 'zh',
    entries: [
      ['sofa/model.onnx', 406671916, '025AE5C6C86F2AFCE4F4A2877550BA33E0E2BEF9121F16B993BD323A0B9957CC'],
      ['sofa/config.yaml', 1651, '7DB9458104ED0511713A77962B9D580EEB894FDBA16F00708FF9B639ED37536D'],
    ],
    prepare: {
      modelSha256: '025AE5C6C86F2AFCE4F4A2877550BA33E0E2BEF9121F16B993BD323A0B9957CC',
      configSha256: '7DB9458104ED0511713A77962B9D580EEB894FDBA16F00708FF9B639ED37536D',
    },
    archive: ['.downloads/pretrained_mandarin_singing.zip', 376818394, '63A8C6191FE6BDF29AC40AF2955EF96816B8391596D94A4340E0F58DCF47F26E', 'https://github.com/qiuqiao/SOFA/releases/download/v1.0.1/pretrained_mandarin_singing.zip'],
  },
  {
    id: 'sofa-en',
    name: 'SOFA 英语歌声对齐',
    description: '英语歌声强制对齐（tgm_en_v100）',
    required: false,
    languages: ['en'],
    alignerLanguage: 'en',
    entries: [
      ['sofa-en/model.onnx', 406664116, '17E8DF243FEB8230E31D993B05366C724C090CE70C29035B1C6BF1F1AB75CDBC'],
      ['sofa-en/config.yaml', 1337, 'C72D9F9FCF7A78709DCE32CF7FCAB553858B38016196A5CA00DFF19B8F3D866B'],
      ['sofa-en/dictionary.txt', 3377772, 'B5AF446C210AC90E521965FF1E47A447A2497520077CFBE87757C6FAAFEACCAA', 'https://github.com/spicytigermeat/SOFA-Models/releases/download/v0.0.5/tgm_sofa_dict.txt'],
    ],
    prepare: {
      modelSha256: '17E8DF243FEB8230E31D993B05366C724C090CE70C29035B1C6BF1F1AB75CDBC',
      configSha256: 'C72D9F9FCF7A78709DCE32CF7FCAB553858B38016196A5CA00DFF19B8F3D866B',
    },
    archive: ['.downloads/tgm_en_v100.ckpt', 406079728, '6ABA5F0BA3461155BF0C20190DF85FAD580DE42409784737573309F6962449FF', 'https://github.com/spicytigermeat/SOFA-Models/releases/download/v1.0.0_en/tgm_en_v100.ckpt'],
  },
  {
    id: 'sofa-ja',
    name: 'SOFA 日语歌声对齐',
    description: '日语歌声强制对齐（v0.0.2 Beta）',
    required: false,
    languages: ['ja'],
    alignerLanguage: 'ja',
    entries: [
      ['sofa-ja/model.onnx', 406662036, '93571510FB1462166FB523DEEA8C7D7DB3FA67068EF85B7A3F97EC0E13CBC752'],
      ['sofa-ja/config.yaml', 1272, 'F5B690AB42440847F0C0C0B868329DED822D1FE050086726C8F6AA7F72C5215C'],
      ['sofa-ja/dictionary.txt', 1199, 'E6943BF1BB2B157A5D2FA9A1FB46FFBAFAA483815BC500BA9826F1D405D26E84'],
    ],
    prepare: {
      modelSha256: '93571510FB1462166FB523DEEA8C7D7DB3FA67068EF85B7A3F97EC0E13CBC752',
      configSha256: 'F5B690AB42440847F0C0C0B868329DED822D1FE050086726C8F6AA7F72C5215C',
      dictionaryMember: 'japanese-dictionary.txt',
      dictionarySha256: 'E6943BF1BB2B157A5D2FA9A1FB46FFBAFAA483815BC500BA9826F1D405D26E84',
    },
    archive: ['.downloads/SOFA_model_JPN_Ver0.0.2_Beta.zip', 1128843230, '3FC7E146B676AC82B89AC86A552F0040B81BE07500DF5756F95B3570064BC77D', 'https://github.com/colstone/SOFA_Models/releases/download/JPN-V0.0.2b/SOFA_model_JPN_Ver0.0.2_Beta.zip'],
  },
  {
    id: 'sofa-ko',
    name: 'SOFA 韩语歌声对齐',
    description: '韩语歌声音素对齐（v0.0.1 Beta）',
    required: false,
    languages: ['ko'],
    alignerLanguage: 'ko',
    entries: [
      ['sofa-ko/model.onnx', 406669316, '7D136A705A44BE76DC20A0002D90808DC78F0C0FF6378306E2526ED53B668431'],
      ['sofa-ko/config.yaml', 1523, '82B9D9347B6F4C3F45409FABBB68E01CEE6EFF7D20C6DDF7553538866206E1B3'],
    ],
    prepare: {
      modelSha256: '7D136A705A44BE76DC20A0002D90808DC78F0C0FF6378306E2526ED53B668431',
      configSha256: '82B9D9347B6F4C3F45409FABBB68E01CEE6EFF7D20C6DDF7553538866206E1B3',
    },
    archive: ['.downloads/SOFA_model_KOR_Ver0.0.1_Beta.zip', 1122223651, 'E871D25F07AE5914F1A0015B1175AF2FAE66D22387A731D37C769EEF9B71D10B', 'https://github.com/colstone/SOFA_Models/releases/download/KOR-V0.01b/SOFA_model_KOR_Ver0.0.1_Beta.zip'],
  },
].map((modelPackage) => ({
  ...modelPackage,
  entries: modelPackage.entries.map(([relativePath, size, sha256, url]) => ({ relativePath, size, sha256, url })),
  archive: modelPackage.archive
    ? (([relativePath, size, sha256, url]) => ({ relativePath, size, sha256, url }))(modelPackage.archive)
    : undefined,
}))
const AI_MODEL_PACKAGE_IDS = new Set(AI_MODEL_PACKAGES.map(({ id }) => id))
const verifiedModelPackages = new Map()
let activeModelDownload = null

function getAiLogPath() {
  const logDirectory = app.getPath('logs')
  fs.mkdirSync(logDirectory, { recursive: true })
  return path.join(logDirectory, 'shadowtick-ai.log')
}

function appendAiLog(event, details = {}) {
  try {
    const logPath = getAiLogPath()
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_AI_LOG_BYTES) {
      fs.renameSync(logPath, `${logPath}.previous`)
    }
    fs.appendFileSync(
      logPath,
      `${JSON.stringify({
        time: new Date().toISOString(),
        event,
        ...details,
      })}\n`,
      'utf8',
    )
  } catch {
    // Logging must never interrupt alignment.
  }
}

function validateAiRequest(request) {
  if (!request || typeof request !== 'object') {
    throw new Error('AI request is invalid')
  }
  if (typeof request.requestId !== 'string' || !request.requestId) {
    throw new Error('AI request ID is missing')
  }
  if (typeof request.mediaPath !== 'string' || !path.isAbsolute(request.mediaPath)) {
    throw new Error('Media path is invalid')
  }
  if (!Array.isArray(request.lines) || request.lines.length === 0 || request.lines.length > 20_000) {
    throw new Error('Lyric lines are invalid')
  }
  if (!Number.isFinite(request.durationMs) || request.durationMs <= 0 ||
    new Set(request.lines.map(line => line?.id)).size !== request.lines.length) {
    throw new Error('AI duration or lyric IDs are invalid')
  }
  for (const line of request.lines) {
    if (
      !line ||
      typeof line.id !== 'string' ||
      typeof line.text !== 'string' ||
      line.text.length > 20_000
    ) {
      throw new Error('A lyric line is invalid')
    }
  }
  if (request.mode !== undefined && request.mode !== 'word') throw new Error('AI mode is invalid')
  if (request.mode === 'word') {
    for (const line of request.lines) {
      if (![line.startMs, line.endMs, request.durationMs].every(Number.isFinite) ||
        line.startMs < 0 || line.endMs <= line.startMs || line.endMs > request.durationMs || line.endMs - line.startMs > 120000 ||
        !Array.isArray(line.units) || !line.units.length || line.units.length > 500 ||
        line.units.some(unit => !unit || typeof unit.id !== 'string' || typeof unit.text !== 'string' || !unit.text) ||
        new Set(line.units.map(unit => unit.id)).size !== line.units.length || line.units.map(unit => unit.text).join('') !== line.text) {
        throw new Error('逐字单元或行区间无效')
      }
    }
  }
}

function createAiModelResources(modelRoot) {
  return {
    modelRoot,
    whisperModel: path.join(modelRoot, 'whisper-large-v3-turbo'),
    separatorModelDir: path.join(modelRoot, 'separator'),
  }
}

function resolveAiModelResources() {
  const managedDefault =
    process.env.SHADOW_MANAGED_PRODUCT_ID === 'shadowtick' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'THE SHADOW', 'ShadowTick', 'ai-models')
      : null
  const modelRoot = process.env.SHADOWTICK_AI_MODEL_ROOT ||
    process.env.SHADOWTICK_AI_CACHE_ROOT ||
    managedDefault ||
    path.join(app.getPath('userData'), 'ai-models')
  return createAiModelResources(path.resolve(modelRoot))
}

function inspectModelPackage(resources, modelPackage) {
  const invalid = []
  const signature = []
  for (const entry of modelPackage.entries) {
    const file = path.join(resources.modelRoot, entry.relativePath)
    try {
      const stat = fs.statSync(file)
      signature.push(
        `${entry.relativePath}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
      )
      if (!stat.isFile() || stat.size !== entry.size) invalid.push(entry)
    } catch {
      signature.push(`${entry.relativePath}:missing`)
      invalid.push(entry)
    }
  }
  return { invalid, signature: signature.join('|') }
}

function rememberVerifiedModelPackage(resources, modelPackage) {
  const inspection = inspectModelPackage(resources, modelPackage)
  if (inspection.invalid.length) return false
  verifiedModelPackages.set(`${resources.modelRoot}:${modelPackage.id}`, inspection.signature)
  return true
}

function sendAiProgress(webContents, requestId, progress, message) {
  if (webContents.isDestroyed()) return
  webContents.send('ai:progress', {
    type: 'progress',
    requestId,
    progress,
    message,
  })
}

function sendModelProgress(webContents, progress, message, packageId = '') {
  if (webContents.isDestroyed()) return
  webContents.send('ai:model-progress', {
    progress: Math.max(0, Math.min(100, Math.round(progress))),
    message,
    packageId,
  })
}

function formatModelBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(0, Math.round(bytes / 1024))} KB`
}

async function hashFile(file, onProgress, signal) {
  signal?.throwIfAborted()
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const input = fs.createReadStream(file, { signal })
    let bytesRead = 0
    input.on('error', reject)
    input.on('data', (chunk) => {
      hash.update(chunk)
      bytesRead += chunk.length
      onProgress?.(bytesRead)
    })
    input.on('end', () => resolve(hash.digest('hex').toUpperCase()))
  })
}

async function verifyModelPackage(resources, modelPackage, onProgress, signal) {
  signal?.throwIfAborted()
  const inspection = inspectModelPackage(resources, modelPackage)
  const cacheKey = `${resources.modelRoot}:${modelPackage.id}`
  if (
    !inspection.invalid.length &&
    verifiedModelPackages.get(cacheKey) === inspection.signature
  ) {
    return { invalid: [], cached: true }
  }

  const invalid = [...inspection.invalid]
  const invalidPaths = new Set(invalid.map((entry) => entry.relativePath))
  const entriesToHash = modelPackage.entries.filter(
    (entry) => !invalidPaths.has(entry.relativePath),
  )
  const totalBytes = entriesToHash.reduce((total, entry) => total + entry.size, 0)
  let completedBytes = 0
  for (const entry of entriesToHash) {
    signal?.throwIfAborted()
    const file = path.join(resources.modelRoot, entry.relativePath)
    let lastReportedAt = 0
    try {
      const actualHash = await hashFile(file, (fileBytes) => {
        const now = Date.now()
        if (now - lastReportedAt < 150 && fileBytes < entry.size) return
        lastReportedAt = now
        onProgress?.(completedBytes + fileBytes, totalBytes, entry)
      }, signal)
      if (actualHash !== entry.sha256) invalid.push(entry)
    } catch {
      signal?.throwIfAborted()
      invalid.push(entry)
    }
    completedBytes += entry.size
  }

  if (invalid.length) {
    verifiedModelPackages.delete(cacheKey)
  } else {
    verifiedModelPackages.set(cacheKey, inspection.signature)
  }
  return { invalid, cached: false }
}

async function downloadModelFile(entry, destination, onProgress) {
  const partial = `${destination}.part`
  await fs.promises.mkdir(path.dirname(destination), { recursive: true })
  await fs.promises.rm(destination, { force: true })

  let partialSize = 0
  try {
    partialSize = (await fs.promises.stat(partial)).size
  } catch {
    partialSize = 0
  }
  if (partialSize > entry.size) {
    await fs.promises.rm(partial, { force: true })
    partialSize = 0
  }
  if (partialSize === entry.size) {
    const partialHash = await hashFile(partial)
    if (partialHash === entry.sha256) {
      await fs.promises.rename(partial, destination)
      onProgress(entry.size)
      return
    }
    await fs.promises.rm(partial, { force: true })
    partialSize = 0
  }

  const controller = new AbortController()
  let stallTimer
  const resetStallTimer = () => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(() => controller.abort(), 120_000)
  }
  resetStallTimer()
  try {
    const headers = partialSize > 0
      ? { Range: `bytes=${partialSize}-` }
      : undefined
    const response = await net.fetch(entry.url, {
      headers,
      redirect: 'follow',
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    const resumed = partialSize > 0 && response.status === 206
    if (!resumed) partialSize = 0
    const output = await fs.promises.open(partial, resumed ? 'a' : 'w')
    let received = partialSize
    let lastReportedAt = 0
    try {
      if (!response.body) throw new Error('下载响应没有数据')
      const reader = response.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        resetStallTimer()
        await output.write(value)
        received += value.byteLength
        const now = Date.now()
        if (now - lastReportedAt >= 150 || received >= entry.size) {
          lastReportedAt = now
          onProgress(received)
        }
      }
    } finally {
      await output.close()
    }
    if (received !== entry.size) {
      throw new Error(`文件尺寸异常：${received} / ${entry.size}`)
    }
    const actualHash = await hashFile(partial)
    if (actualHash !== entry.sha256) {
      await fs.promises.rm(partial, { force: true })
      throw new Error('SHA-256 校验失败')
    }
    await fs.promises.rename(partial, destination)
    onProgress(entry.size)
  } finally {
    clearTimeout(stallTimer)
  }
}

async function downloadModelFileWithRetry(entry, destination, onProgress, onRetry) {
  let lastError
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await downloadModelFile(entry, destination, onProgress)
      return
    } catch (error) {
      lastError = error
      if (attempt < 3) onRetry(attempt + 1)
    }
  }
  throw new Error(`模型下载失败：${path.basename(entry.relativePath)} · ${lastError?.message || lastError}`)
}

function prepareSofaModel(resources, webContents, modelPackage, progressStart, progressSpan) {
  const sidecar = resolveSidecarCommand()
  if (!fs.existsSync(sidecar.command)) {
    throw new Error(process.platform === 'darwin'
      ? '可选 AI 引擎尚未配置，基础播放与手动打轴仍可正常使用。如需转换并使用歌声对齐模型，请在 ShadowManager 中配置共享 Python 环境，或配置本机 Python 路径（SHADOWTICK_AI_PYTHON）后重试。'
      : '本地 AI 引擎尚未安装，请重新安装 ShadowTick 或在 ShadowManager 中修复。')
  }
  const archive = path.join(resources.modelRoot, modelPackage.archive.relativePath)
  const modelEntry = modelPackage.entries.find(({ relativePath }) => relativePath.endsWith('/model.onnx'))
  const outputRoot = path.dirname(path.join(resources.modelRoot, modelEntry.relativePath))
  const prepare = modelPackage.prepare
  return new Promise((resolve, reject) => {
    const child = spawn(sidecar.command, [
      ...sidecar.args,
      '--prepare-sofa',
      archive,
      outputRoot,
      prepare.modelSha256,
      prepare.configSha256,
      prepare.dictionaryMember || '',
      prepare.dictionarySha256 || '',
    ], {
      cwd: sidecar.cwd || path.dirname(sidecar.command),
      detached: process.platform === 'darwin',
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    activeSidecars.add(child)
    const output = readline.createInterface({ input: child.stdout })
    let settled = false
    let stderr = ''
    output.on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (message.type === 'progress') {
        sendModelProgress(
          webContents,
          progressStart + ((Number(message.progress) || 0) / 100) * progressSpan,
          message.message,
          modelPackage.id,
        )
      } else if (message.type === 'result') {
        settled = true
        resolve()
      } else if (message.type === 'error') {
        settled = true
        reject(new Error(message.message || 'SOFA 模型转换失败'))
      }
    })
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-8000) })
    child.on('error', (error) => {
      if (!settled) { settled = true; reject(error) }
    })
    child.on('close', (code) => {
      activeSidecars.delete(child)
      output.close()
      if (!settled) reject(new Error(stderr.trim() || `SOFA 模型转换进程异常退出，代码 ${code}`))
    })
  })
}

function getAiRuntimeStatus() {
  const sidecar = resolveSidecarCommand()
  const ready = Boolean(sidecar.command && fs.existsSync(sidecar.command))
  const optional = process.platform === 'darwin'
  return {
    ready,
    optional,
    summary: ready
      ? '可选 AI 对齐引擎已就绪'
      : optional
        ? '基础功能已就绪 · 可选 AI 引擎尚未配置'
        : '基础功能已就绪 · 本地 AI 引擎尚未安装',
    guidance: ready
      ? ''
      : optional
        ? '音视频播放、波形与手动打轴可直接使用。如需启用本地 AI 自动对齐，请在 ShadowManager 中配置共享 Python 环境，或将本机 Python 路径写入 SHADOWTICK_AI_PYTHON 后重启应用。'
        : '音视频播放与手动打轴可直接使用。如需使用 AI 自动对齐，请重新安装 ShadowTick 或在 ShadowManager 中修复运行环境。',
  }
}

function getAiModelStatus() {
  const resources = resolveAiModelResources()
  return {
    modelRoot: resources.modelRoot,
    downloading: Boolean(activeModelDownload),
    runtime: getAiRuntimeStatus(),
    packages: AI_MODEL_PACKAGES.map((modelPackage) => ({
      id: modelPackage.id,
      name: modelPackage.name,
      description: modelPackage.description,
      size: modelPackage.archive
        ? modelPackage.archive.size + modelPackage.entries.filter(({ url }) => url).reduce((sum, entry) => sum + entry.size, 0)
        : modelPackage.entries.reduce((sum, entry) => sum + entry.size, 0),
      ready: inspectModelPackage(resources, modelPackage).invalid.length === 0,
      required: modelPackage.required,
      languages: modelPackage.languages,
    })),
  }
}

async function downloadAiModelPackages(ids, webContents) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !AI_MODEL_PACKAGE_IDS.has(id))) {
    throw new Error('请选择要下载的模型')
  }
  if (activeModelDownload) throw new Error('已有模型正在下载')
  const resources = resolveAiModelResources()
  const selected = [...new Set(ids)].map((id) => AI_MODEL_PACKAGES.find((item) => item.id === id))
  // SQLite releases the writer lock even if a separate CLI or desktop process exits mid-download.
  fs.mkdirSync(resources.modelRoot, {recursive: true})
  const {DatabaseSync} = require('node:sqlite')
  const lock = new DatabaseSync(path.join(resources.modelRoot, '.download-lock.sqlite'))
  try {
    lock.exec('BEGIN IMMEDIATE')
  } catch (error) {
    lock.close()
    throw error.errcode === 5 ? new Error('另一个进程正在安装模型') : error
  }
  activeModelDownload = (async () => {
    const work = []
    for (const modelPackage of selected) {
      const verification = await verifyModelPackage(resources, modelPackage)
      if (!verification.invalid.length) continue
      const prepare = Boolean(
        modelPackage.prepare && verification.invalid.some(({ url }) => !url),
      )
      const entries = verification.invalid.filter(({ url }) => url)
      if (prepare) entries.unshift(modelPackage.archive)
      work.push({ modelPackage, entries, prepare })
    }
    const totalBytes = work.flatMap(({ entries }) => entries).reduce((sum, entry) => sum + entry.size, 0)
    let completedBytes = 0
    let reportedBytes = 0
    for (const { modelPackage, entries } of work) {
      for (const entry of entries) {
        const destination = path.join(resources.modelRoot, entry.relativePath)
        await downloadModelFileWithRetry(
          entry,
          destination,
          (fileBytes) => {
            reportedBytes = Math.max(reportedBytes, completedBytes + fileBytes)
            const ratio = totalBytes ? reportedBytes / totalBytes : 1
            sendModelProgress(
              webContents,
              Math.min(90, ratio * 90),
              `正在下载 ${modelPackage.name} · ${formatModelBytes(reportedBytes)} / ${formatModelBytes(totalBytes)}`,
              modelPackage.id,
            )
          },
          (attempt) => sendModelProgress(webContents, totalBytes ? (reportedBytes / totalBytes) * 90 : 0, `下载中断，正在重试 ${attempt} / 3`, modelPackage.id),
        )
        completedBytes += entry.size
        reportedBytes = Math.max(reportedBytes, completedBytes)
      }
    }
    const prepareItems = work.filter(({ prepare }) => prepare)
    for (const [index, { modelPackage }] of prepareItems.entries()) {
      const progressStart = 90 + (index / prepareItems.length) * 9
      const progressSpan = 9 / prepareItems.length
      sendModelProgress(webContents, progressStart, `正在准备 ${modelPackage.name}`, modelPackage.id)
      await prepareSofaModel(resources, webContents, modelPackage, progressStart, progressSpan)
      await fs.promises.rm(path.join(resources.modelRoot, modelPackage.archive.relativePath), { force: true })
    }
    for (const { modelPackage } of work) {
      const verification = await verifyModelPackage(resources, modelPackage)
      if (verification.invalid.length) {
        throw new Error(`${modelPackage.name} 校验失败：${path.basename(verification.invalid[0].relativePath)}`)
      }
      rememberVerifiedModelPackage(resources, modelPackage)
    }
    sendModelProgress(webContents, 100, '所选模型已下载并通过校验')
    return getAiModelStatus()
  })().finally(() => { lock.close(); activeModelDownload = null })
  return await activeModelDownload
}

async function checkForGithubUpdate() {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await net.fetch(LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      redirect: 'follow',
      signal: controller.signal,
    })
    return await readLatestReleaseResponse(response, app.getVersion())
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('GitHub 更新检查超时')
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

async function ensureAiModelResources(webContents, requestId, wordMode = false, signal) {
  const resources = resolveAiModelResources()
  const requiredPackages = AI_MODEL_PACKAGES.filter(({ required, id }) => required && (!wordMode || id === 'separator'))
  const missing = []
  let usedCacheOnly = true
  sendAiProgress(webContents, requestId, 1, '正在校验用户模型目录')
  for (const [index, modelPackage] of requiredPackages.entries()) {
    signal?.throwIfAborted()
    const verification = await verifyModelPackage(resources, modelPackage, (checked, total, entry) => {
      usedCacheOnly = false
      const ratio = total ? checked / total : 1
      sendAiProgress(webContents, requestId, 1 + Math.round(((index + ratio) / requiredPackages.length) * 9), `正在校验 ${modelPackage.name} · ${path.basename(entry.relativePath)}`)
    }, signal)
    if (verification.invalid.length) missing.push(modelPackage.name)
  }
  if (missing.length) {
    throw new Error(`缺少 AI 对齐模型：${missing.join('、')}。请在设置 > 模型中下载。`)
  }
  const progressFloor = usedCacheOnly ? 1 : 10
  const sofaModels = Object.fromEntries(
    AI_MODEL_PACKAGES
      .filter(({ alignerLanguage }) => alignerLanguage)
      .filter((modelPackage) => inspectModelPackage(resources, modelPackage).invalid.length === 0)
      .map((modelPackage) => {
        const model = modelPackage.entries.find(({ relativePath }) => relativePath.endsWith('/model.onnx'))
        const dictionary = modelPackage.entries.find(({ relativePath }) => relativePath.endsWith('/dictionary.txt'))
        return [modelPackage.alignerLanguage, {
          model: path.join(resources.modelRoot, model.relativePath),
          dictionary: dictionary ? path.join(resources.modelRoot, dictionary.relativePath) : '',
        }]
      }),
  )
  sendAiProgress(webContents, requestId, progressFloor, '用户模型校验完成 · 正在启动离线 AI 引擎')
  return { resources, progressFloor, sofaModels }
}

function stopSidecar(child) {
  if (!child || child.exitCode !== null || child.killed) return
  if (process.platform === 'darwin' && child.pid) {
    // Python may be waiting on a Whisper/FFmpeg worker. Terminate the whole
    // group created for this request without touching other app processes.
    try { process.kill(-child.pid, 'SIGTERM'); return } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
    return
  }
  child.kill('SIGTERM')
}

function resolveSidecarCommand() {
  const root = app.isPackaged ? path.join(process.resourcesPath, 'ai-source') : path.join(projectRoot, 'ai-sidecar')
  // electron-builder places this entry in extraResources, outside app.asar.
  const sharedModule = app.isPackaged ? path.join(process.resourcesPath, 'shared-ai.cjs') : './shared-ai.cjs'
  const shared = require(sharedModule).sharedAi(root)
  if (shared) return shared
  const configuredExecutable = process.env.SHADOWTICK_AI_EXECUTABLE
  if (configuredExecutable) return { command: configuredExecutable, args: [] }

  if (process.platform === 'darwin') {
    const python = process.env.SHADOWTICK_AI_PYTHON
    if (python && path.isAbsolute(python)) {
      return { command: python, args: ['-B', '-E', '-s', '-m', 'shadowtick_ai'], cwd: root }
    }
  }
  if (app.isPackaged) {
    const executable = path.join(
      process.resourcesPath,
      'ai-sidecar',
      process.platform === 'win32' ? 'shadowtick-ai.exe' : 'shadowtick-ai',
    )
    return { command: executable, args: [] }
  }

  const python = process.env.SHADOWTICK_AI_PYTHON || path.join(
    projectRoot,
    '.ai-runtime',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  )
  return {
    command: python,
    args: ['-m', 'shadowtick_ai'],
    cwd: path.join(projectRoot, 'ai-sidecar'),
  }
}

async function runAiSidecar(request, webContents, signal) {
  validateAiRequest(request)
  const sidecar = resolveSidecarCommand()
  const logPath = getAiLogPath()
  if (!fs.existsSync(sidecar.command)) {
    throw new Error(process.platform === 'darwin'
      ? '可选 AI 引擎尚未配置，基础播放与手动打轴仍可正常使用。如需启用 AI 自动对齐，请在 ShadowManager 中配置共享 Python 环境，或将本机 Python 路径写入 SHADOWTICK_AI_PYTHON 后重启应用。'
      : '本地 AI 引擎尚未安装，请重新安装 ShadowTick 或在 ShadowManager 中修复。')
  }
  const {
    resources: aiModels,
    progressFloor,
    sofaModels,
  } = await ensureAiModelResources(webContents, request.requestId, request.mode === 'word', signal)
  signal?.throwIfAborted()

  const sofaEnvironment = {}
  for (const language of ['zh', 'en', 'ja', 'ko']) {
    const suffix = language.toUpperCase()
    sofaEnvironment[`SHADOWTICK_SOFA_${suffix}_ONNX`] =
      process.env[`SHADOWTICK_SOFA_${suffix}_ONNX`] || sofaModels[language]?.model || ''
    sofaEnvironment[`SHADOWTICK_SOFA_${suffix}_DICTIONARY`] =
      process.env[`SHADOWTICK_SOFA_${suffix}_DICTIONARY`] || sofaModels[language]?.dictionary || ''
  }

  return new Promise((resolve, reject) => {
    appendAiLog('request-start', {
      requestId: request.requestId,
      packaged: app.isPackaged,
      sidecar: sidecar.command,
      mediaName: path.basename(request.mediaPath),
      durationMs: request.durationMs,
      lineCount: request.lines.length,
      offlineModels: true,
    })

    // audio-separator also launches a bare 'ffmpeg', independently of the
    // sidecar's explicit FFmpeg command. Finder does not inherit shell PATH.
    const ffmpeg = process.platform === 'darwin' ? resolveFfmpeg() : null
    const mediaEnv = ffmpeg ? {
      SHADOWTICK_FFMPEG: ffmpeg,
      ...(path.isAbsolute(ffmpeg) ? {
        PATH: [path.dirname(ffmpeg), process.env.PATH || '/usr/bin:/bin'].join(path.delimiter),
      } : {}),
    } : {}
    const child = spawn(sidecar.command, sidecar.args, {
      cwd: sidecar.cwd || path.dirname(sidecar.command),
      detached: process.platform === 'darwin',
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        ...mediaEnv,
        PYTHONUNBUFFERED: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        HF_HUB_OFFLINE: '1',
        HF_HUB_DISABLE_TELEMETRY: '1',
        TRANSFORMERS_OFFLINE: '1',
        SHADOWTICK_WHISPER_MODEL: aiModels.whisperModel,
        SHADOWTICK_WHISPER_CPU_MODEL: aiModels.whisperModel,
        SHADOWTICK_SEPARATOR_MODEL_DIR: aiModels.separatorModelDir,
        SHADOWTICK_SOFA_ONNX: process.env.SHADOWTICK_SOFA_ONNX || sofaEnvironment.SHADOWTICK_SOFA_ZH_ONNX,
        ...sofaEnvironment,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    activeSidecars.add(child)
    const output = readline.createInterface({ input: child.stdout })
    let settled = false
    let stderr = ''
    const mapSidecarProgress = (progress) => (
      progressFloor + Math.round((progress / 99) * (99 - progressFloor))
    )
    let displayedProgress = progressFloor
    let progressTarget = displayedProgress
    let progressCeiling = mapSidecarProgress(4)
    let progressMessage = '正在初始化离线 AI 引擎 · 首次加载模型可能需要较长时间'
    let timeout
    let stallTimeout
    const stageCeiling = (progress) => {
      if (progress < 5) return 4
      if (progress < 38) return 37
      if (progress < 48) return 47
      if (progress < 78) return 77
      if (progress < 88) return 87
      if (progress < 98) return 97
      return 99
    }
    const sendProgress = () => sendAiProgress(
      webContents,
      request.requestId,
      displayedProgress,
      progressMessage,
    )
    sendProgress()
    const progressTimer = setInterval(() => {
      if (settled) return
      const limit = Math.max(progressTarget, progressCeiling)
      if (displayedProgress >= limit) return
      displayedProgress = Math.min(limit, displayedProgress + 1)
      sendProgress()
    }, 650)
    const stopProgress = () => clearInterval(progressTimer)
    const configuredTimeout = Number(process.env.SHADOWTICK_AI_TIMEOUT_MS)
    const timeoutMs = (
      Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? configuredTimeout
        : DEFAULT_AI_TIMEOUT_MS
    )
    const configuredStallTimeout = Number(process.env.SHADOWTICK_AI_STALL_TIMEOUT_MS)
    const stallTimeoutMs = (
      Number.isFinite(configuredStallTimeout) && configuredStallTimeout > 0
        ? configuredStallTimeout
        : DEFAULT_AI_STALL_TIMEOUT_MS
    )
    const rejectForTimeout = (message) => {
      if (settled) return
      settled = true
      stopProgress()
      stopSidecar(child)
      appendAiLog('request-timeout', {
        requestId: request.requestId,
        message,
      })
      reject(new Error(`${message}（诊断日志：${logPath}）`))
    }
    const resetStallTimeout = () => {
      clearTimeout(stallTimeout)
      stallTimeout = setTimeout(
        () => rejectForTimeout('AI 对齐长时间没有产生新结果，已停止本地推理进程'),
        stallTimeoutMs,
      )
    }
    timeout = setTimeout(
      () => rejectForTimeout('AI 对齐超过最长运行时间，已停止本地推理进程'),
      timeoutMs,
    )
    resetStallTimeout()
    const stopOnDestroyed = () => stopSidecar(child)
    const cancel = () => rejectForTimeout('AI 对齐已取消')
    signal?.addEventListener('abort', cancel, { once: true })
    webContents.once('destroyed', stopOnDestroyed)

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString()
      stderr = `${stderr}${text}`.slice(-8000)
      resetStallTimeout()
      appendAiLog('sidecar-stderr', {
        requestId: request.requestId,
        text: text.slice(-4000),
      })
    })

    output.on('line', (line) => {
      resetStallTimeout()
      let message
      try {
        message = JSON.parse(line)
      } catch {
        appendAiLog('sidecar-output', {
          requestId: request.requestId,
          text: line.slice(-4000),
        })
        return
      }
      if (message.requestId !== request.requestId) return
      appendAiLog(`sidecar-${message.type || 'message'}`, {
        requestId: request.requestId,
        progress: message.progress,
        message: message.message,
        details: message.details,
        backend: message.backend,
        warnings: message.warnings,
      })
      if (message.type === 'progress') {
        const rawProgress = Math.max(
          1,
          Math.min(99, Math.round(Number(message.progress) || 1)),
        )
        const nextProgress = mapSidecarProgress(rawProgress)
        progressTarget = Math.max(progressTarget, nextProgress)
        progressCeiling = Math.max(
          progressCeiling,
          mapSidecarProgress(stageCeiling(rawProgress)),
        )
        progressMessage = message.message || progressMessage
        sendProgress()
        return
      }
      if (message.type === 'word-result' && request.mode === 'word') {
        webContents.send('ai:progress', {
          requestId: request.requestId,
          progress: displayedProgress,
          message: '本行逐字结果已生成',
          wordResult: { id: message.id, words: message.words },
        })
        return
      }
      if (message.type === 'result') {
        settled = true
        stopProgress()
        clearTimeout(timeout)
        clearTimeout(stallTimeout)
        resolve({
          aligned: message.aligned,
          words: message.words,
          results: message.results,
          failures: message.failures,
          backend: message.backend,
          language: message.language,
          warnings: message.warnings || [],
        })
        return
      }
      if (message.type === 'error') {
        settled = true
        stopProgress()
        clearTimeout(timeout)
        clearTimeout(stallTimeout)
        reject(
          new Error(
            `${message.message || '本地 AI 对齐失败'}（诊断日志：${logPath}）`,
          ),
        )
      }
    })

    child.on('error', (error) => {
      stopProgress()
      clearTimeout(timeout)
      clearTimeout(stallTimeout)
      appendAiLog('sidecar-spawn-error', {
        requestId: request.requestId,
        message: error.message,
      })
      if (!settled) {
        settled = true
        reject(new Error(`${error.message}（诊断日志：${logPath}）`))
      }
    })
    child.on('close', (code, exitSignal) => {
      stopProgress()
      clearTimeout(timeout)
      clearTimeout(stallTimeout)
      activeSidecars.delete(child)
      webContents.removeListener('destroyed', stopOnDestroyed)
      signal?.removeEventListener('abort', cancel)
      output.close()
      appendAiLog('sidecar-close', {
        requestId: request.requestId,
        code,
        signal: exitSignal,
        settled,
        stderr: stderr.trim().slice(-4000),
      })
      if (!settled) {
        settled = true
        reject(
          new Error(
            `${
              stderr.trim() ||
              `本地 AI 进程异常退出${code === null ? '' : `，代码 ${code}`}`
            }（诊断日志：${logPath}）`,
          ),
        )
      }
    })

    child.stdin.end(`${JSON.stringify({ command: 'align', ...request })}\n`)
  })
}

function createWindow() {
  const { width: workAreaWidth, height: workAreaHeight } = screen.getPrimaryDisplay().workAreaSize
  const windowWidth = Math.min(1280, workAreaWidth)
  const windowHeight = Math.min(MAX_WINDOW_HEIGHT, workAreaHeight)
  const window = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    minWidth: Math.min(900, windowWidth),
    minHeight: Math.min(680, windowHeight),
    maxHeight: windowHeight,
    backgroundColor: '#111315',
    ...(process.platform !== 'darwin' ? {
      autoHideMenuBar: true,
      icon: app.isPackaged
        ? path.join(process.resourcesPath, 'app-icon.ico')
        : path.join(projectRoot, 'build', 'icon.ico'),
    } : {}),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (process.platform !== 'darwin') window.setMenuBarVisibility(false)
  window.once('ready-to-show', () => window.show())
  const devUrl = process.env.SHADOWTICK_DEV_URL
  if (devUrl) void window.loadURL(devUrl)
  else void window.loadFile(path.join(projectRoot, 'dist', 'index.html'))
}

function emitProbeReport(payload) {
  const line = `${JSON.stringify(payload)}\n`
  const reportFile = process.env.SHADOW_PROBE_REPORT_FILE
  if (reportFile) {
    try {
      fs.writeFileSync(reportFile, line, 'utf8')
    } catch {
      // ignore file write fallback errors
    }
  }
  try {
    fs.writeSync(1, line)
  } catch {
    try {
      process.stdout.write(line)
    } catch {
      // Windows GUI subsystem may detach stdout when not piped
    }
  }
}

function runShadowProbeIfRequested() {
  const isVersion = process.argv.includes('--shadow-version')
  const isSelfTest = process.argv.includes('--shadow-self-test')
  if (!isVersion && !isSelfTest) return false

  const version = app.getVersion()
  if (isVersion && !isSelfTest) {
    emitProbeReport({
      schemaVersion: 1,
      productId: 'shadowtick',
      version,
      ok: true,
      checks: [{ id: 'version', ok: true }],
    })
    app.exit(0)
    return true
  }

  const sidecar = resolveSidecarCommand()
  const sidecarOk = Boolean(sidecar.command && fs.existsSync(sidecar.command))

  const ffmpegCmd = resolveFfmpeg()
  const ffRes = spawnSync(ffmpegCmd, ['-version'], {
    windowsHide: true,
    stdio: 'pipe',
    timeout: 10_000,
  })
  const ffmpegOk = !ffRes.error && ffRes.status === 0

  let modelDirOk = false
  let modelsMissing = false
  try {
    const res = resolveAiModelResources()
    fs.mkdirSync(res.modelRoot, { recursive: true })
    modelDirOk = fs.existsSync(res.modelRoot)
    const reqPkgs = AI_MODEL_PACKAGES.filter(p => p.required)
    modelsMissing = reqPkgs.some(p => inspectModelPackage(res, p).invalid.length > 0)
  } catch {
    modelDirOk = false
  }

  const sidecarOptional = process.platform === 'darwin'
  const allOk = (sidecarOptional || sidecarOk) && ffmpegOk && modelDirOk
  emitProbeReport({
    schemaVersion: 1,
    productId: 'shadowtick',
    version,
    ok: allOk,
    checks: [
      sidecarOptional
        ? {
            id: 'ai-sidecar',
            ok: true,
            optionalMissing: !sidecarOk,
            detail: sidecarOk ? '可选 AI 引擎已就绪' : '基础功能就绪；可选 AI 引擎尚未配置',
          }
        : { id: 'ai-sidecar', ok: sidecarOk },
      {
        id: 'ffmpeg',
        ok: ffmpegOk,
        detail: ffmpegOk ? '基础音视频播放与内置 FFmpeg 就绪' : '内置 FFmpeg 不可用',
      },
      { id: 'model-dir', ok: modelDirOk },
      { id: 'offline-models', ok: true, optionalMissing: modelsMissing },
    ],
  })
  app.exit(allOk ? 0 : 1)
  return true
}

async function modelCli(args) {
  const [action,...ids] = args
  if (action === 'list' && !ids.length) return getAiModelStatus()
  if (action === 'verify' && ids.length) {
    const resources = resolveAiModelResources()
    const reports = []
    for (const id of ids) {
      const item = AI_MODEL_PACKAGES.find(pkg => pkg.id === id)
      if (!item) throw Error('Unknown model package: ' + id)
      const {invalid} = await verifyModelPackage(resources, item)
      reports.push({id, invalid: invalid.map(entry => entry.relativePath)})
    }
    return {verified: reports.every(report => !report.invalid.length), packages: reports}
  }
  if (action === 'install' && ids.length) return downloadAiModelPackages(ids, {isDestroyed: () => true})
  throw Error('Expected models list, verify ID... or install ID...')
}

app.whenReady().then(async () => {
  const modelIndex = process.argv.indexOf('--shadow-model-cli')
  if (modelIndex !== -1) {
    try {
      const data = await modelCli(process.argv.slice(modelIndex + 1))
      fs.writeSync(1, JSON.stringify({data}) + '\n')
      app.exit(0)
    } catch (error) {
      fs.writeSync(2, String(error.message) + '\n')
      app.exit(1)
    }
    return
  }
  if (runShadowProbeIfRequested()) return
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { label: '编辑', submenu: [
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ] },
      { role: 'windowMenu' },
    ]))
    if (app.isPackaged) {
      // Raw raster from the same square ICNS. Do not ask Icon Services to theme it.
      const icon = nativeImage.createFromPath(path.join(process.resourcesPath, 'dock-icon.png'))
      if (icon.isEmpty()) throw Error('Missing macOS Dock artwork')
      app.dock.setIcon(icon)
    }
  } else {
    Menu.setApplicationMenu(null)
  }
  ipcMain.handle('app:get-info', () => ({
    name: 'ShadowTick',
    version: app.getVersion(),
  }))
  ipcMain.handle('app:check-for-updates', () => checkForGithubUpdate())
  ipcMain.handle('app:open-releases', () => {
    const mgr = process.env.SHADOW_MANAGER_EXE
    if (mgr && fs.existsSync(mgr)) {
      spawn(mgr, ['--product', 'shadowtick'], { detached: true, stdio: 'ignore', windowsHide: false }).unref()
      return
    }
    return shell.openExternal(RELEASES_URL)
  })
  ipcMain.handle('ai:get-model-status', () => getAiModelStatus())
  ipcMain.handle('ai:download-models', async (event, ids) => (
    await downloadAiModelPackages(ids, event.sender)
  ))
  ipcMain.handle('media:select-file', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        {
          name: '音频或视频',
          extensions: [
            'wav',
            'mp3',
            'flac',
            'm4a',
            'aac',
            'ogg',
            'mp4',
            'mov',
            'mkv',
            'webm',
          ],
        },
      ],
    })
    return result.canceled ? '' : result.filePaths[0] || ''
  })
  ipcMain.handle('ai:align-lyrics', async (event, request) => {
    validateAiRequest(request)
    const key = `${event.sender.id}:${request.requestId}`
    if ([...alignmentRequests.keys()].some(id => id.startsWith(`${event.sender.id}:`))) throw new Error('已有 AI 对齐正在运行，请等待完成或取消')
    const controller = new AbortController()
    alignmentRequests.set(key, controller)
    try {
      return await runAiSidecar(request, event.sender, controller.signal)
    } catch (error) {
      if (request.mode === 'word' || controller.signal.aborted) throw error
      const message = error instanceof Error ? error.message : String(error)
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options = {
        type: 'error',
        title: 'AI 对齐失败',
        message: '本次 AI 对齐未完成',
        detail: message,
        buttons: ['确定'],
        noLink: true,
      }
      if (owner) await dialog.showMessageBox(owner, options)
      else await dialog.showMessageBox(options)
      throw error
    } finally {
      alignmentRequests.delete(key)
    }
  })
  ipcMain.handle('ai:cancel-alignment', (event, requestId) => {
    alignmentRequests.get(`${event.sender.id}:${requestId}`)?.abort()
  })
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

if (process.platform === 'darwin') {
  process.once('SIGTERM', () => app.quit())
}

app.on('before-quit', () => {
  for (const child of activeSidecars) stopSidecar(child)
})
