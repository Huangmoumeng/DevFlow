# DevFlow

[![DevFlow CI](https://github.com/Huangmoumeng/DevFlow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Huangmoumeng/DevFlow/actions/workflows/ci.yml)
[![版本 v0.9.0](https://img.shields.io/badge/release-v0.9.0-126b59)](https://github.com/Huangmoumeng/DevFlow/releases/tag/v0.9.0)
[![License MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**要解决的问题**　把一份需求交给多个角色并行做完，同时让每一步可观察、可中断、可续跑。真实施工里的痛点是模型生成到一半失败、断线丢进度、改一个字段要全量重来、验收说不清哪一步错了。DevFlow 把这些做成按节点提交的检查点、可重放的事件流、定向退回和可验证补丁。

**产品定位**　基于 LangGraph 的多角色研发工作流编排器，本地单实例运行。在 React Flow 上连接角色、条件分支、人工审批和工具节点，按依赖并行执行，最多同时 4 个节点。只读仓库审查把结论定位到源码行，核对差异后导出补丁；项目源码模式可生成全栈工程，在 Bubblewrap 内完成构建、启动和浏览器冒烟。定位是本地单用户，不自动把生成代码合入任何仓库。

**一条启动命令**

```sh
docker compose up -d --build --wait
```

打开 [http://127.0.0.1:4721/](http://127.0.0.1:4721/)，点「运行工作流」。未配置模型密钥时自动使用本地演示（stub），调度、并行、SSE 与 SQLite 均为真实执行。Windows 也可双击 [启动DevFlow.cmd](启动DevFlow.cmd)。

**40 秒演示**

![DevFlow 登录后执行四节点流程，交叉审查失败后复用已完成节点，查看评测并退出](docs/devflow-demo.gif)

演示使用本地 stub：前三个节点已提交，交叉审查注入一次空响应，重启后只续跑未完成节点，四次节点共五次调用。画面中的模型输出与用量为合成数据，评测中心展示另一次独立模拟。

**架构**

```mermaid
flowchart LR
  B[浏览器工作台] -->|JSON / SSE| A[Express API]
  A --> S[run-service]
  S --> X[run-execution]
  X --> R[LangGraph runtime]
  X --> E[模型或演示 engine]
  X --> Q[QuickJS 工具 Worker]
  X --> V[Bubblewrap 项目验证]
  S --> D[(SQLite 检查点与历史)]
  X --> D
```

**实测结论**　2026-12-24 至 12-27，模型配置 `deepseek-v4.1-flash-1017`，提示词 `files-p2.1`，温度 0，思考强度 `low`，最多返工 1 轮。

| 证据 | 生成完成 | 可启动 | 独立业务通过 | 样本 | 请求 | 已知 Token | 估算费用 | 报告 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 五需求 live 首轮 | 5/5 | 4/5 | 3/5 | 5 | 24 | 556,771 | ¥3.05 | [五需求](docs/benchmark-live-five.md) |
| 仅 B04 补测后替换 | 5/5 | 5/5 | 4/5（34/35 组） | 5 | 27 | 675,909 | ¥3.80 | [五需求](docs/benchmark-live-five.md) |
| 固定 stub 沙箱回归 | 15/15 | 15/15 | 15/15（105/105 组） | 15 | 60 | 190,107（模拟） | ¥0 | [stub](docs/benchmark-stub.md) |
| 只读审查 live | — | — | 34/34 位置召回 | 12 文件 | 20 | 42,481 | ¥0.105 | [评测](docs/eval-live.md) |
| 编排 vs 单次调用 | 4/4 | 2/2 vs 1/2 | 2/2 vs 1/2（14/14 vs 7/7 项） | 4 | 13 | 297,598 | ¥1.85 | [对照](docs/orchestration-ablation.md) |

失败行保留：B02 库存编辑限制未通过（预期 HTTP 400，实际 200）；B04 首轮受本机待机影响超时，单独补测后 7/7 组通过。样本量小，仅有 AI 复核、未做人工抽检，结果不能外推到其他模型或需求。逐项口径、来源 SHA 与复现命令见[效果证据](docs/evidence-summary.md)。

对照实验是部分证伪：单次调用成功时业务分与编排相同、费用只有 26%，但 2 次里失败 1 次；按每次成功折算，两臂期望成本几乎相同（¥0.73 对 ¥0.77）。编排买到的是「失败可定位、可定向返工」，不是更省钱。详见[编排 vs 单次调用](docs/orchestration-ablation.md)。

**文档**

[使用手册](docs/user-manual.md) · [效果证据](docs/evidence-summary.md) · [编排 vs 单次调用](docs/orchestration-ablation.md) · [设计取舍](docs/design-tradeoffs.md) · [收尾清单](docs/closeout-checklist.md) · [架构说明](docs/architecture.md) · [部署与冷备份](docs/deployment.md) · [P4.8 发布验收](docs/p4.8-acceptance.md) · [版本记录](CHANGELOG.md) · [LICENSE](LICENSE)

**边界**

- 单实例只接纳一个 Run，同时最多执行 4 个节点；没有多人身份与权限分级，审批由本机用户完成。
- 节点完成即提交检查点，崩溃恢复属于至少一次执行：已提交结果复用，未提交的调用可能重跑并计费。
- 项目隔离验证需要 Linux x64 或 Windows + WSL2；未启用时只生成和导出，不执行源码。
- 草稿、检查点、历史和加密密钥都在 `DEVFLOW_DATA_DIR`（默认 `.data`）的 SQLite 内，需整体备份和保管。

收尾范围与维护边界见[收尾清单](docs/closeout-checklist.md)。本仓库只接收影响使用的缺陷修复、依赖兼容和文档维护；仓库理解与自主执行在独立的 RepoPilot 中进行。
