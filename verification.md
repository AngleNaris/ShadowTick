# 歌词拖动、复制与排序验证

日期：2026-09-08。

## 改动与依据

- 时间线片段移动和边界拖动原先在每个 `pointermove` 中 `setLines`，导致全表派生计算、冲突检查、撤销快照序列化和列表渲染。现在合并到动画帧，只更新片段预览，松手一次提交；Escape、失焦、指针取消、离开编辑步骤均回退并注销监听。
- 快速打轴、精确编辑共用行复制和排序行为。副本紧接原行，保留文本与时间、生成新 ID；复制产生的时间重叠按现有规则提示。拖动到行上半部插到上方，下半部插到下方；Alt + 上/下方向键可排序。原时间不变。
- 浏览器发现复制后的异步冲突更新会额外生成撤销记录，已改为行数据与冲突状态原子提交；复制和排序均可一次撤销。

## 已通过

- `npm run build`：TypeScript 与 Vite 生产构建通过。
- `node --experimental-strip-types scripts/check-lyric-editing.mjs`：复制、上下排序、无效目标、原数组不变，指针事件合并、最终松手位置、异指针忽略、失焦取消和重复清理通过。
- `npm run test:timing-conflicts`：时间冲突回归通过。
- 浏览器：100 行 LRC；两处列表复制与一次撤销、原生拖动排序与撤销、键盘排序、单片段预览/提交、实际鼠标边界调整/撤销、多片段移动/一次撤销、Escape 回退、未打轴行拖入时间线均通过。
- 截图检查：列表、选中状态、时间线与原布局对齐，未引入额外面板或依赖。截图位于 `output/playwright/lyric-drag-review.png`。
- `git diff --check`：通过。

## 性能样本及限制

本机 Chromium，Vite 开发页，1600 × 1000，100 行合成 LRC，局部时间线缩放；90 帧内发送 720 次指针移动：帧间隔 P95 16.9 ms，最大 17.2 ms，PerformanceObserver 未记录到长任务。拖动期间编辑快照 JSON 序列化次数为 0，松手位置提交且临时预览样式清除。

该样本未加载音视频或频谱，不是改动前后同场景基准对比，也不等于所有机器或正式 Electron 安装版的流畅度保证。本轮没有重新打安装包或发布。真实媒体解码/播放、极大工程、屏幕外多选片段进入视区等场景仍需后续专项验证。

## 后续计划与资源

精细 KTV 逐字制作计划见 `docs/word-timing-plan.md`；后续交互预览的交付范围见下节。

本轮持续进程：Vite 根 PID 27920，端口 5178；专用 Playwright 会话 `shadowlrc-drag` 根 PID 31760 及其浏览器子进程。任务结束时关闭专用会话、停止 Vite，并逐个复核所记录进程已退出、5178 无监听；未保留服务。

## 逐字交互预览（2026-09-08）

- 入口：精确编辑 → 逐字。默认仍为整行，无逐字必填步骤；预览使用独立示例，不写入工程，播放为无声时钟，候选生成不调用 AI。
- 遵循 kasidia-frontend-law：沿用主题、Lucide 图标与共享按钮；模式分段控件统一对齐；折叠面板使用可逆展开/收回并处理 inert；紫色仅用于 AI，状态有文字说明；窄字块提供原文单元与数值微调入口。
- 生产构建、逐字移动/相邻边界/无效数值/确定性草稿断言、歌词复制排序与指针合并断言、时间冲突回归均通过，`git diff --check` 通过。
- 浏览器通过：字块实际鼠标拖动、Escape 回退、微调及撤销；整行/逐字切换保留预览且原工程 100 行不变；候选对比、只读原结果、应用、模拟失败及重试；连续打点完成/整体撤销/取消；鼠标打点、撤回与取消；英文拆分、Shift 多选合并。
- 布局 DOM 检查覆盖 375×812、768×1024、1024×768、1440×1000、1920×1080，以及 CSS zoom=2 模拟 200%。预览无非预期横向溢出，分段按钮同组对齐。200% 是 CSS 模拟，不是操作系统缩放验证。
- 已人工查看桌面和手机截图：`output/playwright/word-preview-desktop.png`、`output/playwright/word-preview-mobile.png`。小屏采用堆叠与纵向滚动，时间轨道保留横向滚动。
- 未覆盖真实媒体性能、正式 Electron 安装版、真实 AI、工程持久化及 KTV 导出；这些仍在后续阶段，不能将本次 Mock 验证视为完整逐字制作闭环通过。
- 资源回收：本次 Vite PID 51540（5178）及 esbuild、专用 Playwright 会话 `shadowlrc-word-ui` PID 48496 及浏览器后代均已退出；按记录逐个复核无剩余 PID，5178 无监听，未保留服务。

## 真实逐字制作（第二阶段，2026-09-08）

- 已用真实工程编辑替换 Mock，沿用应用共享控件、主题和波形。逐字仍是精确编辑页的可选模式；真实 AI 辅助留在第三阶段，不展示假生成入口。
- 浏览器使用实际解码的合成 WAV/MP4：连续打点、短预听、范围试听、局部重录保留其他字点、失焦提交、全局一次撤销/重做、视频音轨播放及 0.75× 变速跨页面恢复通过。
- 实际鼠标字块边界拖动、行复制的独立字 ID、排序及撤销通过；改词保留稳定字点并将新增字标为未打点。工程文件重开与 IndexedDB 最近记录保留字点、模式及缩放；缺媒体禁用播放打点，重新选择同一媒体可恢复。
- ASS 使用实际字点和显式停顿；不完整行默认阻止导出，主动选择整行回退后才允许导出。FFmpeg/libass 实际渲染证明 1.8s 与 2.1s 停顿区画面相同，2.5s 第二单元开始填色；结果记录在 `.codex/ass-render/result.txt`。
- 最终 `npm run build`、`npm run test:word-timing`、`node --experimental-strip-types scripts/check-lyric-editing.mjs`、`npm run test:timing-conflicts`、`git diff --check` 均通过。
- 375×812、768×1024、1024×768、1440×1000、1920×1080 及 CSS zoom=2 均无非预期横向溢出；减少动态效果下菜单开关、Escape 和焦点返回通过。人工检查截图：`output/playwright/word-real-desktop.png`、`output/playwright/word-real-mobile.png`。

### 带媒体性能样本及边界

Vite 开发页，100 行歌词，实际 WAV 播放，90 帧发送 720 次指针移动。预热后 P95 25.8 ms、最大 34.5 ms，无长任务，拖动期间历史快照序列化为 0。首次未预热样本 P95 20 ms、最大 91.4 ms，并记录 68 ms 长任务，未单独归因。因此确认消除了拖动中反复生成历史快照的路径，但不能宣称所有场景稳定 60 帧或所有偶发卡顿已经消失。

本轮验证使用合成但真实解码的媒体，不代表真人演唱对齐质量；没有验证正式 Electron 安装版或发布安装包。真实 AI 草稿、ASS 逐字导入、播放跟随和更细致的吸附交互仍按 `docs/word-timing-plan.md` 后续推进。

### 资源回收

Vite PID 30088（5178）、专用 Playwright 会话 `shadowlrc-word-real` PID 41376 及记录的全部后代已停止，逐个 PID 与端口复核结果保存于 `.codex/word-real-cleanup.json`。FFmpeg 前台任务正常退出；三张临时 ASS 检查帧已移除，保留文字证据。未保留持续服务。

## 逐字页面尺寸与简化修正（2026-09-08）

- 取消逐字专用的放大按钮，恢复共享 Button / IconButton 默认尺寸；剪辑模式和播放分段控件沿用项目 30px 尺寸。合并播放与打点工具栏，去掉重复撤销入口及歌词标题；变速、试听范围、重录、拆分合并和草稿操作归入「更多」。
- 整行和逐字共用工作区高度，默认 440px；小高度窗口共同收缩。预览、字点轨道、单元条、数值精修与确认操作固定排列；长歌词与列表内部滚动，辅助面板覆盖展开而不撑高页面。
- 浏览器内容区 1280×696：两模式工作区均为 440px；900×641：均为 387px。实际切换后上下边界一致，页面及逐字工作区均无纵向溢出。375×812、768×1024、1024×768、1440×1000、1920×1080 同样通过布局检查；CSS 模拟 200% 无页面横向溢出。
- 100 行超长歌词不撑高工作区；真实音频连续打点、均分草稿、变速、行时间入口、菜单外点关闭、Escape 焦点返回及减少动态效果下的开关通过。桌面截图：`output/playwright/word-compact-default.png`、`output/playwright/word-compact-options.png`。
- 最终生产构建、逐字逻辑回归与 diff 空白检查通过。使用浏览器验证默认 Electron 内容区尺寸，尚未重启用户正在检查的旧 Electron 窗口，避免丢失未保存编辑。
- 本轮 Vite PID 18556（5178）、专用 Playwright PID 27212 及其记录后代已退出，复核无剩余 PID、5178 无监听。此前按用户要求保留的应用窗口不属于本轮测试资源，未操作。

## LRC 冲突与逐字轨道修复（2026-09-09）

- LRC 文件和粘贴共用解析器按下一条不同时间戳推断结束，末行回退 2600ms；截图中的密集时间戳不再误报，同时间戳仍保留真实冲突。旧工程已保存的结束时间不自动改写，需要重新导入原 LRC。
- 原文单元可拖入轨道；Shift 多选后右键合并，剪刀工具按文字边界或轨道位置连续拆分。移除数值精修行和底部操作行，复用人声频谱与整行拖动试听逻辑。
- 播放和拖动直接更新画面，避免逐帧 React 状态提交；最近工程列表改为索引读取摘要，避免反复反序列化媒体。IndexedDB v1 升级保留媒体及字点，最近五项保留测试通过。
- 100 行、频谱播放、720 次指针移动：优化前 P95 21.7ms、最大 173.4ms，长任务 91/146/162ms；优化后 P95 17ms、最大 26.8ms、无长任务。拖动期间快照、频谱重绘和侧栏变动均为零。该数据为本地开发 Chromium 与合成音频样本，不代表所有设备。
- 浏览器实测通过：LRC 导入、拖入四个字、右键合并及撤销重做、连续指定边界切分、实际频谱像素、逐字拖动试听、连续音频打点；整行拖动的暂停恢复、播放保持、Escape 还原通过。
- 1280×696 工作区 440px，900×641 工作区 387px；375/768/1024/1440/1920 宽度及 CSS 200% 布局检查无页面溢出。截图：output/playwright/word-track-spectrum.png。
- 生产构建、media-analysis、word-timing、timing-conflicts、lyric-editing 与 git diff --check 通过。
- 本轮 Vite PID 49780（5178）、Playwright PID 12616 及记录后代已回收；逐 PID 和端口检查见 .codex/word-track-cleanup.json。按用户要求启动最新本地构建，Electron PID 3180，窗口 ShadowTick 响应正常，无调试监听端口；关闭窗口即可退出。本轮未发布安装包。
## 逐字交互一致性修复（2026-09-09）

- 整行与逐字复用 TimelineSnapToggle 和媒体 SegmentedControl；实测开关高度 30px、内边距 0 8px、字号 16px 相同。时钟统一 formatClock，分母为媒体总时长。
- 字块移动、放置和独立边缘调整不再被相邻字锁死，仍限于本行时间范围；重叠或时间顺序错误显示明确冲突，撤销恢复原数据。放大后的轨道可用滚轮横向浏览。
- 右键菜单外点监听改为捕获阶段，轨道停止事件冒泡不再阻止菜单关闭。键盘焦点用侧边标记替代整行框，聚焦歌词行同步选择。
- 手动字点完整有效即绿色完成，无需另行确认；草稿保留确认状态。移除字旁含混的待检查感叹号；真正冲突用行内文字和冲突色提示，未完成行仍显示“未完成”。旧手动字点的 review 标记不再阻止完成状态。
- 浏览器通过拖入、合并撤销重做、剪刀连续拆分、自由拖动导致冲突及撤销、波形/标尺/空轨道关闭菜单、Tab 焦点、自动完成、真实音频录制、滚轮浏览与默认高度测试。375/768/1024/1280/900/1440/1920 宽度无页面或工作区溢出。截图 output/playwright/word-consistency.png。
- 生产构建、word-timing、timing-conflicts、lyric-editing 和 diff 空白检查通过；未重启或修改用户打开的工程。本轮 Vite 52556（5178）及 Playwright 33000、首次启动的 30332 均退出，记录后代与端口复核为空，见 .codex/word-consistency-cleanup.json。
## 内置浏览器五处 UI 标注（2026-09-09）

- 逐字播放器直接使用 App 的 renderTransport；内置浏览器验证其 DOM 与整行完全一致，保留三枚播放控制和五档速度，无额外打点工具。工具行仅选择/剪刀，两按钮均 32×32。
- 原文条独立按原句字/词分段显示；已放置项保持显示、透明度 .35 且 disabled。浏览器拖入“你”后重复拖动没有新增或移动字块，原文仍为“你好世界”。
- 歌词行收紧为 40px，编号列从 52px 缩至 24px；模式 tab 等分占满 1100px 可用宽度，移除右侧说明。1168×912 内置浏览器工作区无溢出。
- 构建、word-timing 与 diff 检查通过。复用用户要求持续预览的 Vite PID 16272、端口 5178，无新增持续进程；内置浏览器标签保留供继续标注。
## 逐字轨道边界收紧（2026-09-09）

- 按最新标注禁止逐字轨道滚动条（overflow hidden、scrollbar-width none）；保留程序化定位。
- 移动、边缘调整、源字词放置都按前后已定时单元限制，不允许重叠，跨未定时单元也检查邻接边界。此项替代此前允许重叠再标记的行为。
- 字点脚本新增跨未定时单元的移动/拉伸/放置边界检查，构建和逐字测试通过。内置浏览器将“世”拖向“界”时出点停于后字入点，几何验证无重叠；随后撤销本次验证移动。滚动条样式验证通过。
- 继续保留用户 UI 预览服务 16272 / 5178，无新增持续进程。
## 接缝、英文单词与工具栏回归（2026-09-09）

- 接缝手柄不再因选中相邻字块而隐藏。恢复吸附、原始波形/人声频谱、缩放控件；歌词列表取消状态副标题，行高与整行均为 58px。
- reconcileWords 对未放置文本整体重新分词，避免逐键输入 Hello 时固化 H/e/l/l/o；源词拖入覆盖完整对应范围，兼容已有首字母加未定时后缀。脚本覆盖逐键输入 Hello World，构建及逐字回归通过。
- 内置浏览器实测 Hello、World 完整拖入，三个贴合处均显示接缝手柄，已用原词减淡禁拖，状态副标题为空，工作区无溢出。继续保留既有 UI 预览 PID 16272 / 5178；未新增持续进程。
## 逐字范围导航与吸附字体（2026-09-09）

- 整行与逐字复用 TimelineRangeNavigator；逐字增加范围两端缩放与中段平移，保持导航固定可见，轨道无原生滚动条。
- 吸附文字共享 12px / 650 字体规则，修复此前只在 waveform-toolbar 内生效的字号与字重。
- 构建与 diff 空白检查通过。内置浏览器实测导航高度均为 36px，两模式吸附字体一致；拖动右端将 1–5 秒缩为 1–3 秒，中段平移后 scrollLeft 为 400，范围标签同步更新。已恢复完整范围，工作区溢出为 0。
- 继续保留用户要求的 UI 预览 PID 16272 / 5178；本轮未启动新的持续进程。
## 逐字实际编辑六项修复（2026-09-09）

- 工具栏增加“全部放入时间线”，填充未定时单元之间的空隙，保留已定时单元；空间不足不改动数据。均分结果作为待试听草稿。
- 剪刀改用细文本光标和 1px 切割标线，预览与点击共用切分位置计算；英文实测 Hello 可按 e 后边界拆成 He / llo，并通过 Ctrl+Z 撤销。
- 逐字共享 App 的吸附开关及间隔；整行与逐字磁吸复用 magneticSnap，逐字支持邻块、行边界、播放头 8px 磁吸，Alt 暂时绕过。实测出点在距下一块约 4px 时自动贴合；两种模式开关同步。
- 左右键移动选中字块，Shift 十倍步长，Alt 1ms；上下选字。支持 S、+/-、反斜杠复位、Ctrl+A、撤销/重做、Delete/Backspace、入出点快捷键；Ctrl+C/V 用于当前行节奏。浏览器实际验证 S、左右/Shift 微调、Ctrl+Z；工具虚拟剪贴板拦截 C/V，节奏复制粘贴改通过真实右键菜单验证。
- 播放头复用 analysis-playhead 样式，实测两模式均为 1px 和相同 support 颜色，取消逐字专用粗方块头。
- 行右键复制/粘贴逐字节奏，保留目标文字，按目标行时长适配；相同文字保留来源分组，不同文字要求单元数量匹配。实测“你好世界”节奏粘贴到“春夏秋冬”；2 对 4 单元明确显示数量差且不改目标字点。粘贴支持历史撤销。
- build、word-timing、timing-conflicts 通过。新增填充保护、跨行节奏、数量/时长失败与磁吸回归。1168×700 默认桌面内容高度下工作区和页面横向溢出均为 0；测试后恢复浏览器视口。
- 本轮启动并有意保留 Vite PID 28340 / 5178，用于用户持续预览，停止方式见 .codex/ui-preview-process.json。既有桌面 PID 28460 未重启，避免丢失用户未保存编辑；本轮构建需重新打开桌面后加载。无其他新增持续进程。
## 缩放组合键与共享完成计数（2026-09-09）

- 逐字补齐 Alt/Ctrl/Meta + 滚轮，以鼠标位置为锚点缩放；普通滚轮及触控板横向滚动平移。使用非 passive 监听阻止浏览器整页缩放，帧合并处理输入，切换模式取消待执行帧。两模式共用滚轮增量归一化函数。
- 逐字 + / - 改为与整行一致的中心锚点缩放，反斜杠复位。实测整行 = 将 0–60 秒缩为 8.4–51.6 秒，逐字 = 将轨道缩为约 72% 范围，两者复位正常。当前 CUA 无组合修饰键滚轮注入接口，组合滚轮未做真实事件自动化；增量换算有脚本回归。
- 两种模式复用 LyricProgressHeading，标题“歌词行”、已完成/总数，实测均高 48px，计数字体均 10px。整行排除冲突行，逐字仅统计 complete，草稿不计入完成。构建及 word-timing 检查通过。
- 复用预览 PID 28340 / 5178；本轮未新增持续进程，桌面旧窗口未重启。

## 2026-09-10 Shared precision workspace

- Both modes now use PrecisionWorkspace for panel geometry, divider drag/keyboard handling, responsive layout and shared split state. Removed the separate word workspace column rules and App divider handler.
- Space is handled once in the page capture listener through togglePlayback, before mode-specific shortcuts; removed the word playback shortcut. Text fields and menu/dialog/separator keyboard interactions remain isolated.
- Browser at 1168x912: Space starts/pauses in both modes; word divider dragged from 62 to 53, line mode retained 53; separator Right changed to 54; textarea Space inserted a space. Browser verification used the no-media preview; native audio and full responsive matrix were not retested.
- Passed: npm run build, npm run test:word-timing, npm run test:timing-conflicts. No persistent processes started; existing user preview retained.


## Export karaoke cadence

- Export coloring was tied to the 80 ms media state sync / 100 ms preview interval. KaraokePreview now paints the playing line through requestAnimationFrame, reads currentSrc media time when present, and interpolates the simulated clock otherwise. Cancels its frame on pause/unmount; settled lines receive clamped time so memoization skips them.
- Browser no-media sample: 28 distinct clip-path positions across 40 DOM reads in 440 ms; Space/button pause stops playback. This is a cadence sample, not a full frame-drop benchmark; real-media FPS was not measured.
- Build and word timing regression checks passed. No persistent processes started. Existing user browser preview retained.

## 2026-09-10 Mode switching and word playback range

- Precision modes share a fixed grid cell and fade without animating workspace height. Both editors retain their geometry and state. Browser samples during switching at 1168x912 kept stack and both panels at 612px (22 consecutive reads); this verifies layout stability, not a full large-project FPS benchmark.
- Selecting a word-mode lyric pauses and seeks to its start. Entering word mode also seeks to the selected line. Shared playback start normalizes out-of-line positions; simulated playback loops within the selected line. Removed the word audition pre-roll outside the line.
- Real 12-second WAV in browser: second line [5,7.6] looped, 266 samples ranged 5.005102..7.604420 seconds (RAF boundary overshoot ~4ms). Selecting first line paused at 1 second. Switching modes during playback paused; returning to word mode sought to 1 second.
- Passed build, word-timing and timing-conflicts checks. Browser preview remains available; desktop window has not been restarted and may retain the previous build. No persistent processes started by this fix; existing user preview retained. Generated silent WAV removed after browser loading.


## 2026-09-10 AI word draft

- Backend: extended existing align IPC with word mode, current-line bounds and exact unit IDs/text. Shared SOFA model resolution; crop before separation/inference; preserve real gaps and relative timestamps. Invalid/low-confidence/mismatched intervals and silent input reject. Renderer-owned cancellation stops the sidecar tree; one alignment per renderer at a time.
- UI: shared toolbar icons, same-height workspace. Isolated candidate on existing word track, original comparison, local edit undo/redo, apply/discard, stale source/media guard. Existing valid words preserved and conflicts rejected; applied data uses existing project history/persistence.
- Tests: build and desktop JS syntax passed; word timing and timing conflicts passed; 22 Python tests passed including exact token mapping, short units, silence, request bounds, unsupported text, gaps and low confidence. Existing SOFA fallback behavior retained.
- Real inference: local installed separator + Chinese SOFA processed generated Mandarin speech “又是同一个圆”; returned six contiguous nonuniform intervals: 0–325, 325–575, 575–891, 891–1027, 1027–1199, 1199–1486 ms. No warnings. This is real model execution on synthetic speech, not a song-quality or multilingual accuracy claim. Raw output: .codex/word-ai-evidence/result.json.
- Browser: production component and hook in isolated verification page with deterministic bridge returning the real inference result. Confirmed candidate does not mutate source, original comparison clears candidate clips, changed source disables apply, cancellation rejects late results, error permits retry, Delete then Ctrl+Z edits/undoes candidate only, apply writes six AI/review words and leaves line bounds unchanged. At 1168x912 toolbar had no horizontal overflow. Actual app browser correctly disables desktop-only AI. Full viewport matrix and native end-to-end Electron IPC were not exercised this round.
- Scope: current line only, fills unplaced units. Batch generation/replacing confirmed ranges/partial apply remain future work. Latest source desktop launched after checks; installed release binary not rebuilt.
- Resource ownership: local inference root PID 52464 completed with exit 0; no network listener created. Temporary test page/audio removed after verification; result JSON retained. Previous desktop PID 32680 had exited. Latest desktop launched for user testing: PID 57804, no listening port, close its ShadowTick window or taskkill /PID 57804 /T /F. Initial hidden launch PID 45916 and descendants were terminated before relaunch. Existing preview PID 28340 / port 5178 retained.

## 2026-09-10 AI result bridge and batch fix

- Fixed desktop runAiSidecar dropping result.words and close-signal shadowing AbortSignal during cleanup. Runnable bridge regression checks actual function source for timestamp forwarding and cancellation.
- AI remains available on fully placed lines. Default regenerates a candidate; fill-only remains in shared dropdown. Batch all timed/unfinished rows runs serially; pending row markers, visible fixed-height progress, apply valid candidates in one project-history snapshot. Failed/cancelled/stale results never overwrite source. Serial inference reloads models per row; long-song throughput is not optimized yet.
- Passed build, word timing, timing conflicts, desktop bridge and JS syntax checks. Browser harness using real component/hook and deterministic bridge verified all-three apply/one undo, second-row failure continuation, stale candidate excluded from apply, cancellation, 48px preview height and no toolbar overflow. This harness does not prove native Electron IPC.
- Actual desktop runAiSidecar function executed against installed local Chinese model and synthetic Mandarin speech; six word timestamps reached its resolved result (.codex/word-ai-batch/desktop-result.json). Real-song/multilingual accuracy and installed release were not tested.
- Inference child PID 45228 exited successfully; test browser tab closed and temporary harness/audio removed. Existing user desktop PID 57804 and preview PID 28340 (5178) are retained; desktop must be restarted after saving to load main-process changes.

## 2026-09-11 Offline pronunciation improvements

- English: shared line/word SOFA paths extend a temporary dictionary only for OOV words, using CMU then local g2p-en prediction. Original model dictionary and lyric text remain intact; predicted phones must match model vocabulary. No runtime downloads; setup fetches NLTK resources and packaging includes them. In-process prediction cache is bounded at 2048 words (not persistent across per-line sidecars).
- Word alignment: Chinese uses whole-line pinyin before unit slicing; Korean applies g2pk2 contextual sound changes with Windows python-mecab-ko wheels. Japanese reads whole-line pykakasi pieces; compounds crossing user unit boundaries reject with an explicit merge instruction instead of inventing per-kanji timing. Mixed-language lines and digit readings remain unsupported; no cross-model segment alignment is claimed.
- 25 Python tests passed, including actual offline G2P for interstice, 银行行长, 국물, 今日, dictionary preservation, exact unit mapping and refusal of ambiguous Japanese boundaries. Network download was blocked in pronunciation tests. Full multilingual song-quality, packaged EXE and performance tests are not completed.
- Measured installed resource size: g2p_en 3.23 MiB, g2pk2 0.10 MiB, Korean dictionary 107.00 MiB, NLTK data 12.77 MiB (excludes some transitive dependencies/native libraries). The earlier few-MB estimate applied to English, not the Korean morphological dictionary.
- This turn started no persistent service; dependency installation and test commands exited. Existing user desktop/preview left intact.

## 2026-09-27 Playback, batch AI and autosave corrections

- Scope: current working tree, including existing uncommitted word-editor work. Subagents implemented separate playback, storage, batch AI and short-anchor slices; integration corrected incomplete batch forwarding, stale row callbacks, full-resource hashing and cancellation error handling. No reset, commit, push or release was performed.
- Interaction contract: preserve layout, selection-versus-playback semantics, quick-timing preroll and manual editing. Playback highlight changes at media-frame boundaries without color/opacity/font interpolation; follow scrolling is immediate. Clock ticks no longer repaint unchanged lyric-row content; callbacks retain current state. Paused karaoke seeking repaints immediately and playing RAF is independent of throttled React time updates.
- Storage: native IndexedDB v3 separates metadata from media/waveform/spectrum. Existing v2 records remain readable, then migrate atomically on save. Unchanged immutable resource references skip payload writes without hashing or reading media; persisted tokens detect another window's write. Save completion follows transaction commit, writes are serialized, failures roll back, and eviction covers both versions and resource records.
- AI: one batch IPC and sidecar, one vocal separation over the selected span, same-language ONNX session reuse (one retained model at a time). Per-row results stream through the existing progress channel; partial failures continue, cancelled batches retain previously applied rows. Single-line output stays a draft. Media/content changes and duplicate results are checked before application. Model hashing consumes AbortSignal directly, preventing uncaught exceptions in progress callbacks.
- Short anchors: exact normalized matching only, constrained by neighboring trusted anchors and word order; ambiguous duplicates and low-confidence matches are rejected. Normalized ASR tokens are reused rather than repeatedly normalized in candidate windows.
- Passed: `npm run build`, `npm run test:word-timing`, `npm run test:timing-conflicts`, `npm run test:media-analysis`, `node --experimental-strip-types scripts/check-lyric-editing.mjs`, `node --experimental-strip-types scripts/check-playback-clock.mjs`, `node scripts/check-word-ai-bridge.cjs`, `node scripts/check-model-cancellation.cjs`; Python `../.ai-runtime/Scripts/python.exe -m unittest discover -s tests -v` from ai-sidecar (32 tests). Existing third-party g2p-en ResourceWarning remains; it does not fail tests.
- Browser runner: `node scripts/check-performance-browser.mjs <installed-playwright-directory> <chromium-executable>`. Uses an isolated browser/profile and local Vite server, creates/removes its own harness, and closes resources in finally. It checks actual IndexedDB v2 migration, resource-write counts, rollback, ordering, eviction; React single draft/batch streaming/stale-result/cancel paths; paused karaoke seeking; and actual media playback in the full UI.
- Browser fixture: 100 timed lines, 30-second generated PCM WAV, 32,768 waveform bins and 6,144 × 112 cached spectrum. This is a workload fixture, not a song-quality reference. After direct frame painting, measured line-boundary P95 was 34.886 ms in a passing development-build run (14 transitions, first observation excluded because recording began mid-line), compared with 103.058 ms during the intermediate React-only implementation. This is not a controlled comparison against the original released build or a 60 FPS guarantee; frame-interval P95 was 58.6 ms. Widths 375/768/1024/1440/1920 passed without page overflow; zero page errors. Screenshot visually reviewed.
- Evidence: `output/performance-check/report.json`, `output/performance-check/line-editor.png`. Latest run replaces these files. Initial browser loading attempts timed out; their recorded browser/process trees and port were cleaned before retry. No user browser or desktop was restarted.
- Limits: full model batch reuse is verified with deterministic model/runner doubles, not a fresh real-song GPU benchmark; no new multilingual accuracy claim. Installed EXE/installer is unchanged. Desktop main-process fixes require rebuilding/reopening the source desktop after saving user work. User media/projects were not migrated during tests; only isolated test data was used. Layout/style redesign, dependency upgrades and speculative FFT changes were excluded.
- Final browser run passed including export-preview click-to-seek: line-switch P95 35.457 ms, frame-interval P95 54.3 ms, no page errors. The same run verified all five widths. These numbers characterize the generated fixture and current machine only.
- Cleanup: browser checks temporarily started Node/Vite and owned Chromium trees. The recorded final test processes and port 5173 exited/released; earlier owned test roots and descendants were also checked absent. No temporary harness directory or intentionally retained service remains. The installed user application was not touched.

## 2026-10-31 v1.1.0 release verification

- Scope: package all existing word-editor, AI, playback, storage, parsing and regression-test changes into a new v1.1.0 release, based on v1.0.1 (`f227ce3`). The user explicitly authorized committing, pushing and publishing. No new visual design or interaction contract was introduced in this release pass. The small additional development fix ignores atomic-write temporary directories and build caches after reproducing a Windows Vite `EBUSY` crash.
- ENG: frontend production build and desktop syntax checks passed. Word timing, timing conflicts, media analysis, word-AI IPC, desktop updates, lyric editing, playback-clock and model-cancellation checks passed. Python unit tests passed: 32 tests. The final staged diff passed whitespace checks. The lockfile change is restricted to the two root version fields; dependency versions are unchanged.
- FLOW: a harness on the existing Browser MCP connection passed paused karaoke scrubbing, single-line draft isolation, streamed batch application, stale-row rejection and cancellation preserving completed rows. The task used one owned background tab and port 4175, and did not launch another browser or browser profile.
- DATA boundary: this Chromium profile returned `IndexedDB UnknownError: Internal error` from both enumeration and a newly named probe database. The complete IndexedDB migration/rollback suite was therefore not rerun in this pass; the September 27 results above remain historical evidence, not a new pass. Browser MCP also denied workspace uploads under its configured roots. Neither the profile nor upload restrictions were changed or bypassed.
- Native smoke check: the exact packaged x64 application was launched with task-owned data storage. Its About page reported v1.1.0; opening the three-line test project and associating the 15-second WAV succeeded. The word editor was visually inspected. A playback command was dispatched, but the final playback frame was not revalidated after the window was minimized. This is not a complete new UI journey or a clean-system installer test.
- VIS evidence: [packaged word editor](docs/releases/v1.1.0-word-editor.png) and [packaged About page](docs/releases/v1.1.0-about.png). These are actual native application screenshots, not generated design references. Browser screenshot timeout and the later minimized-window capture are not counted as visual evidence. The previously tested desktop size range was not rerun in this packaging-only pass.
- Package integrity: app.asar contains version 1.1.0 and byte-identical desktop entrypoints, HTML, CSS, JavaScript, worker and favicon from the verified build; no task profiles, credentials, media fixtures or logs were found in its 3,624 entries. The rebuilt AI executable matches the packaged resource. Its frozen archive includes the new pronunciation/alignment modules and five offline NLTK data files. The frozen executable started, imported the word-alignment path and returned the expected validation error for an invalid request.
- Windows installer: `ShadowTick-Setup-1.1.0.exe`, 1,759,229,764 bytes. SHA-256: `007d6ba8441fa4b14b9671d088c2611c8ebca6f7cfaf3d0f67ff00781bc313fe`. latest.yml version, size and SHA-512 match the installer. Blockmap and SHA256SUMS.txt are supplied as release assets, not source files.
- Security review found no release-blocking issue. Optional follow-ups are stricter media-path provenance and pinned/checksummed development-time NLTK downloads. Third-party CVE scanning, code-signature validation, clean-system install/uninstall and fresh real-song/GPU/multilingual accuracy benchmarks are outside this pass. The installer is unsigned, and the release notes explicitly state this.
- Cleanup: the owned browser tab, temporary Vite servers, frozen-runtime test and packaged desktop process exited; ports 4173/4175 were checked free. Test-only profiles, harnesses and packaging scratch are removed after preserving the two screenshots and release artifacts. Existing user media, projects, runtimes and earlier installers are retained.

## 2026-12-12 · ShadowTick 1.1.2 本地修复回归

基线 `aa10aded`。应用与工具两套 TypeScript 检查、`npm test` 13 组、`npm run build` 和 Python unittest 44 项通过。Python 在临时环境补齐 pypinyin 和离线发音资源，未跳过测试。

| 审查项 | 回归证据 |
| --- | --- |
| P1-01、09 | `check-runtime.cjs` 覆盖构建清单、摘要、路径和共享环境回退。实际旧 EXE 返回空响应被拒，含 FFmpeg 模块的对照 EXE 返回指定路径。Electron 44 无界面探针正常退出 0，错误引擎退出 1。 |
| P1-02 至 06 | `check-agent.mjs`、`check-project-state.mjs`、`check-project-browser.mjs` 和 `check-desktop-state.cjs` 覆盖未打轴导出、过期草稿、撤销隔离、190 秒时间标记、播放中保存、事务失败与关闭确认。 |
| P1-07、08、10、11 | `check-word-ai-bridge.cjs`、`check-model-cancellation.cjs` 和 `check-desktop-state.cjs` 用受控流和进程替身验证迟到输出、EPIPE、取消、等待退出、转换超时与重试。使用实际文件和 SQLite 锁验证同尺寸损坏、摘要校验与安装锁释放。 |
| P1-12、13 | 浏览器连续切换三个媒体，只复制最后一次解码结果。切工程后旧 Worker 不改写新缓存。真实 FFmpeg 解码中文路径 610 秒 WAV 得到 12,541,600 个单声道样本，未超预算。 |

Chromium 测试使用 100 行合成歌词。整行播放优化前有两次高亮延迟 P95 超过 80 ms，优化后连续两次为 43.2 ms 和 56.5 ms。五档宽度无页面横向溢出。未重新打包、发版或执行真实 GPU 模型推理。KFL 顶栏层级和逐字按钮行等宽布局留给 AGY 实拍复核。

## 2026-12-14 · 歌词对齐多层归一化与全局单调对齐升级

基线 `f70bab8`。纯后端对齐引擎架构升级，无 UI 与交互变更（G2/VIS 不适用）。`npm test` 13 组、`npm run build`、Python unittest 50 项（含新增 10 组对抗场景与管线回归）及 `git diff --check` 全部通过。

- 归一化与预处理：内置 3,034 字简繁/港台日异体字折叠（`han_fold.py`），非破坏性剥离 `[Chorus]`/制作人署名/演唱者前缀/注音假名/括号和声注脚（`phonetics.py`），联合编码中文拼音声韵母近音、日文汉字假名音拍、韩语连音鼻音化及英语缩略词/复合词/音近特征。
- 全局单调对齐与回填：以子词原子切分、Seller 半全局对齐 + NMS 多峰召回替代 Top-8 截断字面匹配；全局单调动态规划引入连续句块奖励、重复副歌序位先验及跨纯音乐间奏零惩罚跳词度；锚点间辅以局部 Smith-Waterman 二次找回、有界人声区间回填与单调非重叠时长裁剪（`matching.py`、`pipeline.py`、`sofa.py`）。
- 十类对抗场景实测（62 行演唱句 + 结构元数据与未唱冗余段）：行级匹配率由 `27.42%`（17/62）升至 `100.00%`（62/62，仅锚点阶段 `98.39%`）；词/音节级匹配率由 `30.25%` 升至 `99.43%`；错配率由 `32.00%`（8/25，含重复副歌跨段抢锚点 84 秒漂移与尾行越界）降至 `0.00%`（0 错配、0 元数据误配、0 时序重叠/越界）；预测边界 MAE 由 `23,523.6 ms`（P95 `84,000 ms`）收紧至 `18.0 ms`（P95 `0 ms`）；10 组总耗时由 `1,657.64 ms` 降至 `74.04 ms`，100 行长歌对齐耗时 `155.50 ms`。临时 Python 3.11 测试环境已清理，无残留进程或监听端口。
