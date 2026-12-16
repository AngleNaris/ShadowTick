# ShadowTick

Windows 歌词与字幕编辑器。版本以 package.json 为准。Electron 主进程在 desktop/，React 渲染层在 src/，本地 AI 管线和回归用例在 ai-sidecar/。

## 开发入口

在仓库根目录用 Node 24 执行 `npm ci`。Codex 和 Claude Code 共用 `node_modules/.bin/starcode`，PowerShell 可直接运行 `.\node_modules\.bin\starcode.cmd`。入口依次查找用户目录下 .agents、.codex 的 Starcode 0.6.13 技能包，只用该包自带的运行时。缺少匹配版本时停止。安装依赖前可用 `node scripts/starcode/cli.mjs`。

首次签出或更新文档后执行 `npm run starcode:docs`。原文索引见 [项目上下文](docs/project-context.md)。脚本取官方 init 预览的映射，在本机仅保留项目原文。运行态的 local、runtime 和测试证据均不提交。新环境须重新生成证据，无法从 Git 还原本地会话。

## 本地验收

在 PowerShell 执行以下命令。AI 测试使用独立环境和离线发音数据。pytest 8 的汇总格式与 0.6.13 原生适配器兼容。首次准备需要网络。项目入口会优先使用此虚拟环境，完成交付后也应保留它以便复核回执。

```powershell
uv venv --python 3.11 .starcode/local/venv
$env:Path = "$(Resolve-Path .starcode/local/venv/Scripts);$env:Path"
uv pip install --python .starcode/local/venv/Scripts/python.exe -r scripts/starcode/requirements.txt
python scripts/prepare-pronunciation.py
npm run starcode:verify
npm test
python -I -m pytest -q
npm run starcode:audit
```

审计需要宿主 KFL 与 Chromium。构建后在本机随机端口临时预览 dist，检查空歌词和粘贴载入，结束即释放。清单、回执和 PNG 留在 .starcode/local 下。浏览器检查不覆盖 Electron 原生对话框或真实模型推理。

## 合并前检查

新受管模块用 `workflow create star "<目标>" --delivery`。按 star 技能绑定原计划、范围和验收，登记 verify / confirm，独立复审并提交版本化文件。针对已提交 HEAD 的每个组件状态使用 probe-tests，pytest 输入含 adapter 为 pytest、空 argv、head、changeDigest、component、state。UI 还要逐状态提交 probe-kfl 回执和截图。由独立审查会话提交 proof。

在持有原始账本和证据的工作区执行 `npm run delivery:check -- local:<任务ID>`，仅退出码 0 允许继续 complete 和交付。它调用正式门禁重新检查当前 HEAD 和证据。未受管签出或缺失回执会失败。此检查在本地运行，不代表远程分支保护或发布。
