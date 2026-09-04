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
  <a href="https://github.com/AngleNaris/ShadowTick/releases/tag/v1.0.0"><strong>下载 v1.0.0</strong></a>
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
    <td width="33%" valign="top"><b>导入与打轴</b><br><sub>导入音频、视频、纯文本、LRC、SRT 或 ASS，使用播放头和键盘快速写入时间点。</sub></td>
    <td width="33%" valign="top"><b>精确编辑</b><br><sub>在波形与时间线上移动剪辑块、调整入点和出点，并按需开关邻近剪辑块吸附。</sub></td>
    <td width="33%" valign="top"><b>检查与导出</b><br><sub>预览滚动歌词，检查时间冲突，导出 LRC、SRT 和 ASS 逐字字幕。</sub></td>
  </tr>
  <tr>
    <td valign="top"><b>本地 AI</b><br><sub>分离人声后使用多语种 Whisper 识别，再按字符匹配中、英、日、韩歌词。</sub></td>
    <td valign="top"><b>可撤销草稿</b><br><sub>AI 结果先进入草稿，确认后才写入时间线，并可通过撤销恢复。</sub></td>
    <td valign="top"><b>主题系统</b><br><sub>支持浅色、深色主题和自定义强调色，界面衍生色会随强调色更新。</sub></td>
  </tr>
</table>

## 四步工作流

1. **导入素材**：导入媒体与歌词文本，自动生成波形和项目名称。
2. **快速打轴**：播放歌曲，使用 `Enter`、`[` 和 `]` 为当前歌词写入时间点。
3. **精确编辑**：拖动剪辑块或边缘，微调时间并检查异常覆盖。吸附开关同时控制网格取整和邻近剪辑块磁吸。
4. **检查导出**：预览滚动歌词，处理警告后导出 LRC、SRT 或 ASS。

项目状态可以保存为 `.shadowlrc` 文件。该文件记录歌词、时间码、波形缓存、吸附状态和编辑位置；媒体文件需要在另一台设备上重新关联。

## 本地 AI 对齐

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

| 类型 | 格式 |
| --- | --- |
| 媒体 | WAV、MP3、FLAC、M4A、AAC、OGG、MP4、MOV、MKV、WebM |
| 歌词导入 | TXT、LRC、SRT、ASS / SSA |
| 字幕导出 | LRC、SRT、ASS 逐字滚动字幕 |
| 项目状态 | ShadowLrc (`.shadowlrc`) |

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Space` | 播放 / 暂停 |
| `Enter` | 为选中行写入入点 |
| `[` / `]` | 写入入点 / 出点 |
| `←` / `→` | 按当前步长微调入点 |
| `Shift + ←` / `Shift + →` | 整体微调选中区间 |
| `↑` / `↓` | 切换选中行 |
| `S` | 开关时间线吸附 |
| `Delete` | 删除选中行或剪辑块 |
| `Ctrl/Cmd + S` | 保存临时项目状态 |

## 下载哪个版本

| 文件 | 适合谁 |
| --- | --- |
| [`ShadowTick-Setup-1.0.0.exe`](https://github.com/AngleNaris/ShadowTick/releases/download/v1.0.0/ShadowTick-Setup-1.0.0.exe) | 常规 Windows 安装程序，包含应用和本地 AI 运行时，不包含模型 |

安装完成后，在“设置 → 模型”中选择需要的模型。模型下载到当前用户的应用数据目录，后续对齐保持离线运行。

你可以在“设置 → 关于”中检查 [GitHub Releases](https://github.com/AngleNaris/ShadowTick/releases)。仓库尚未发布新版时，应用会明确显示暂无可用版本，而不是把它当成网络错误。

安装包目前没有代码签名。请只从官方 Release 下载，并核对 SHA-256：

```text
eaa53a722c8e3cfbccd869b7b0eb66216e37a6117b3f9615251615ab51701ba4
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
