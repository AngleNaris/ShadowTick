const { spawn } = require('node:child_process')
const electron = require('electron')

const electronArgs = []
const remoteDebuggingPort = process.env.SHADOWTICK_REMOTE_DEBUGGING_PORT
if (remoteDebuggingPort) {
  electronArgs.push(`--remote-debugging-port=${remoteDebuggingPort}`)
}
electronArgs.push('.')

const child = spawn(
  electron,
  electronArgs,
  {
    cwd: require('node:path').resolve(__dirname, '..'),
    env: {
      ...process.env,
      SHADOWTICK_DEV_URL:
        process.env.SHADOWTICK_DEV_URL || 'http://127.0.0.1:4173/',
    },
    stdio: 'inherit',
    windowsHide: false,
  },
)

child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
