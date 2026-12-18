# DevFlow

一款本地运行的研发工作流编辑器。用 React Flow 连接角色节点，后端将画布编译成 LangGraph.js 执行图，按依赖传递需求和上游输出。

![DevFlow 工作台](docs/editor.png)

## 快速启动

使用 Node.js 24 及 npm。在仓库根目录运行以下命令。

```sh
npm ci
npm run dev
```

打开 [本地工作台](http://127.0.0.1:5173/)，点击「运行工作流」。未设置模型密钥时使用固定演示文本，调度、并行汇合、事件流和数据库均实际运行。

1. 默认流程先分析需求，前端和后端节点并行工作，最后由交叉审查节点汇总。
2. 点击节点修改名称和提示词。从下方圆点拖到另一节点上方建立依赖。选中连线后按 Delete 可删除。
3. 添加一个测试节点，把交叉审查的输出连接到它。保存后刷新页面可恢复草稿。
4. 「运行工作流」使用当前画布快照。「历史」展示最近 10 次结果。恢复示例不会立即覆盖已保存的草稿。

## 可选的模型模式

把 `.env.example` 复制成根目录的 `.env`，设置 `OPENAI_API_KEY` 和可用的 `OPENAI_MODEL`，重启后端。可选的 `OPENAI_BASE_URL` 用于兼容 Chat Completions 的服务。只使用信任的服务地址，环境变量优先于文件配置。

每个角色发起独立的模型调用，可能产生费用。需求、角色提示词和直接上游的输出会发送给模型。请勿输入密钥或私密代码。结果为文本或代码草案，当前不会访问仓库、执行生成代码、提交 Git 变更或创建 PR。

## 工程结构

- [web/main.tsx](web/main.tsx) 负责画布、侧栏和运行快照。
- [web/api.ts](web/api.ts) 处理 HTTP 请求和流式事件解析。
- [shared/flow.ts](shared/flow.ts) 定义数据结构、默认流程及无环校验。
- [server/engine.ts](server/engine.ts) 将每个节点注册为 LangGraph 任务，多父节点用汇合边等待全部输入。增加角色时可从这里接入新的执行函数。
- [server/index.ts](server/index.ts) 加载环境并启动本地服务。[server/app.ts](server/app.ts) 创建 Express 应用，每个实例独立管理 SQLite 连接和运行状态。
- [scripts/smoke.mjs](scripts/smoke.mjs) 用临时数据库和无头浏览器测试主流程。

## 接口与边界

开发服务由 Vite 代理到 127.0.0.1 的 4721 端口。

- `GET /api/flow` 返回当前草稿和执行模式。
- `PUT /api/flow` 验证并覆盖单个草稿。
- `POST /api/runs` 接收完整工作流，以 SSE 返回执行进度和最终保存状态。
- `GET /api/runs` 返回最近 10 次记录和输入快照。

### 运行与保存状态

`start`、`done` 表示节点进度，`finish` 表示图执行结束，`error` 表示执行失败或取消。服务端随后尝试写入 SQLite，并发送带 `runId` 的终态事件。

| SSE 终态 | 含义 |
| --- | --- |
| `saved` | 执行成功，记录已写入历史。 |
| `failed`，`stage=execution` | 执行失败，失败记录已写入历史。 |
| `failed`，`stage=persistence` | 记录写入失败。服务端输出含运行 ID 和错误码的 JSON 日志，不记录任务、模型回复或密钥。 |

终态仅用于确认，历史中的事件仍以 `finish` 或 `error` 结束。前端收到 `finish` 后等待 `saved` 才提示成功。若提前断流，请先查看历史再决定是否重试，避免重复调用模型。

本地单用户版，无账号鉴权，不要直接暴露到公网。工作流支持 1–12 个节点，所有无上游的节点都会运行。每次只接受一个运行请求，最多同时执行 4 个节点。运行限时 180 秒，断开请求会取消执行。SQLite 在 `.data/devflow.sqlite` 明文保存草稿及运行记录，尚无断点恢复或自动清理。数据库、环境文件和构建产物均已忽略。

## 验证与构建

```sh
npm test
npm run build
npm start
```

`npm test` 包含 [API 集成测试](server/api.test.ts)。测试在本机随机端口发起 HTTP 请求，使用临时 SQLite 数据库和本地模拟模型，覆盖请求校验、并发拒绝、事件顺序、失败恢复和历史记录。无需启动开发服务或配置模型密钥。

构建后访问 [本地单服务版](http://127.0.0.1:4721/)。请先停止开发服务，避免端口冲突。

`npm run smoke` 需要先构建并释放 4721 端口，默认使用本机 Edge，可设置 `BROWSER_CHANNEL=chrome` 切换 Chrome。测试不会调用付费模型。

## 后续里程碑

- 支持只读仓库导入与引用文件行号的审查建议。
- 增加人工审批、运行检查点和失败节点重试。
- 在隔离工作区生成补丁并展示 Diff，经人工确认后再应用。
