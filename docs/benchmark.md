# P2.1 · 全栈项目评测基础设施

评测轨道为固定契约。实验按同一模板、需求和接口约定执行，便于复查每次生成所用的输入。P2.1 记录执行结果和费用，不包含业务断言评分。原来的 `npm run eval` 仍用于只读代码审查。

## 本地试跑

在仓库根目录使用 Node.js 24 和已安装的开发依赖。

```sh
npm run bench -- --list
npm run bench
npm run bench -- --mode stub --case B01,B02 --repeat 2
npm run bench -- --case all --repeat 3 --stop-after 4
```

最后一条命令创建 15 个独立运行，完成 4 个后按计划中止。记下控制台输出的 experimentId，替换下方占位符。正常退出后重复使用相同 ID 不会重做已完成的运行。

```sh
npm run bench -- --resume <experimentId>
```

命令行默认使用内置 stub。它不加载项目 .env，不读取模型库，也不调用网络模型。前后端返回可区分各案例的固定文件，验收返回模拟决策。每次运行调用 4 次模拟模型，Token 按模拟载荷字节数除以 4 向上取整。金额仅供验证计费和预算控制。不会启动这批模拟应用。

## 用例与版本

| 案例 | 重点 | 用途 |
|---|---|---|
| [B01 个人记账](../benchmark/cases/B01-expense/task.md) | 分币金额、分类、跨月编辑、收支统计 | 开发 |
| [B02 库存台账](../benchmark/cases/B02-inventory/task.md) | 入出库、事务、并发、分页 | 开发 |
| [B03 团队任务](../benchmark/cases/B03-team/task.md) | 会话、团队权限、改派和状态流转 | 开发 |
| [B04 会议室预约](../benchmark/cases/B04-booking/task.md) | 半开区间、冲突写入、取消后重约 | 开发 |
| [B05 多租户工单](../benchmark/cases/B05-ticket/task.md) | 租户隔离、队列可见性、竞争抢单 | 留出 |

每个目录包含 task.md、manifest.json 和 contract.json。修改需求时同步更新版本。B05 默认排除，使用 `--case all` 或显式指定 B05 时才执行。建议冻结模型与提示词后再用它做真实测试。

执行器使用项目源码模板的 LangGraph 流程，固定契约节点直接提供经共享 schema 验证的契约，审批节点确认摘要一致后自动批准。两者不产生模型费用。前后端并行，下游联调验收决定汇总或返工。不同项目及重复运行串行调度，不共享节点结果。相同配置的真实模型可能返回不同代码。

## 费用上限与恢复

```sh
npm run bench -- --case B02 --budget 0.001
npm run bench -- --resume <experimentId> --budget 2
```

- `--budget` 单位为人民币，限制整个实验。stub 默认为 5。价格在 [baseline.json](../benchmark/configs/baseline.json) 中按每百万 Token 固定，输入、缓存命中、输出分别为 2、0.04、8 元。该价格用于可比估算，不能代替账单。更换模型前要检查价格是否适用。
- 发送前按输入体字节数加余量和最大输出额度预留费用，每次模型请求和重试都单独登记。拿到用量后结算，释放多余预留。无法预留时状态为 budget_exceeded，即使余额为正也可能提前停止。前后端并发时会考虑另一端已占用的额度。
- `estimatedCny` 只含已结算金额，`heldCny` 是未确认预留，`occupiedCny` 为合计。未知用量不当作免费。续跑只允许提高总预算，变更写入 budgets。估算依赖模型报告和价格设置，无法保证服务商实际扣费上限。
- Ctrl+C 可请求中断。已落库的节点、轮次和已完成的独立运行会复用。进程强制退出后，未完成节点可能再次调用，先前未收到用量的请求仍保留预留。恢复语义为至少一次。运行中禁止同一实验的第二个写入者。
- 恢复时校验版本、需求及工作流摘要、基线、代码、依赖锁文件、Node 版本和模型配置。无法匹配时需切回原环境或创建新实验。已终结的 failed 样本保留，不因恢复被替换。退出码 0 表示计划执行完毕且没有执行失败，2 表示未完成或存在失败，130 表示收到中断，1 表示参数或环境错误。

## 实验数据

设置进程环境变量 `DEVFLOW_DATA_DIR` 可指定工作区外的绝对路径。没有设置时默认取 Windows 的 `%LOCALAPPDATA%/DevFlow/data` 或 Linux 的 `$XDG_DATA_HOME/DevFlow/data`（未设置则用 `~/.local/share/DevFlow/data`）。CLI 不自动加载项目 .env。每个实验独占 `benchmarks/<experimentId>/`。

| 文件 | 内容 |
|---|---|
| config.json | 需求、契约、模板、模型名、价格、预算历次调整、Git HEAD、源码与依赖摘要 |
| experiment.sqlite | 权威记录，保存每个 runId 对应的节点事件、原始输出、请求预留及用量 |
| lock.sqlite | 并发写锁，进程退出后释放 |
| results.jsonl | 每次运行一行，包含状态、节点指标、验证阶段、文件内容摘要，不包含源码正文 |
| summary.json | 计划和完成数量、暂停或预算不足、Token、预留及结算汇总 |

SQLite 在节点与费用变更时写入。JSON 文件在实验开始、恢复与正常退出时刷新，异常退出后先恢复再查。工作区有未提交修改时，以 sourceHash 和配置快照辅助定位版本。文件摘要排除包含随机运行编号的 manifest.json。completed 表示流程结束；是否验收、通过运行验证分别看 artifact.review 和 artifact.execution。stub 的这两项固定为 stub、unverified。

## 真实模式的边界

真实模式需要显式提供 `--mode live`、`--model` 本地配置名和正数 `--budget`。续跑时必须再次指定 live 和相同配置名，默认沿用已有总预算。只有真实模式才打开本地模型库。不要将密钥作为命令行参数。额外指定 `--verify` 会在自动审批后调用已安装的隔离验证器并执行生成代码。首次使用前请阅读[隔离说明](verification-live.md)。本阶段仅测试了 stub 路径，未调用真实模型。原始记录只保存在本地，分享结果前应进行脱敏检查。
