const { app, BrowserWindow, dialog, ipcMain, Menu, net, screen } = require('electron')
const { spawn, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const projectRoot = path.resolve(__dirname, '..')
const activeSidecars = new Set()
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
    name: 'SOFA Mandarin',
    description: '普通话歌声强制对齐（可选精修）',
    required: false,
    languages: ['zh'],
    entries: [
      ['sofa/model.onnx', 406671916, '025AE5C6C86F2AFCE4F4A2877550BA33E0E2BEF9121F16B993BD323A0B9957CC'],
      ['sofa/config.yaml', 1651, '7DB9458104ED0511713A77962B9D580EEB894FDBA16F00708FF9B639ED37536D'],
    ],
    archive: ['.downloads/pretrained_mandarin_singing.zip', 376818394, '63A8C6191FE6BDF29AC40AF2955EF96816B8391596D94A4340E0F58DCF47F26E', 'https://github.com/qiuqiao/SOFA/releases/download/v1.0.1/pretrained_mandarin_singing.zip'],
  },
].map((modelPackage) => ({
  ...modelPackage,
  entries: modelPackage.entries.map(([relativePath, size, sha256, url]) => ({ relativePath, size, sha256, url })),
  archive: modelPackage.archive
    ? (([relativePath, size, sha256, url]) => ({ relativePath, size, sha256, url }))(modelPackage.archive)
    : undefined,
}))
const AI_MODEL_OPTIONS = [
  { id: 'separator', packageId: 'separator', name: 'Kim Vocal 2', description: '人声分离', required: true },
  { id: 'whisper-zh', packageId: 'whisper', name: 'Whisper 中文字符识别', description: '与其他语言共享多语种核心', required: true, languages: ['zh'] },
  { id: 'whisper-en', packageId: 'whisper', name: 'Whisper English 字符识别', description: '与其他语言共享多语种核心', required: false, languages: ['en'] },
  { id: 'whisper-ja', packageId: 'whisper', name: 'Whisper 日本語字符识别', description: '与其他语言共享多语种核心', required: false, languages: ['ja'] },
  { id: 'whisper-ko', packageId: 'whisper', name: 'Whisper 한국어字符识别', description: '与其他语言共享多语种核心', required: false, languages: ['ko'] },
  { id: 'sofa', packageId: 'sofa', name: 'SOFA Mandarin', description: '普通话歌声强制对齐（可选精修）', required: false, languages: ['zh'] },
]
const AI_MODEL_OPTION_IDS = new Set(AI_MODEL_OPTIONS.map(({ id }) => id))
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
}

function createAiModelResources(modelRoot) {
  return {
    modelRoot,
    whisperModel: path.join(modelRoot, 'whisper-large-v3-turbo'),
    separatorModelDir: path.join(modelRoot, 'separator'),
    sofaModel: path.join(modelRoot, 'sofa', 'model.onnx'),
  }
}

function resolveAiModelResources() {
  const modelRoot = process.env.SHADOWTICK_AI_MODEL_ROOT ||
    process.env.SHADOWTICK_AI_CACHE_ROOT ||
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

async function hashFile(file, onProgress) {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const input = fs.createReadStream(file)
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

async function verifyModelPackage(resources, modelPackage, onProgress) {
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
    const file = path.join(resources.modelRoot, entry.relativePath)
    let lastReportedAt = 0
    try {
      const actualHash = await hashFile(file, (fileBytes) => {
        const now = Date.now()
        if (now - lastReportedAt < 150 && fileBytes < entry.size) return
        lastReportedAt = now
        onProgress?.(completedBytes + fileBytes, totalBytes, entry)
      })
      if (actualHash !== entry.sha256) invalid.push(entry)
    } catch {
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

function prepareSofaModel(resources, webContents) {
  const sidecar = resolveSidecarCommand()
  if (!fs.existsSync(sidecar.command)) {
    throw new Error('本地 AI 运行时尚未安装。请重新安装 ShadowTick。')
  }
  const archive = path.join(resources.modelRoot, AI_MODEL_PACKAGES.find(({ id }) => id === 'sofa').archive.relativePath)
  const outputRoot = path.dirname(resources.sofaModel)
  return new Promise((resolve, reject) => {
    const child = spawn(sidecar.command, [...sidecar.args, '--prepare-sofa', archive, outputRoot], {
      cwd: sidecar.cwd || path.dirname(sidecar.command),
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' },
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
        sendModelProgress(webContents, 90 + (Number(message.progress) || 0) / 10, message.message, 'sofa')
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

function getAiModelStatus() {
  const resources = resolveAiModelResources()
  return {
    modelRoot: resources.modelRoot,
    downloading: Boolean(activeModelDownload),
    packages: AI_MODEL_OPTIONS.map((option) => {
      const modelPackage = AI_MODEL_PACKAGES.find(({ id }) => id === option.packageId)
      return {
        id: option.id,
        name: option.name,
        description: option.description,
        size: modelPackage.archive?.size || modelPackage.entries.reduce((sum, entry) => sum + entry.size, 0),
        ready: inspectModelPackage(resources, modelPackage).invalid.length === 0,
        required: option.required,
        languages: option.languages,
      }
    }),
  }
}

async function downloadAiModelPackages(ids, webContents) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !AI_MODEL_OPTION_IDS.has(id))) {
    throw new Error('请选择要下载的模型')
  }
  if (activeModelDownload) throw new Error('已有模型正在下载')
  const resources = resolveAiModelResources()
  const packageIds = new Set(
    ids.map((id) => AI_MODEL_OPTIONS.find((item) => item.id === id).packageId),
  )
  const selected = [...packageIds].map((id) => AI_MODEL_PACKAGES.find((item) => item.id === id))
  activeModelDownload = (async () => {
    const work = []
    for (const modelPackage of selected) {
      const verification = await verifyModelPackage(resources, modelPackage)
      if (!verification.invalid.length) continue
      if (modelPackage.archive) work.push({ modelPackage, entries: [modelPackage.archive] })
      else work.push({ modelPackage, entries: verification.invalid })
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
      if (modelPackage.id === 'sofa') {
        sendModelProgress(webContents, 91, '正在将 SOFA checkpoint 转换为 ONNX', 'sofa')
        await prepareSofaModel(resources, webContents)
        await fs.promises.rm(path.join(resources.modelRoot, modelPackage.archive.relativePath), { force: true })
      }
      const verification = await verifyModelPackage(resources, modelPackage)
      if (verification.invalid.length) {
        throw new Error(`${modelPackage.name} 校验失败：${path.basename(verification.invalid[0].relativePath)}`)
      }
      rememberVerifiedModelPackage(resources, modelPackage)
    }
    sendModelProgress(webContents, 100, '所选模型已下载并通过校验')
    return getAiModelStatus()
  })().finally(() => { activeModelDownload = null })
  return await activeModelDownload
}

async function ensureAiModelResources(webContents, requestId) {
  const resources = resolveAiModelResources()
  const requiredPackages = AI_MODEL_PACKAGES.filter(({ required }) => required)
  const missing = []
  let usedCacheOnly = true
  sendAiProgress(webContents, requestId, 1, '正在校验用户模型目录')
  for (const [index, modelPackage] of requiredPackages.entries()) {
    const verification = await verifyModelPackage(resources, modelPackage, (checked, total, entry) => {
      usedCacheOnly = false
      const ratio = total ? checked / total : 1
      sendAiProgress(webContents, requestId, 1 + Math.round(((index + ratio) / requiredPackages.length) * 9), `正在校验 ${modelPackage.name} · ${path.basename(entry.relativePath)}`)
    })
    if (verification.invalid.length) missing.push(modelPackage.name)
  }
  if (missing.length) {
    throw new Error(`缺少 AI 对齐模型：${missing.join('、')}。请在设置 > 模型中下载。`)
  }
  const progressFloor = usedCacheOnly ? 1 : 10
  const sofaPackage = AI_MODEL_PACKAGES.find(({ id }) => id === 'sofa')
  const sofaModel = sofaPackage && inspectModelPackage(resources, sofaPackage).invalid.length === 0
    ? resources.sofaModel
    : ''
  sendAiProgress(webContents, requestId, progressFloor, '用户模型校验完成 · 正在启动离线 AI 引擎')
  return { resources, progressFloor, sofaModel }
}

function stopSidecar(child) {
  if (!child || child.exitCode !== null || child.killed) return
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
  const configuredExecutable = process.env.SHADOWTICK_AI_EXECUTABLE
  if (configuredExecutable) return { command: configuredExecutable, args: [] }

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

async function runAiSidecar(request, webContents) {
  validateAiRequest(request)
  const sidecar = resolveSidecarCommand()
  const logPath = getAiLogPath()
  if (!fs.existsSync(sidecar.command)) {
    throw new Error('本地 AI 运行时尚未安装。请重新安装 ShadowTick。')
  }
  const {
    resources: aiModels,
    progressFloor,
    sofaModel,
  } = await ensureAiModelResources(webContents, request.requestId)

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

    const child = spawn(sidecar.command, sidecar.args, {
      cwd: sidecar.cwd || path.dirname(sidecar.command),
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONUNBUFFERED: '1',
        HF_HUB_OFFLINE: '1',
        HF_HUB_DISABLE_TELEMETRY: '1',
        TRANSFORMERS_OFFLINE: '1',
        SHADOWTICK_WHISPER_MODEL: aiModels.whisperModel,
        SHADOWTICK_WHISPER_CPU_MODEL: aiModels.whisperModel,
        SHADOWTICK_SEPARATOR_MODEL_DIR: aiModels.separatorModelDir,
        SHADOWTICK_SOFA_ONNX: process.env.SHADOWTICK_SOFA_ONNX || sofaModel,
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
      if (message.type === 'result') {
        settled = true
        stopProgress()
        clearTimeout(timeout)
        clearTimeout(stallTimeout)
        resolve({
          aligned: message.aligned,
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
    child.on('close', (code, signal) => {
      stopProgress()
      clearTimeout(timeout)
      clearTimeout(stallTimeout)
      activeSidecars.delete(child)
      webContents.removeListener('destroyed', stopOnDestroyed)
      output.close()
      appendAiLog('sidecar-close', {
        requestId: request.requestId,
        code,
        signal,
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
  const workAreaHeight = screen.getPrimaryDisplay().workAreaSize.height
  const windowHeight = Math.min(MAX_WINDOW_HEIGHT, workAreaHeight)
  const window = new BrowserWindow({
    width: 1380,
    height: windowHeight,
    minWidth: 900,
    minHeight: Math.min(680, windowHeight),
    maxHeight: windowHeight,
    backgroundColor: '#111315',
    autoHideMenuBar: true,
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'app-icon.ico')
      : path.join(projectRoot, 'build', 'icon.ico'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  window.setMenuBarVisibility(false)
  window.once('ready-to-show', () => window.show())
  const devUrl = process.env.SHADOWTICK_DEV_URL
  if (devUrl) void window.loadURL(devUrl)
  else void window.loadFile(path.join(projectRoot, 'dist', 'index.html'))
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  ipcMain.handle('app:get-info', () => ({
    name: 'ShadowTick',
    version: app.getVersion(),
  }))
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
    try {
      return await runAiSidecar(request, event.sender)
    } catch (error) {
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
    }
  })
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  for (const child of activeSidecars) stopSidecar(child)
})
