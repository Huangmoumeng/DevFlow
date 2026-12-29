# DevFlow 版本记录

## 未发布 · 文档收尾

本条目只整理文档与链接，包版本仍为 0.9.0，标签与发布页保持 `v0.9.0` 不动。

- README 精简为 54 行首屏，保留问题、定位、一条启动命令、40 秒演示、架构图和实测结论；原长文移入[使用手册](docs/user-manual.md)，相对链接按新层级重写。
- 新增[效果证据](docs/evidence-summary.md)：五需求首轮与 B04 补测总表、逐需求结果、失败行、来源 SHA、复现命令和 stub/真实模型/人工抽检口径。
- 新增[设计取舍](docs/design-tradeoffs.md)：以 B04 待机超时为例说明节点检查点与至少一次执行、SSE 重放与保存确认、契约与局部返工、审批与执行隔离，并列出单实例边界、已知限制与回归测试。
- 新增[收尾清单](docs/closeout-checklist.md)：版本与基线、敏感信息核对、复验入口、演示复验和提交判定。
- 新增[编排 vs 单次调用](docs/orchestration-ablation.md)：同需求、同契约、同验收下两臂各 2 次，编排 2/2 通过但费用 3.8 倍，按每次成功折算的期望成本与单次调用基本相当；配套 `--solo` 对照臂与 `npm run bench:ablation` 复跑。
- 将文档中指向 README 旧锚点的链接改为使用手册；本地未跟踪的 `study/` 文件不纳入本次提交。

## [v0.9.0](https://github.com/Huangmoumeng/DevFlow/releases/tag/v0.9.0) · 2026-12-30

本版覆盖 P4.1 至 P4.8 和自动修复闭环补强。[查看与 v0.8.0 的差异](https://github.com/Huangmoumeng/DevFlow/compare/v0.8.0...v0.9.0)。

- 以 [P4.1 基线](docs/p4.1-acceptance.md)复核多用户分页，拆分工作台状态、组件和[服务端运行链路](docs/p4.4-acceptance.md)。[架构图与时序图](docs/architecture.md)标注检查点、重放和失败恢复边界。
- [前端按需加载](docs/p4.7-acceptance.md)增加分块上限、加载故障恢复和大画布回归。[自动返工](docs/p4-repair-acceptance.md)识别重复诊断并停止循环。
- 修复保存失败后无效续跑可能清除事件回放的问题，补充旧版模型数据库的只读兼容和[五需求实测及 B04 补测](docs/benchmark-live-five.md)。
- [P4.8 发布验收](docs/p4.8-acceptance.md)新增 ESLint、跨层引用检查、版本徽章校验和本地复验命令 `npm run test:p4.8`。开发环境请使用 Node.js 24.11 或更新的 24.x，按锁文件重新安装依赖。

## [v0.8.0](https://github.com/Huangmoumeng/DevFlow/releases/tag/v0.8.0) · 2026-12-26

本版覆盖 P3.1 至 P3.6，提供单实例部署、账号隔离、运行指标和可复现的浏览器演示。[查看与 v0.7.0 的差异](https://github.com/Huangmoumeng/DevFlow/compare/v0.7.0...v0.8.0)。

- [服务健康检查](docs/p3.1-acceptance.md)和[账号隔离](docs/p3.2-acceptance.md)覆盖登录、模型、草稿、运行和评测。修复浏览器退出请求缺少 JSON 请求头导致会话未注销的问题。
- [Docker 部署手册](docs/deployment.md)提供回环启动、命名卷冷备份、恢复和回退步骤。镜像构建上下文只纳入构建所需目录和文件。
- [分档压测](docs/p3.4-acceptance.md)记录单实例同时执行 1 个 Run 的接纳边界。[指标接口](docs/p3.5-acceptance.md)按账号统计执行终态、时延和用量，续跑仅增加本次调用。
- 新增 [40 秒演示](docs/devflow-demo.gif)和 [P3.6 本地验收](docs/p3.6-acceptance.md)。`npm run test:p3.6` 用浏览器和本地 stub 验证失败恢复、评测中心、退出和账号隔离。版本测试直接核对 npm 元数据、锁文件和健康响应。

## [v0.7.0](https://github.com/Huangmoumeng/DevFlow/tree/v0.7.0) · 2026-12-23

本次发布完成 P2 评测验证链路，覆盖评测中心、CI 回归和人工抽检重算。P2.8 的验收清单记录了抽检口径、未知判定拒绝、报告重算和评测中心回归结果。

### P2 评测中心与回归验证

- 评测中心只读查看 benchmark、预算矩阵和对照实验，提供脱敏摘要、Markdown 报告和 CSV 下载。
- CI 回归工作流覆盖完整测试、stub 评测、构建产物、浏览器 smoke、Bubblewrap 隔离验证和业务验收。
- 人工抽检支持按 finding ID 标记 `true_positive` / `false_positive`，只对已复核意见计算误报率，未知 ID 和非法值会被拒绝。
- [P2.6 评测中心验收清单](docs/p2.6-acceptance.md)、[P2.7 CI 回归验收清单](docs/p2.7-acceptance.md)和[P2.8 人工抽检验收清单](docs/p2.8-acceptance.md)已归档。

## [v0.6.0](https://github.com/Huangmoumeng/DevFlow/releases/tag/v0.6.0) · 2026-12-23

本次发布收录从全栈源码交付到真实模型评测的改动。0.5.0 和 0.5.1 是开发期间的版本号，均随 v0.6.0 首次发布。[查看与 v0.4.0 的差异](https://github.com/Huangmoumeng/DevFlow/compare/v0.4.0...v0.6.0)。

### 源码交付与隔离验证

- 契约审批后并行生成 React 和 Express 源码，支持逐轮预览和 ZIP 导出。返工只替换指定文件，可显式删除本节点的非入口旧文件。
- Bubblewrap 隔离环境执行类型检查、构建、服务启动和 Chromium 首页冒烟，失败时只重跑对应节点。Windows 支持选择 WSL 发行版。
- [库存台账实测](docs/inventory-live.md)和[隔离返工实测](docs/verification-live.md)随提交 [58d6f00](https://github.com/Huangmoumeng/DevFlow/commit/58d6f00) 归档。

### 全栈评测与预算矩阵

| 阶段 | 提交 | 本次发布收录的内容 |
| --- | --- | --- |
| P2.1 | [d27aadc](https://github.com/Huangmoumeng/DevFlow/commit/d27aadc) | 5 组固定需求、独立重复实验、费用预留和 SQLite 中断恢复 |
| P2.2 | [6eb84ac](https://github.com/Huangmoumeng/DevFlow/commit/6eb84ac) | [每组 7 项 API 验收](docs/benchmark.md)，区分业务通过率和可运行率。[固定样例](docs/benchmark-stub.md)通过 105 组检查，另有 5 个故障样例被识别 |
| P2.3 | [961d705](https://github.com/Huangmoumeng/DevFlow/commit/961d705) | 各预算档位独立运行，汇总 Token、费用、P95 和预算不足样本 |
| P2.4 | [c4cb435](https://github.com/Huangmoumeng/DevFlow/commit/c4cb435) | [B05 留出集实测](docs/benchmark-live-holdout.md)，每档 1 次。1 元档预算不足，2.5 元档通过 7/7 组业务验收 |

## [v0.4.0](https://github.com/Huangmoumeng/DevFlow/tree/v0.4.0) · 2026-12-22

本标签归档以下功能和评测报告。日期按提交记录，指标按报告中相应轮次统计。开发期间部分测试早于代码提交，表中的提交用于定位报告或功能首次入库的版本，具体测试条件以各报告为准。

| 日期 | 提交 | 功能与验证 |
| --- | --- | --- |
| 12-19 | a82a606、d61b3b0 | [提示词回归](docs/eval-stub.md)覆盖 24 个标签，[静态辅助回归](docs/eval-static-stub.md)覆盖 34 个标签。固定响应验证计分逻辑。 |
| 12-20 | c998c8a | P0 引入条件分支、共享上下文、结构化输出和定向反馈，每个条件最多返工 3 轮。 |
| 12-20 | 6c5c53b | P1 支持检查点版本、人工审批、暂停恢复和历史分叉。 |
| 12-20 | e428d55 | P2 支持工具审批、QuickJS 隔离执行、画布节点替换与删除。 |
| 12-20 | 769ca04、d33f024 | 移除 12 节点限制，支持 15 节点全栈布局与按模型、节点设置输出上限。 |
| 12-20 | 375d3ed、f2958cf、da74293、3b23fc6 | 自动拆分、格式修复和依赖传递。见[借还系统](docs/workflow-case.md)与[跨场景验证](docs/handoff-cases.md)。 |
| 12-21 | 04ebc50 | 一键项目与逐节点选模。[首轮工单](docs/ticket-case.md)耗时 14 分 11 秒，[第二轮](docs/ticket-comparison.md)耗时 19 分 11 秒。 |
| 12-21 | d3034d3 | 共享接口契约与局部返工。[第三轮](docs/ticket-contract.md)两端模型验收通过，手动续跑 6 次。 |
| 12-22 | e3cd8ad | 动态 Token 预算、截断重试、费用上限和思考强度。[第四轮](docs/ticket-budget.md)用时 15 分 37 秒，527,233 Token，2 次截断均自动恢复。 |
| 12-22 | 8201414 | [真实模型审查](docs/eval-live.md)共 20 次请求，42,481 Token。复核方式为 AI 复核。 |
| 12-22 | cc6ae2f | 测试服务避开 fetch 禁止端口，覆盖 API、模型、评测、构建产物与浏览器测试。 |
| 12-22 | v0.4.0 | 发布版本基线，补充[数据迁移和恢复说明](docs/user-manual.md#数据迁移与恢复)。评测默认写入配置的数据目录下的 eval 子目录。 |

[面试说明](docs/interview.md)中的实测指标沿用上述报告。历史单次结果受模型版本和运行环境影响，重新运行时请记录代码版本、模型及日期。
