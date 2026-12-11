const { spawn, execFile } = require('node:child_process')
const { createInterface } = require('node:readline')

function sendIfAlive(contents, channel, message) {
  if (contents.isDestroyed()) return false
  try { contents.send(channel, message); return true } catch { return false }
}

function watchOwner(contents, controller) {
  const abort = () => controller.abort()
  const events = ['destroyed', 'render-process-gone']
  for (const event of events) contents.once(event, abort)
  if (contents.isDestroyed()) abort()
  return () => { for (const event of events) contents.removeListener(event, abort) }
}

function stopTree(child, onFailure) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL') } catch (error) { onFailure(error) }
    return
  }
  execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, error => {
    if (error && child.exitCode === null && !child.signalCode) {
      onFailure(error)
      try { child.kill() } catch (failure) { onFailure(failure) }
    }
  })
}

// A protocol result is provisional. Do not release the execution slot until stdio closes.
function runJsonChild({
  command, args, cwd, env, input, requestId, signal, timeoutMs, stallMs,
  onMessage = () => {}, log = () => {}, active, launch = spawn, stop = stopTree, graceMs = 10000,
}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = launch(command, args, {
      cwd, env, windowsHide: true, detached: process.platform !== 'win32',
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
    const output = createInterface({ input: child.stdout })
    let terminal, failure, idle, grace, stopping = false, closed = false, stderr = '', progress = -1
    const stopNow = error => {
      if (closed || stopping) return
      stopping = true
      failure = error
      clearTimeout(idle)
      clearTimeout(grace)
      clearTimeout(deadline)
      const report = cause => log('stop-error', { message: String(cause) })
      stop(child, report)
      if (!closed) grace = setTimeout(() => {
        if (closed) return
        report('等待进程退出超时')
        try { child.kill('SIGKILL') } catch (cause) { report(cause) }
      }, graceMs)
    }
    const abort = () => stopNow(new Error('任务已取消'))
    const deadline = setTimeout(() => stopNow(new Error('任务超过最长运行时间')), timeoutMs)
    const heartbeat = () => {
      clearTimeout(idle)
      idle = setTimeout(() => stopNow(new Error('任务长时间没有进展')), stallMs)
    }
    active.set(child, abort)
    child.on('error', stopNow)
    child.stdin?.on('error', stopNow)
    child.stdout.on('error', stopNow)
    child.stderr.on('error', stopNow)
    output.on('error', stopNow)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000) })
    output.on('line', line => {
      if (terminal || stopping || closed) return
      let message
      try { message = JSON.parse(line) } catch { return }
      if (!message || (requestId && message.requestId !== requestId)) return
      if (message.type === 'result' || message.type === 'error') {
        terminal = message
        if (message.type === 'error') failure = new Error(message.message || '本地 AI 处理失败')
        clearTimeout(deadline)
        clearTimeout(idle)
        grace = setTimeout(() => stopNow(failure || new Error('引擎未能正常退出')), graceMs)
        return
      }
      if (message.type === 'word-result' || (message.type === 'progress' && Number(message.progress) > progress)) {
        if (message.type === 'progress') progress = Number(message.progress)
        heartbeat()
      }
      try { onMessage(message) } catch (error) { stopNow(error) }
    })
    child.once('close', (code, exitSignal) => {
      closed = true
      clearTimeout(deadline)
      clearTimeout(idle)
      clearTimeout(grace)
      active.delete(child)
      signal?.removeEventListener('abort', abort)
      output.close()
      log('close', { code, signal: exitSignal, stderr, message: failure?.message })
      if (failure) reject(failure)
      else if (code !== 0 || !terminal) reject(new Error(stderr.trim() || '本地 AI 进程异常退出，代码 ' + code))
      else resolve(terminal)
    })
    heartbeat()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    else if (input) {
      try { child.stdin.end(JSON.stringify(input) + '\n') } catch (error) { stopNow(error) }
    }
  })
}

module.exports = { runJsonChild, watchOwner, sendIfAlive }
