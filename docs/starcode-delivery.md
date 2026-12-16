# ShadowTick 接入与歌声对齐回归

<!-- starcode:plan-baseline:start -->
## 目标与边界

按繁星指定的六项范围执行。以 b5478f014d0ac4374b34e793c50f6f28abe39a9f 为基线，复验它对 pipeline.py 和 sofa.py 的改动及两份回归测试。此次只新增治理和回归能力，不追认历史开发受管，不调整编辑器、推理或数据格式，不推送。

## 实施与验收

1. AC-1 通过官方 init 安装两套入口与十份技能，固定宿主 0.6.13。保留原文路径，登记项目索引，排除产物和私有证据。提供失败即阻断的合并前检查。验证入口、文件边界与无证据拒绝行为。
2. AC-2 执行 scripts/check-all.mjs 全套 Node 回归及生产构建。AC-3 通过 pytest 收集 ai-sidecar/tests，覆盖行首、跨间奏与英语尾奏。由 probe-tests 保存执行回执。
3. AC-4 继承 src/App.tsx 的桌面双栏结构与黑底青色直角主题。以真实 React 构建验证左侧导入区初始空文本、粘贴两行并点击载入后的内容和提示，核验 KFL 探针与两张 PNG。范围只含歌词输入和载入，排除文件选择、媒体和原生桥接。无控件改造。
4. 核对 README、逐字计划、发布说明及 verification.md 的适用范围。独立复审本轮完整差异与回归证据，修复必修项后复验。本地提交后用当前 HEAD 绑定 proof，检查通过再 complete。

## 写入范围

双平台引导及模式、Starcode 共享配置与忽略规则、PROJECT.md、docs 下本计划与上下文登记、scripts/starcode、starcode.cmd、npm 清单及锁、pytest.ini、.gitattributes。运行数据仅在本地。依赖宿主技能、Node、Python 3.11、浏览器，未决事项无。
<!-- starcode:plan-baseline:end -->

<!-- starcode:delivery-record:start -->
Task: local:01M9ZQQ8QQQXFBF4V02MPW6Y3S
Plan version: 2
Review: passed
Verification: passed

Reviewer declaration: independent
Direction: 独立核对 b5478f01 与本轮 36 份文件。原提交的业务逻辑未重写，本次只接入双端治理与回归检查。
Correctness: 核对入口、任务门禁、Git 隔离和 AC-1 至 AC-4 原始回执。缺失任务与未通过验收均返回非零。审查终端的系统 Python 别名不可用，受管测试使用项目 Python 3.11。无必修问题。
Proportionality: 沿用宿主 CLI、现有 Node 检查和 pytest，不改产品、不提交私有证据。KFL 限于歌词输入与载入，原生文件、媒体及模型推理未测。
Next: 提交后绑定实际 HEAD，独立核验回执并执行交付门禁。仅本地交付。
- AC-1: met — scripts/starcode/verify.mjs 实测 2 个适配器、10 个模式、文档及隔离，缺任务被拒。
- AC-2: met — scripts/check-all.mjs 全部 13 组通过。
- AC-3: met — ai-sidecar/tests 与 scripts/starcode 共 65 项 pytest 通过，含 test_vocal_timing.py 的 13 项。
- AC-4: met — KFL 581e80f9 的 empty 与 loaded 均为 1440×900，各 2 个断言、5 项探针通过。原生强调色回退提示保留。
- AC-1: automated=passed(surface=component); manual=n/a; Executed argv in project root; captured exit code 0.
- AC-2: automated=passed(surface=component); manual=n/a; Executed argv in project root; captured exit code 0.
- AC-3: automated=passed(surface=unit); manual=n/a; Executed argv in project root; captured exit code 0.
- AC-4: automated=n/a; manual=passed(surface=manual_observation); KFL 2.2 审计 581e80f9，1440×900 实测输入前后 4 个断言、每态 5 项探针通过。目检 empty.png 和 loaded.png，行号、两行歌词和载入按钮焦点清晰。沿用三个 Lucide 图标圆头笔画。未测原生文件选择。
<!-- starcode:delivery-record:end -->
