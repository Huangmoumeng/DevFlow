# DevFlow 架构说明

当前架构面向单实例、本地或受限网络部署。工作流执行、检查点和历史记录位于同一个 Node.js 进程与 SQLite 数据库中，模型调用通过 OpenAI 兼容接口完成。

## 总体结构

```mermaid
flowchart LR
  Browser[React 工作台] -->|HTTP JSON / SSE| API[Express API]
  API --> System[system-routes]
  API --> Workspace[workspace-routes]
  API --> Runs[run-routes]
  Runs --> Service[run-service]
  Runs -->|提供准备函数| Commands[run-commands]
  Service -->|接纳后调用| Commands
  Service --> Execution[run-execution]
  Execution --> Runtime[LangGraph runtime]
  Execution -->|注入 Agent| Engine[模型与演示 engine]
  Runtime -->|按节点调用| Engine
  Runtime -->|已审批的脚本| Tools[QuickJS Worker]
  Runtime -->|项目联调| Verify[Bubblewrap / Chromium]
  Service --> Store[SQLite store]
  Execution --> Store
  Execution --> Stream[RunStream]
  Stream -->|进度与确认| Browser
  Workspace --> Bench[benchmark center]
  Workspace --> Store
  Browser --> Shared[shared contracts]
  API --> Shared
  Runtime --> Shared
```

## 服务端模块

| 模块       | 入口                                                | 主要职责                                                  |
| ---------- | --------------------------------------------------- | --------------------------------------------------------- |
| 应用装配   | `server/app.ts`                                     | 创建 Express、注册路由、配置静态资源和错误兜底            |
| 系统路由   | `server/system-routes.ts`                           | 登录、健康检查、指标、用户归属和请求级统计                |
| 工作区路由 | `server/workspace-routes.ts`                        | 草稿、模型配置和评测中心                                  |
| 运行路由   | `server/run-routes.ts`                              | 新建、历史、SSE 重放、取消、审批、续跑和分叉              |
| 运行服务   | `server/run-service.ts`                             | 活动运行、订阅、互斥、检查点和生命周期                    |
| 业务命令   | `server/run-commands.ts`                            | 图、模型权限、续跑输入和分叉参数校验                      |
| 执行层     | `server/run-execution.ts`、`server/runtime.ts`      | 预算、并行节点、条件反馈、结构化输出和节点结果            |
| 存储       | `server/store.ts`、`server/checkpoints.ts`          | SQLite 文档版本、历史分页和检查点索引                     |
| 项目验证   | `server/verification.ts`、`server/verify-guest.mjs` | 在 Bubblewrap 内执行类型检查、构建、启动和 Chromium 冒烟  |
| 工具执行   | `server/tools.ts`、`server/sandbox-worker.ts`       | 校验工具和审批参数，单独在 Worker 内使用 QuickJS 运行脚本 |

## 浏览器模块

`web/main.tsx` 负责登录和顶层错误边界。登录成功后加载 `web/studio/studio-shell.tsx`。工作台内部由编辑器、侧栏、运行状态和结果区域组成，历史、评测、模型设置、补丁和项目导出等功能按需加载。

共享状态通过工作台 hooks 管理。`use-workflow-editor.ts` 负责草稿快照、撤销和画布编辑。`run-state.ts` 与 `use-run-session.ts` 负责 SSE 序号、终态确认和断线重连。浏览器 API 使用共享契约校验响应，避免把未经校验的 JSON 直接写入状态。

## 一次运行的生命周期

```mermaid
sequenceDiagram
  participant U as 浏览器
  participant R as run-routes
  participant S as run-service
  participant X as run-execution
  participant DB as SQLite
  participant M as 模型或 stub

  U->>R: POST /api/runs
  R->>S: 校验归属与运行参数
  S->>DB: 保存初始检查点
  S-->>U: 订阅 SSE，返回 Run ID 和执行次数
  S->>X: 执行可运行节点
  loop 已满足依赖的节点
    X->>DB: 保存 start 进度
    X-->>U: SSE start
    X->>M: 请求节点结果
    M-->>X: 模型或演示结果
    X->>DB: 提交节点检查点
    X-->>U: SSE done
  end
  opt 连接中断
    U->>R: GET events?attempt=k&afterSeq=n
    R->>S: 校验归属并查找对应执行
    S-->>U: 按序补发，未结束时继续订阅
  end
  X-->>U: SSE finish、pause 或 error
  X->>DB: 保存运行与累计用量
  alt 保存成功
    X-->>U: saved、paused 或 failed（执行失败）
  else 写入失败
    X-->>U: failed（持久化失败）
  end
```

## 数据边界

- 草稿、运行历史、检查点和模型配置存放在 `DEVFLOW_DATA_DIR` 下的 SQLite，未配置时应用默认使用项目根目录下的 `.data`。模型加密文件须与数据库配套备份。评测中心读取独立的磁盘报告，显式配置数据目录可对齐 CLI 和服务。
- `docs.body` 使用版本化 envelope。旧文档可读取，新写入使用当前版本。
- 检查点索引单独版本化，包含节点、轮次、执行次数、事件序号和输入摘要。
- 开启登录后，用户 ID 参与模型、草稿、运行和评测记录查询。共享进程指标只暴露经过汇总的内存和运行时间。
- `dist/web` 是唯一静态发布目录。服务端编译产物位于 `dist/server` 和 `dist/shared`。

## 故障与恢复

- 模型失败会记录稳定错误码并停止未满足依赖的节点。
- 节点级提交支持从失败节点续跑，已提交的上游结果复用，正在执行的请求属于至少一次语义。
- SSE 断线使用最后连续事件序号重连，重复事件会被客户端丢弃。
- 项目验证按检查阶段定位前端或后端文件节点，复检通过后再进入模型验收。相同条件节点的诊断、目标和子任务组合再次出现时触发 `repair_loop`，没有检查错误时比较反馈文本。详见[故障注入](p4-repair-acceptance.md)。
- 历史版本通过检查点分叉创建新运行，原运行保持不变。

## 设计取舍与运行边界

1. **单实例与并行度**　活动 Run、订阅和最近一次保存失败的回放在内存中。每个实例只接纳一个 Run，繁忙请求返回 409。单个图最多并行执行四个节点。SQLite 便于本机备份，不能替代跨实例调度和事件分发。
2. **恢复和审批**　每个完成节点单独保存，同轮失败不抹去已提交的兄弟节点。执行结果和持久化确认分开，断流只撤销订阅。审批和续跑受尝试次数及检查点版本约束。若最终保存失败，重启后只能从实际写入的数据恢复。
3. **执行隔离**　只读审查与补丁预览不执行源仓库。工具脚本通过审批后进入 QuickJS。项目验证在 Linux 或 WSL 中以只读依赖、独立网络和临时文件系统运行，启动器清空环境并限定 CPU 时间与墙钟时间。默认 Docker 镜像不包含这套验证运行时。编译、启动和首页通过只证明可运行，业务正确性由[独立验收](p2.2-acceptance.md)另行衡量。

[工程规范](engineering-standards.md) · [部署与冷备份](deployment.md) · [本地发布验收](p4.8-acceptance.md)
