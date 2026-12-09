<p align="center">
  <img src="./docs/icon.svg" width="168" alt="ShadowTick">
</p>

<h1 align="center">ShadowTick</h1>

<p align="center">把歌词和媒体放进来，从第一句一路校准到可交付字幕。</p>

<p align="center">
  <a href="https://github.com/AngleNaris/ShadowTick/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/AngleNaris/ShadowTick?style=for-the-badge&color=20c2db&labelColor=111315"></a>
  <img alt="Windows" src="https://img.shields.io/badge/Windows-10_·_11-a1ffff?style=for-the-badge&labelColor=111315">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-React-a1ffff?style=for-the-badge&labelColor=111315">
  <img alt="Local AI" src="https://img.shields.io/badge/AI-local_first-20c2db?style=for-the-badge&labelColor=111315">
</p>

<p align="center">
  <a href="https://github.com/AngleNaris/ShadowTick/releases/tag/v1.1.0"><strong>下载 v1.1.0</strong></a>
  &nbsp;·&nbsp;
  <a href="#四步工作流">工作流</a>
  &nbsp;·&nbsp;
  <a href="#本地-ai-对齐">本地 AI</a>
  &nbsp;·&nbsp;
  <a href="#自己构建">自己构建</a>
</p>

<p align="center">
  <img src="./docs/screenshot.jpg" width="900" alt="ShadowTick 精确编辑界面">
</p>

---

## 这是什么

ShadowTick 是一个 Windows 歌词与字幕打轴工具。它把素材导入、快速打轴、时间线精修和字幕导出放在四个连续步骤中，让歌词文本、媒体播放、波形和时间码始终处于同一条工作流里。

编辑器支持直接打点、剪辑块拖拽、邻近边界吸附、多行偏移和逐字滚动字幕。界面采用黑底、青色强调色和零圆角结构，适合长时间处理歌词与字幕。

<table>
  <tr>
    <td width="33%" valign="top"><b>导入与打轴</b>   <sub>导入音频、视频、纯文本、LRC、SRT 或 ASS，使用播放头和键盘快速写入时间点。</sub></td>
    <td width="33%" valign="top"><b>精确编辑</b>   <sub>在波形与时间线上移动剪辑块、调整入点和出点，并按需开关邻近剪辑块吸附。</sub></td>
    <td width="33%" valign="top"><b>检查与导出</b>   <sub>预览滚动歌词，检查时间冲突，导出 LRC、SRT 和 ASS 逐字字幕。</sub></td>
  </tr>
  <tr>
    <td valign="top"><b>本地 AI</b>   <sub>分离人声后使用多语种 Whisper 识别，再按字符匹配中、英、日、韩歌词。</sub></td>
    <td valign="top"><b>可撤销草稿</b>   <sub>AI 结果先进入草稿，确认后才写入时间线，并可通过撤销恢复。</sub></td>
    <td valign="top"><b>主题系统</b>   <sub>支持浅色、深色主题和自定义强调色，界面衍生色会随强调色更新。</sub></td>
  </tr>
</table>

## 四步工作流

1. **导入素材**：导入媒体与歌词文本，自动生成波形和项目名称。
2. **快速打轴**：播放歌曲，使用 `Enter`、`[` 和 `]` 为当前歌词写入时间点。
3. **精确编辑**：拖动剪辑块或边缘，微调时间并检查异常覆盖。吸附开关同时控制网格取整和邻近剪辑块磁吸。
4. **检查导出**：预览滚动歌词，处理警告后导出 LRC、SRT 或 ASS。

项目状态可以保存为 `.shadowlrc` 文件。该文件记录歌词、时间码、波形缓存、吸附状态和编辑位置；媒体文件需要在另一台设备上重新关联。

### 可选逐字制作（v1.1.0）

在「精确编辑」切换到「逐字」，选择一行即可制作 KTV 字点。跟随音频或视频按 `Enter` 记录每个字头，末字再按一次记录出点；`Backspace` 撤回本次最后一个点，`Escape` 取消本次录制。原文单元可直接拖入轨道，拖动字块或边缘调整时间；Shift 多选后右键合并，剪刀工具点击文字或轨道位置拆分。支持波形／人声频谱切换，拖动播放头试听后恢复原播放状态。

字点随工程保存，切回整行后仍保留，使用同一套撤销/重做。ASS 按实际字长与停顿连续染色；无逐字的行按整行显示，未完成或无效的逐字行需要先修正，再导出 ASS。LRC / SRT 保留行级时间。

桌面端逐字工具栏提供「AI 对齐」：在固定行区间内用 SOFA 对齐原歌词，单行结果先进入候选，可在原轨道精修、对比原结果、应用或放弃；应用后仍需试听确认，支持撤销。右键或 `Shift + F10` 可打开批量菜单，生成全部已定时行或未完成行。批量任务逐行完成、逐行应用并进入撤销历史；取消保留已完成结果，失败或已被修改的行不会被旧结果覆盖。需要相应语言的 SOFA 模型；混合语言与数字需先整理为实际演唱文字。

## 本地 AI 对齐

v1.1.0 的批量逐字对齐共用一次人声分离，并在任务内复用同语言 SOFA 模型；完成的行即时应用，取消保留已完成结果。生成期间被修改的行不会被旧结果覆盖。整行字符匹配支持短句的唯一精确命中；重复短句无法通过邻句位置消歧时仍保留未匹配状态。

ShadowTick 的 AI 管线完全在本机运行：

```text
FFmpeg 解码
→ Kim Vocal 2 人声分离
→ faster-whisper large-v3-turbo 多语种识别
→ 中 / 英 / 日 / 韩字符级顺序匹配
→ 中文歌词可选 SOFA 歌声强制对齐
→ 可撤销的 AI 草稿
```

正式安装包不内置模型。你可以在“设置 → 模型”中下载人声分离、Whisper 多语种识别和可选的 SOFA 普通话精修模型。中文、英语、日语和韩语共享同一份 Whisper 模型文件，不会按语言重复显示或占用磁盘；可选下载项只列出已经接入运行时的歌声强制对齐模型。

人声分离支持 DirectML，并在不可用时回退 CPU。faster-whisper 在 NVIDIA CUDA 可用时使用 GPU，否则使用 CPU `int8`。SOFA 只参与中文歌词精修；其他语言直接保留可信的字符锚点。

## 支持格式

| 类型   | 格式                                        |
| ---- | ----------------------------------------- |
| 媒体   | WAV、MP3、FLAC、M4A、AAC、OGG、MP4、MOV、MKV、WebM |
| 歌词导入 | TXT、LRC、SRT、ASS / SSA                     |
| 字幕导出 | LRC、SRT、ASS 逐字滚动字幕                        |
| 项目状态 | ShadowLrc (`.shadowlrc`)                  |

## 快捷键

| 快捷键                       | 作用        |
| ------------------------- | --------- |
| `Space`                   | 播放 / 暂停   |
| `Enter`                   | 为选中行写入入点  |
| `[` / `]`                 | 写入入点 / 出点 |
| `←` / `→`                 | 按当前步长微调入点 |
| `Shift + ←` / `Shift + →` | 整体微调选中区间  |
| `↑` / `↓`                 | 切换选中行     |
| `S`                       | 开关时间线吸附   |
| `Delete`                  | 删除选中行或剪辑块 |
| `Ctrl/Cmd + S`            | 保存临时项目状态  |

## 下载哪个版本

| 文件                                                                                                                           | 适合谁                                  |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| [`ShadowTick-Setup-1.1.0.exe`](https://github.com/AngleNaris/ShadowTick/releases/download/v1.1.0/ShadowTick-Setup-1.1.0.exe) | 常规 Windows 安装程序，包含应用和本地 AI 运行时，不包含模型 |

安装完成后，在“设置 → 模型”中选择需要的模型。模型下载到当前用户的应用数据目录，后续对齐保持离线运行。

你可以在“设置 → 关于”中检查 [GitHub Releases](https://github.com/AngleNaris/ShadowTick/releases)。仓库尚未发布新版时，应用会明确显示暂无可用版本，而不是把它当成网络错误。

安装包目前没有代码签名。请只从官方 Release 下载，并核对 SHA-256：

```text
5ba2838a76e3acf2bb46048b725ddd85a4e64b7fe05c726812b1bd8b601d4509
```

## 自己构建

准备 Node.js 18+、Python 3.11 和 FFmpeg。安装依赖并验证前端与核心逻辑：

```powershell
npm install
npm run build
npm run test:timing-conflicts
npm run test:media-analysis
```

安装隔离的 AI 环境并构建 Windows 安装包：

```powershell
npm run ai:setup
npm run desktop:dist
```

`desktop:dist` 会构建前端、CUDA 运行时和 Python sidecar，然后在 `release/` 中生成 NSIS 安装包。模型始终由用户在设置界面主动下载，不会写入普通安装包。

## 许可

本仓库目前没有声明项目级开源许可证。第三方组件保留各自的许可证与版权声明。

项目仓库：[AngleNaris/ShadowTick](https://github.com/AngleNaris/ShadowTick)

### Agent 命令行

运行 `npm run build` 后，用 `node build/agent/shadowtick-cli.mjs --help` 查看全部命令。Windows 应用包使用 `resources/shadowtick-cli.cmd`。将 `import song.lrc` 的 JSON 结果送入 `edit - patch.json`，编辑结果可直接送入 `export srt -`。edit 的补丁是按顺序执行的数组，每项含零基行号 index、删除行数 deleteCount 和替换行数组 lines。

`align request.json` 使用已安装的模型。逐字请求示例见下方，mediaPath 相对于执行命令的目录。使用 `SHADOWTICK_AI_MODEL_ROOT` 可显式选择安装目录。

```json
{"mode":"word","mediaPath":"voice.wav","durationMs":1500,"lines":[{"id":"line-1","text":"Hello","startMs":0,"endMs":1500,"units":[{"id":"word-1","text":"Hello"}]}]}
```

用 `models list` 查询桌面端模型目录，用 `models verify <id>` 检查模型文件，用 `models install <id>` 安装或复用已校验的模型。以上命令复用桌面应用的安装器，可从脚本直接调用。

逐词调整使用 `words LINES.json PATCH.json`，支持相对行首的毫秒时间、批量平移、边界调整、拆词合词、时长分配、粘贴节奏、合并 AI 草稿和复核。例：`[{"line":0,"op":"distribute"},{"line":0,"op":"review","first":0,"last":1}]`。运行 `words --help` 查看字段，输出可直接送入 export。

## Apple Silicon macOS 本地构建

在原生 arm64 的 Node 22 和 macOS Command Line Tools 环境中执行：

```sh
npm ci
npm run desktop:dist:mac -- /absolute/path/to/arm64/ffmpeg
node scripts/smoke-macos.mjs
```

制品位于 `release/mac-arm64/ShadowTick.app`。传入可独立运行的 FFmpeg，它会在签名前放到 ASAR 外。脚本验证本机 ad-hoc 签名，不做公证。生成器沿用 ShadowManager 的方形图标设计，构建将同一个直角 ICNS 的无裁切 PNG 注入运行时 Dock。macOS 27.0 仍会风格化静态图标。桌面验收使用隔离 profile、回环 CDP 端口及临时 WAV，结束即清理。

音频、波形和手工时间轴不需要 Python。AI 使用独立的 arm64 Python 3.11/3.12 运行时，Mac 不打包 Windows CUDA 或 DirectML。可在仓内准备一个虚拟环境并显式给桌面进程配置：

```sh
uv venv --python 3.11 .ai-runtime/venv
uv pip install --python .ai-runtime/venv/bin/python ./ai-sidecar
.ai-runtime/venv/bin/python scripts/prepare-pronunciation.py
SHADOWTICK_AI_PYTHON="$PWD/.ai-runtime/venv/bin/python" \
  release/mac-arm64/ShadowTick.app/Contents/MacOS/ShadowTick
```

Manager 也可以通过现有的共享 Python 和 FFmpeg 路径接入。还需在应用内安装并核验对应离线模型。Apple Silicon 首先使用 CPU。也可指定仓内模型目录，使用相同的下载与校验逻辑，并运行桌面 AI 冒烟：

```sh
export SHADOWTICK_AI_MODEL_ROOT="$PWD/.ai-runtime/models"
export SHADOWTICK_AI_PYTHON="$PWD/.ai-runtime/venv/bin/python"
release/mac-arm64/ShadowTick.app/Contents/MacOS/ShadowTick --shadow-model-cli install whisper separator
SHADOWTICK_SMOKE_AI=1 node scripts/smoke-macos.mjs
```

AI 冒烟使用真实合成语音检查整句对齐，不覆盖 SOFA 逐字精修或歌声数据集的质量验收。
