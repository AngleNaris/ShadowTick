const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { build, Platform, Arch } = require('electron-builder')
const { build: base } = require('../package.json')

process.chdir(path.resolve(__dirname, '..'))
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Requires native Apple Silicon macOS')
if (!process.argv[2]) throw Error('Pass the path to an arm64 FFmpeg binary')
const ffmpeg = fs.realpathSync(process.argv[2])
if (execFileSync('lipo', ['-archs', ffmpeg], { encoding: 'utf8' }).trim() !== 'arm64') {
  throw Error('Pass a native arm64 FFmpeg binary')
}
const dylibs = execFileSync('otool', ['-L', ffmpeg], { encoding: 'utf8' }).trimEnd().split('\n').slice(1)
if (dylibs.some(line => !/^\s*\/(?:System\/Library|usr\/lib)\//.test(line))) {
  throw Error('FFmpeg must not depend on external dylibs for this local bundle')
}
execFileSync(ffmpeg, ['-version'])
execFileSync('swift', ['scripts/square-icon.swift', 'build/icon.png', 'build/icon.icns'], { stdio: 'inherit' })
execFileSync('sips', ['-s', 'format', 'png', 'build/icon.icns', '--out', 'build/dock-icon.png'], { stdio: 'inherit' })

build({
  targets: Platform.MAC.createTarget(['dir'], Arch.arm64),
  config: {
    extraResources: [
      ...base.extraResources,
      { from: 'build/dock-icon.png', to: 'dock-icon.png' },
      { from: ffmpeg, to: 'media/ffmpeg' },
    ],
    mac: {
      icon: 'build/icon.icns',
      identity: '-',
      hardenedRuntime: false,
      notarize: false,
      binaries: ['Contents/Resources/media/ffmpeg'],
    },
  },
}).then(() => {
  execFileSync('codesign', ['--verify', '--deep', '--strict', 'release/mac-arm64/ShadowTick.app'], { stdio: 'inherit' })
}).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
