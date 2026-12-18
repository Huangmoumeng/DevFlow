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

### 模型失败诊断

执行失败时，前端显示简短提示并停止后续依赖节点。SSE 的 `error` 事件和历史记录提供 `code`，可定位到节点时还包含 `nodeId`。服务端向标准错误输出一行 JSON，用 `runId` 和 `nodeId` 关联本次运行。多节点同时取消时可查看 `activeNodeIds`。诊断日志不包含密钥、提示词、模型输出或供应商错误正文。

| 错误码 | 处理建议 |
| --- | --- |
| `cancelled` | 客户端已断开，可在历史中查看取消前的进度。 |
| `timeout` | 检查网络、模型响应速度与超时设置。 |
| `unauthorized` | 模型返回 401，检查密钥是否与服务地址匹配。 |
| `rate_limited` | 模型返回 429，稍后重试或检查额度。 |
| `empty_response` | 模型没有返回候选结果或有效文本，检查接口兼容性和提示词。 |
| `truncated` | 模型达到输出长度上限。缩小任务范围后重试，截断文本不会传给下游。 |
| `invalid_timeout` | 修正 `OPENAI_TIMEOUT_MS` 后重启。 |
| `execution_failed` | 其他执行错误，检查模型设置和网络。 |

## 工程结构

- [web/main.tsx](web/main.tsx) 负责画布、侧栏和运行快照。
- [web/api.ts](web/api.ts) 处理 HTTP 请求和流式事件解析。
- [shared/flow.ts](shared/flow.ts) 定义数据结构、默认流程及无环校验。
- [server/engine.ts](server/engine.ts) 将每个节点注册为 LangGraph 任务，多父节点用汇合边等待全部输入。增加角色时可从这里接入新的执行函数。
- [server/index.ts](server/index.ts) 加载环境并启动本地服务。[server/app.ts](server/app.ts) 创建 Express 应用，每个实例独立管理 SQLite 连接和运行状态。
- [scripts/smoke.mjs](scripts/smoke.mjs) 用临时数据库和无头浏览器测试主流程。

## 接口与边界

开发时 Vite 在 127.0.0.1:5173 提供页面，将 `/api` 代理到配置的本机服务。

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

## 独立构建和启动

使用 Node.js 24，在项目根目录执行以下命令。构建工具和类型声明随生产依赖安装，启动时 Node 直接运行编译后的 JavaScript。

```sh
npm ci --omit=dev
npm run build
npm run test:dist
npm start
```

默认访问 [本地单服务版](http://127.0.0.1:4721/)。部署到另一台本机时，复制整个 `dist/`、`package.json` 和 `package-lock.json`，在目标目录执行 `npm ci --omit=dev` 和 `npm start`。已有构建产物时无需复制源代码。服务端入口为 `dist/server/index.js`，共享模块位于 `dist/shared/`，静态服务仅发布 `dist/web/`。

也可以从任意目录执行 `node /path/to/DevFlow/dist/server/index.js`。服务以项目根目录（`dist` 的父目录）定位 `.env`、默认数据目录和网页。环境变量优先于根目录的 `.env`。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 仅允许 `127.0.0.1`、`localhost`、`::1`，保持本地单用户边界。 |
| `PORT` | `4721` | 开发代理使用 1–65535 的固定端口。独立启动可设为 0 由系统分配，实际地址见启动日志。 |
| `DEVFLOW_DATA_DIR` | `.data` | 相对路径从项目根目录解析，也可指定绝对路径。请将数据库放在静态目录之外。 |
| `OPENAI_TIMEOUT_MS` | `60000` | 单个模型节点的调用时限，单位为毫秒，允许 1–180000。整次运行最多 180 秒。 |

## 验证

- `npm run test:dist` 在构建后用临时目录和随机端口验证跨目录启动、静态资源、API、数据库及运行历史。
- 开发测试先使用完整的 `npm ci` 安装依赖。`npm test` 包含 [API 集成测试](server/api.test.ts)，用本地假模型验证错误分类、日志脱敏、节点中止和恢复，无需真实密钥。
- `npm run build` 后运行 `npm run smoke`，用编译后的服务、临时数据库和随机端口验证浏览器流程。默认使用本机 Edge，可设置 `BROWSER_CHANNEL=chrome` 切换 Chrome。测试会主动触发一次写入失败，日志中的 `run.save_failed` 属于预期行为。

## 后续里程碑

- 支持只读仓库导入与引用文件行号的审查建议。
- 增加人工审批、运行检查点和失败节点重试。
- 在隔离工作区生成补丁并展示 Diff，经人工确认后再应用。
