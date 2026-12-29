# DevFlow 收尾清单

本清单对应 [v0.9.0](https://github.com/Huangmoumeng/DevFlow/releases/tag/v0.9.0) 的收尾工作：保留可回退的稳定版本，补齐首屏、证据、取舍和复验入口。它是待办与验收记录，**不代表发布了新版本**。

## 一、版本与基线

| 项目 | 值 |
| --- | --- |
| 保留版本 | `v0.9.0`（npm 包、锁文件、健康响应、CHANGELOG 首项、README 徽章一致） |
| 基线提交 | `6cd29dafae3e87f445ab089a5e0672fe52ba4c7c` |
| 基线 CI | [run 52571211232](https://github.com/Huangmoumeng/DevFlow/actions/runs/52571211232)，`verification`、`smoke`、`sandbox` 三项 |
| 发布页 | [v0.9.0 release](https://github.com/Huangmoumeng/DevFlow/releases/tag/v0.9.0) |
| 协议 | MIT，见 [LICENSE](../LICENSE) |
| 保留物 | 原标签、发布页、MIT 声明、原始评测结果（[五需求](benchmark-live-five.md)、[留出集](benchmark-live-holdout.md)、[审查](eval-live.md)）、失败样本（B02、B04 首轮） |
| 仓库状态 | 继续接收缺陷修复，不设为 GitHub 只读归档 |

本次收尾**只改文档与链接**，不改包版本、锁文件、徽章指向、健康响应和 CHANGELOG 的既有版本条目，因此不新建标签、不移动 `v0.9.0`。

## 二、收尾改动

| 顺序 | 工作 | 本次结果 |
| --- | --- | --- |
| 1 | 收尾清单 | 本文件：版本、提交、环境、复验入口、敏感信息核对、备份与恢复口径 |
| 2 | 精简 README | [README](../README.md) 收到 54 行，首屏含问题、定位、一条启动命令、40 秒演示、架构图、实测表和文档入口；原长文移入[使用手册](user-manual.md)，相对链接按 `docs/` 层级重写 |
| 3 | 整理效果证据 | [效果证据](evidence-summary.md)：口径表、总表、逐需求表、失败行、B04 两次运行、来源 SHA、复现命令 |
| 4 | 补设计取舍 | [设计取舍](design-tradeoffs.md)：用 B04 待机超时这一真实故障串起节点提交与至少一次、SSE 重放与保存确认、契约与局部返工、审批与执行隔离；标注单实例边界、已知限制与回归测试 |
| 5 | 复验演示与交付 | 见第五、六节：干净副本回归、独立临时数据目录、GIF 复核结论 |
| 6 | 是否发维护版 | 本次仅整理文档，保留 `v0.9.0`；若后续要发布，按[发布步骤](p4.8-acceptance.md)同步包、锁文件、徽章、CHANGELOG 与健康响应，并为同一提交新建附注标签和 Release |

连带修正：`CHANGELOG.md` 中指向 README 的旧锚点、`docs/eval-live.md` 与 `docs/p4.8-acceptance.md` 的 README 引用改指[使用手册](user-manual.md)。本地未跟踪的 `study/` 文件保留在工作区，不纳入公开提交。

## 三、链接与图片核对

GitHub 以仓库根解析 Markdown 相对链接，因此 `docs/` 内的文件指向同级文档时写文件名，指向代码或根目录文件时写 `../`。本轮对每一条相对路径做了存在性核对，未发现坏链。

| 文件 | 链接/图片数 | 核对方式 | 结果 |
| --- | ---: | --- | --- |
| [README](../README.md) | 13 | 逐条打开目标：4 份新文档、架构/部署/P4.8、CHANGELOG、LICENSE、演示 GIF、启动脚本、3 份实测报告 | 全部存在 |
| [使用手册](user-manual.md) | 约 60 | 同级 `*.md` 与 `*.png`/`*.gif` 走 `docs/` 目录清单；`../server`、`../web`、`../shared`、`../scripts`、`../eval`、`../examples`、`../.github` 走对应目录清单 | 全部存在 |
| [效果证据](evidence-summary.md) | 6 | 5 份同级报告 + 收尾清单 | 全部存在 |
| [设计取舍](design-tradeoffs.md) | 3 | 效果证据、架构说明、收尾清单 | 全部存在 |
| 本次改动的外部引用 | 5 | `docs/eval-live.md`、`docs/p4.8-acceptance.md`、`CHANGELOG.md` 的 README 锚点改指使用手册；新文档之间的相对链接已核对 | 全部存在 |

代表性抽查：`docs/user-manual.md` 中的 `../server/streams.ts`、`../server/run-service.ts`、`../server/sandbox-worker.ts`、`../web/patch.tsx`、`../web/api.ts`、`../shared/flow.ts`、`../eval/labels.json`、`../examples/patch/cart.ts`、`../启动DevFlow.cmd` 均在仓库中命中。图片 `editor.png`、`full-stack-layout.png`、`node-menu.png`、`expanded.png`、`sandbox.png`、`approval.png`、`feedback.png`、`patch-preview.png`、`model-settings.png`、`nodes.png`、`templates.png`、`devflow-demo.gif` 均在 `docs/` 下。

## 四、敏感信息核对

核对范围：Git 跟踪文件、演示素材、评测与验收报告。结论如下。

| 检查项 | 结果 | 依据 |
| --- | --- | --- |
| 模型密钥 | 未入库 | `.gitignore` 忽略 `.env*`（保留 `.env.example`）；示例文件只有空值占位 |
| 其他凭据 | 未发现 | 全仓匹配 `sk-`、`ghp_`、`github_pat_`、`AKIA`、`xoxb-`、`BEGIN … PRIVATE KEY` 无命中；`shared/repository.ts` 中的命中是检测规则本身 |
| 绝对路径与账号 | 已清理 | 本次提交的文档未保留本机绝对路径；本地未跟踪的 `study/` 文件不纳入提交 |
| 报告与结果 | 已脱敏 | 报告不含请求头、响应正文、密钥和本机路径；原始记录在工作区外 |
| CI 凭据 | 不需要 | 三个任务均不接真实模型；`sandbox` 只用固定样例和 stub |
| 本地数据目录 | 不入库 | `.data/`、`*.sqlite*`、`benchmarks/`、`dist/`、`node_modules/` 均被忽略 |

提交前建议再自查一次（PowerShell）：

```powershell
git status --short --ignored | Select-String -Pattern '\.env$|sqlite|\.data'
git diff --check
git ls-files | Select-String -Pattern '\.env$'
```

第二条命令应只有空白差异提示、没有报错；第三条应为空。密钥文件 `.env.models.key` 与数据库同属运行时产物，只随数据目录整体备份，不进入仓库。

## 五、环境与复验入口

从**干净的 DevFlow 副本**开始，只使用本地演示与 stub，不复制个人配置、`.env` 和真实数据库。

| 依赖 | 要求 | 本次记录 |
| --- | --- | --- |
| Node.js | 24.11 或更新的 24.x | 24.17.0 |
| npm | 随 Node 安装 | 11.13.0 |
| Git | 补丁测试需要 | 已具备 |
| 浏览器 | Windows 默认 Edge，其他平台 Chrome，可用 `BROWSER_CHANNEL` 覆盖 | Edge |
| Linux/WSL2 | 仅隔离验证需要 | WSL2 + Bubblewrap |

```sh
npm ci
npm run test:p4.8
npm run eval
npm run eval -- --compare static
```

| 条目 | 期望 | 说明 |
| --- | --- | --- |
| `npm run test:p4.8` | 退出码 0 | ESLint 无告警、默认测试通过、构建与分块、构建产物、浏览器 smoke、发布演练 |
| 默认测试 | 210 项中 207 通过、3 项按环境跳过、0 失败 | 跳过项为真实隔离验证，需另行开启 |
| `npm run eval` | 退出码 0 | stub 假模型，仅验证计分 |
| `npm run eval -- --compare static` | 退出码 0 | stub 假模型，仅验证计分 |
| 隔离单测 | 15/15 通过 | `DEVFLOW_TEST_VERIFY=1` 且已 `npm run verify:setup` |

开启真实隔离路径：

```powershell
npm run verify:setup
$env:DEVFLOW_TEST_VERIFY = "1"
node --import tsx --test --test-concurrency=1 server/verification.test.ts server/benchmark-acceptance.test.ts
```

每条命令记录结果与跳过项；无 Linux/WSL 时，跳过项必须写明原因，不能算作通过。

## 六、演示与交付复验

在独立临时数据目录验证，避免污染正式历史：

```powershell
$env:DEVFLOW_DATA_DIR = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
npm run build
npm start
```

| 场景 | 验证点 |
| --- | --- |
| 启动 | 打开 `http://127.0.0.1:4721/`，`/api/health` 就绪，未配置密钥时进入演示模式 |
| 失败恢复 | 运行四节点流程后取消，历史出现「可续跑」，续跑只重跑未完成节点 |
| 审批 | 「需求与验收」模板停在人工审批，刷新或重启后仍可继续，过期审批返回 409 |
| 改动预览 | 只读导入 `examples/patch`，针对引用生成补丁，回放差异后导出 |
| ZIP | 项目源码模式导出 ZIP，`manifest.json` 记录来源、轮次与删除项 |

**GIF 复核** `docs/devflow-demo.gif` 为 1120 × 748、200 帧、40 秒，画面与当前工作台一致，本次**不更新**。演示说明必须标明使用本地 stub 与合成模型输出，且「恢复演示」和「五需求报告」来自不同运行。

面试演示顺序：输入需求并展示依赖图 → 契约审批 → 并行分支 → 注入一次失败 → 重启后仅续跑未完成节点 → 对比执行次数与费用 → 展示独立业务验收。

## 七、提交与 CI 判定

收尾提交已推送，三项 CI 已判定。

| 项目 | 值 |
| --- | --- |
| 提交 | `b269ff602c0f5c59fd305e8ec22cbce9d67ff692` · `docs: 完成 DevFlow 收尾文档整理` |
| 变更 | 8 个文件，983 增、612 删：README、CHANGELOG、4 份新文档、2 处链接修正 |
| 工作流 | [run 52582001479](https://github.com/Huangmoumeng/DevFlow/actions/runs/52582001479)，第 57 次运行 |
| 结果 | 第 2 次尝试 `verification`、`smoke`、`sandbox` 三项全部 success |
| 标签 | 附注标签 `v0.9.0`（`3ff1a56`）仍指向 `6cd29da`，未移动 |

- 首次尝试（attempt 1）中 `verification` 与 `smoke` 通过，`sandbox` 在「Exercise real type failure, repair and browser smoke」失败，耗时约 181 秒；对同一提交重跑失败任务后通过。重跑前代码没有改动，该步骤属于已知的不稳定项，这里按事实记录，不当作一次通过。
- 同一批的第二条文档提交 `58caace`（补本节记录与 README 行数校准）在第 1 次尝试即三项全绿：[run 52585623187](https://github.com/Huangmoumeng/DevFlow/actions/runs/52585623187)。此后仅文档的小改动不再逐条登记，以 Actions 列表为准。
- 推送前用 `git diff --check`、`git status --short` 确认只有文档变更，没有 `.env`、数据库、构建产物或数据目录。
- 本次不创建新标签、不移动 `v0.9.0`、不修改 Release。

## 八、备份与回退

需要备份时停服，在工作区外做冷备份，恢复只还原到新卷。数据库 `devflow.sqlite` 与密钥文件 `.env.models.key` 必须配套；详细步骤见[部署与冷备份](deployment.md)。

## 九、维护范围

- DevFlow 只接收影响使用的缺陷修复、依赖兼容和文档维护。
- 保留[架构说明](architecture.md)、[工作台性能对照](p4.7-acceptance.md)和[五需求报告](benchmark-live-five.md)。
- RepoPilot 单独维护 Git、版本、配置、数据库和 CI；公共 DevFlow 页面不新增尚未公开项目的链接。
- 收尾完成的判定：陌生人可运行演示、结果可追溯、失败可复现、限制说得清。不为此引入注册中心、微服务或更多模板。
