import {
  RepositoryPicker,
  CitationView,
  useRepositorySelection,
} from "./repository";
import { PatchButton } from "./patch";
import { NodeMenu } from "./node-menu";
import { sampleScript, toolNames } from "../shared/tools";
import { ApprovalPanel, Versions } from "./approval";
import { OutputSettings, RoundResults } from "./feedback";
import { Library, icons, dragType } from "./library";
import { nodePresets, type Role } from "../shared/templates";
import { ModelPicker, ModelSettings } from "./models";
import { NodeLimit, ResumeButton } from "./output-limit";
import { BudgetSettings } from "./budget-settings";
import { ExecutionPanel } from "./execution-settings";
import { ProjectStart } from "./project";
import { ProjectExport } from "./project-export";
import { BenchmarkCenter } from "./benchmark-center";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  useReactFlow,
  ReactFlowProvider,
  type NodeProps,
} from "@xyflow/react";
import {
  CircleX,
  CircleStop,
  Workflow,
  Play,
  Save,
  History,
  ListChecks,
  Check,
  Loader,
  X,
  Trash2,
  RotateCcw,
  SlidersHorizontal,
  Settings2,
  ArrowDown,
  ChevronRight,
  BarChart3,
} from "lucide-react";
import "@xyflow/react/dist/style.css";
import "./style.css";
import "./models.css";
import {
  connectionIssue,
  splitRole,
  rejected,
  canResume,
  modelRole,
  pendingApproval,
  declined,
  currentEvents,
  nodeStatus,
  hasModelSteps,
  usesModel,
  defaultModeChanged,
  validateGraph,
  type Flow,
  type RunEvent,
  type Run,
} from "../shared/flow";
import { getDraft, logout, getModels, saveDraft } from "./api";
import {
  useWorkflowEditor,
  fitOptions,
  signature,
  type CardNode,
} from "./studio/use-workflow-editor";
import { useHistory } from "./studio/use-history";
import { useStudioModels, modelUsage } from "./studio/use-studio-models";
import { useRunSession, findWatchedRun } from "./studio/use-run-session";

const statusLabels = {
  waiting: "等待",
  start: "执行中",
  done: "已完成",
  interrupted: "已中断",
  skipped: "未执行",
  paused: "待审批",
  declined: "已拒绝",
};

const names = {
  plan: "Planner",
  web: "Frontend",
  api: "Backend",
  review: "Reviewer",
  test: "Tester",
  docs: "Writer",
  static: "本地 JS/TS",
  custom: "Custom",
  condition: "条件分支",
  toolPlan: "工具请求",
  tool: "本地执行",
  approval: "人工确认",
};
function Card({ data }: NodeProps<CardNode>) {
  const { role, label } = data.step;
  const Icon = icons[role];
  return (
    <div
      aria-label={
        data.status ? label + " · " + statusLabels[data.status] : label
      }
      className={[
        "card",
        role === "condition" ? "gate" : "",
        modelRole(data.step) ? "with-model" : "",
        data.active ? "focus" : "",
        data.status,
      ].join(" ")}
    >
      {role !== "static" && <Handle type="target" position={Position.Top} />}
      <span className={"symbol " + role}>
        <Icon size={21} />
      </span>
      <div>
        <strong>{label}</strong>
        <small>
          {names[role]}
          {role === "condition" &&
            !data.status &&
            " · " +
              (data.step.maxRevisions
                ? "可退回 " + data.step.maxRevisions + " 次"
                : "只分流")}
          {data.status && " · " + statusLabels[data.status]}
        </small>
      </div>
      {data.status === "done" ? (
        <Check className="ok" size={17} />
      ) : data.status === "start" ? (
        <Loader className="spin" size={17} />
      ) : data.status === "interrupted" ? (
        <CircleX className="failure" size={17} />
      ) : (
        <span className="dot" />
      )}
      {modelRole(data.step) && data.picker && (
        <ModelPicker step={data.step} options={data.picker} compact />
      )}
      {role === "condition" ? (
        <>
          <div className="gate-ports">
            <span>通过</span>
            <span>未通过</span>
          </div>
          <Handle
            id="pass"
            type="source"
            position={Position.Bottom}
            style={{ left: "25%", borderColor: "#088365" }}
          />
          <Handle
            id="fail"
            type="source"
            position={Position.Bottom}
            style={{ left: "75%", borderColor: "#d67930" }}
          />
        </>
      ) : (
        <Handle type="source" position={Position.Bottom} />
      )}
    </div>
  );
}
const nodeTypes = { agent: Card };
function Usage({
  metrics: m,
  flow,
}: {
  metrics: NonNullable<Run["metrics"]>;
  flow: Flow;
}) {
  const truncated = m.nodes.filter((n) => n.truncated);
  const reasoning = m.nodes.reduce((n, v) => n + (v.reasoningTokens ?? 0), 0);
  const partial = m.nodes.some(
    (n) => n.requests && n.estimatedUsd === undefined,
  );
  return (
    <p className="usage-total">
      执行 {(m.durationMs / 1000).toFixed(1)} 秒 · {m.requests} 次请求 · 重试{" "}
      {m.retries} 次
      {m.measuredResponses > 0 && (
        <>
          {" "}
          <br />
          输入 {m.inputTokens.toLocaleString()} · 输出{" "}
          {m.outputTokens.toLocaleString()} Token
          {reasoning > 0 &&
            "（含已报告推理 " + reasoning.toLocaleString() + "）"}
        </>
      )}
      {m.requests > m.measuredResponses && " · 部分调用未报告用量"}
      {m.estimatedUsd !== undefined
        ? " · 估算 USD " +
          m.estimatedUsd.toFixed(6) +
          (partial ? "（仅含已计价节点）" : "")
        : m.measuredResponses > 0 && !flow.execution?.costBudget
          ? " · 未配置单价"
          : ""}
      {flow.execution?.costBudget && (
        <>
          <br />
          预算已用 ¥{(m.budgetCny ?? 0).toFixed(4)} / ¥
          {flow.execution.costBudget.limit}
          {m.nodes.some((n) => n.reservedCny) && "（含未结算预扣）"}
        </>
      )}
      {truncated.length > 0 && (
        <>
          <br />
          累计截断 {truncated.length} 次，自动重试{" "}
          {m.nodes.filter((n) => n.truncationRetry && n.requests).length} 次 ·{" "}
          {[
            ...new Set(
              truncated.map(
                (n) =>
                  flow.steps.find((s) => s.id === n.nodeId)?.label ?? n.nodeId,
              ),
            ),
          ].join("、")}
        </>
      )}
    </p>
  );
}
function AuthGate() {
  const [ready, setReady] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => {
        setAuthenticated(res.ok);
        setReady(true);
      })
      .catch(() => {
        setError("无法连接后端，请确认 API 已启动后刷新");
        setReady(true);
      });
  }, []);
  if (!ready)
    return (
      <main>
        <p className="auth-panel">正在检查登录状态…</p>
      </main>
    );
  if (!authenticated)
    return (
      <main>
        <form
          className="auth-panel"
          onSubmit={async (event) => {
            event.preventDefault();
            setError("");
            const response = await fetch("/api/auth/login", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ username, password }),
            });
            if (!response.ok) {
              const body = (await response.json().catch(() => null)) as {
                error?: string;
              } | null;
              setError(body?.error ?? "登录失败");
              return;
            }
            setAuthenticated(true);
          }}
        >
          <div className="brand">
            <Workflow size={21} />
          </div>
          <h1>DevFlow 登录</h1>
          <label>
            用户名
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
            />
          </label>
          <label>
            密码
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error && <p className="failure">{error}</p>}
          <button type="submit">登录</button>
        </form>
      </main>
    );
  return <Studio />;
}

function Studio() {
  const [notice, say] = useState("");
  const [benchmarkOpen, setBenchmarkOpen] = useState(false);
  const [tab, setTab] = useState<"config" | "result">("config");
  const { fitView, screenToFlowPosition } = useReactFlow();

  const repository = useRepositorySelection();
  const { selection } = repository;
  const models = useStudioModels();
  const { mode, catalog, settings } = models;
  const pages = useHistory();
  const { page: history, paging } = pages;
  const session = useRunSession({
    selection,
    mode,
    catalog,
    say,
    onStart() {
      pages.close();
      setTab("result");
    },
  });
  const { busy, subscription, events, snapshot, waiting, run } = session;
  const locked = busy || repository.reading || mode === "loading" || !!settings;
  const editor = useWorkflowEditor({
    locked,
    say,
    configure: () => setTab("config"),
    resetRun: session.reset,
  });
  const { flow, current, nodes, edges, menu, active, edit } = editor;
  const { task, context, execution } = flow;
  const picker = models.pickerFor(locked, editor.chooseModel);
  const displayed =
    tab === "result" && (busy || events.length) ? snapshot : flow;
  const { assigned, mixed } = modelUsage(displayed, mode);
  const snapshotKey = useMemo(() => signature(snapshot), [snapshot]);
  const matchesCanvas = snapshotKey === editor.fingerprint;
  const positions = new Map(nodes.map((n) => [n.id, n.position]));

  useEffect(() => {
    let disposed = false;
    async function initialize() {
      const [draft, catalog] = await Promise.all([getDraft(), getModels()]);
      if (disposed) return;
      models.setCatalog(catalog);
      editor.load(draft.flow);
      const watched = await findWatchedRun().finally(() => {
        if (!disposed) models.setMode(draft.mode);
      });
      if (!disposed && watched) await session.attach(watched);
    }
    initialize().catch((error) => {
      if (!disposed)
        say(
          error instanceof TypeError
            ? "无法连接后端，请确认 API 已启动后刷新"
            : error.message,
        );
    });
    return () => {
      disposed = true;
    };
  }, []);
  async function perform(action: () => Promise<void>) {
    say("");
    try {
      await action();
    } catch (e) {
      say((e as Error).message);
    }
  }

  function results(
    f: Flow,
    list: RunEvent[],
    running = false,
    runId = session.savedRunId,
    runMode = mode,
    metrics?: Run["metrics"],
  ) {
    return f.steps.map((step) => {
      const status = nodeStatus(list, step.id, running);
      const e = list.findLast((item) => item.id === step.id);
      const plan = list.findLast(
        (item) =>
          item.id === step.id &&
          item.round === e?.round &&
          item.split?.phase === "plan",
      )?.split;
      const parts = list.filter(
        (item) =>
          item.id === step.id &&
          item.round === e?.round &&
          item.split?.phase === "part",
      ).length;
      return (
        <details
          key={step.id}
          open={e?.type === "done" || !!plan || e?.type === "repair"}
        >
          <summary>
            {step.label}
            <small>
              {e?.type === "skip"
                ? "已跳过 · 未命中分支"
                : statusLabels[status]}
              {plan?.phase === "plan" &&
                " · 子任务 " + parts + "/" + plan.plan.tasks.length}
              {e?.type === "repair" &&
                running &&
                " · 正在修复格式（第 " + e.repair + " 次）"}
              {running &&
                f.execution?.verifyProject &&
                step.role === "condition" &&
                e?.type === "start" &&
                " · 正在隔离验证"}
              {running && e?.type === "verified" && " · 隔离检查结束，正在验收"}
            </small>
            {modelRole(step) && (
              <small className="result-model">
                {metrics?.nodes.findLast((n) => n.nodeId === step.id)?.model ??
                  (step.modelId
                    ? (catalog.models.find((p) => p.id === step.modelId)
                        ?.model ?? "配置已删除")
                    : runMode === "model"
                      ? "环境模型"
                      : "本地演示")}
              </small>
            )}
          </summary>
          {metrics?.nodes
            .filter((n) => n.nodeId === step.id && n.maxOutputTokens)
            .map((n, i) => (
              <small key={i}>
                第 {i + 1} 次调用 · {n.repair && "格式修复 " + n.repair + " · "}
                {n.splitStage === "plan"
                  ? "制定计划 · "
                  : n.partNumber
                    ? "子任务 " + n.partNumber + " · "
                    : ""}
                {n.outcome === "done"
                  ? "完成"
                  : n.truncated
                    ? "输出截断"
                    : "失败"}{" "}
                · {(n.durationMs / 1000).toFixed(1)} 秒 ·{" "}
                {n.usage && "输入 " + n.usage.input + " · "}
                {n.cachedInputTokens !== undefined &&
                  "缓存命中 " + n.cachedInputTokens + " · "}
                {n.usage ? "实际输出 " + n.usage.output : "用量未报告"} / 上限{" "}
                {n.maxOutputTokens} Token
                {n.reasoningTokens !== undefined &&
                  " · 其中推理 " + n.reasoningTokens}
                {n.thinkingDisabled && " · 已请求关闭思考"}
                {n.thinkingEffort && " · 思考强度 " + n.thinkingEffort}
                {n.truncationRetry &&
                  (n.requests ? " · 截断重试" : " · 重试未发送")}
                {n.budgetCny !== undefined &&
                  " · 预算占用 ¥" + n.budgetCny.toFixed(5)}
                {n.formatMode === "schema" && " · 已请求 JSON Schema"}
                {n.formatMode === "unsupported" &&
                  " · 接口不支持 Schema，已用提示词"}
                {n.formatMode === "prompt" && " · 提示词约束"}
                {n.formatIssue && " · " + n.formatIssue}
              </small>
            ))}
          {e?.receipt && (
            <p className="tool-audit">
              {toolNames[e.receipt.name]} · {Math.round(e.receipt.durationMs)}{" "}
              ms · {e.receipt.bytes} B · 请求 {e.receipt.callHash.slice(0, 10)}
            </p>
          )}
          <RoundResults
            flow={f}
            events={list.filter((item) => item.id === step.id)}
          />
          {e?.citations?.map((citation, i) => (
            <div className="finding" key={i}>
              <CitationView citation={citation} files={selection.files} />
              {runId && list.at(-1)?.type === "finish" && !declined(list) && (
                <PatchButton
                  runId={runId}
                  model={usesModel(step, runMode)}
                  node={step}
                  index={i}
                  citation={citation}
                  source={selection.files.find(
                    (file) =>
                      file.path === citation.path &&
                      file.digest === citation.digest,
                  )}
                />
              )}
            </div>
          ))}
        </details>
      );
    });
  }
  return (
    <main>
      <header>
        <div className="brand">
          <Workflow size={21} />
        </div>
        <b>DevFlow</b>
        <span className="sep" />
        <span className="crumb">LangGraph</span>
        <ChevronRight size={15} color="#9da4b4" />
        <strong className="title">多角色工作流编排器</strong>
        <div className="spacer" />
        <button
          className="model-trigger"
          aria-label="模型设置"
          title="模型设置"
          disabled={locked}
          onClick={() => models.open()}
        >
          <Settings2 />
          <span>模型设置</span>
        </button>
        <button disabled={locked || paging} onClick={() => perform(pages.open)}>
          <History />
          历史
        </button>
        <button onClick={() => setBenchmarkOpen(true)}>
          <BarChart3 />
          评测中心
        </button>
        <button
          onClick={async () => {
            try {
              await logout();
              location.reload();
            } catch {
              say("退出失败，请检查服务连接后重试");
            }
          }}
        >
          退出
        </button>
        <button
          disabled={locked}
          onClick={() =>
            perform(async () => {
              validateGraph(flow);
              await saveDraft(flow);
              say("工作流已保存");
            })
          }
        >
          <Save />
          保存
        </button>
        {busy && subscription ? (
          <button
            className="cancel"
            disabled={session.cancelling}
            onClick={() => perform(session.cancel)}
          >
            {session.cancelling ? <Loader className="spin" /> : <CircleStop />}
            {session.cancelling ? "正在取消" : "取消运行"}
          </button>
        ) : !busy && subscription ? (
          <button
            className="primary"
            disabled={locked}
            onClick={() => perform(() => session.reconnect(subscription.runId))}
          >
            <RotateCcw />
            重新连接
          </button>
        ) : (
          <button
            className="primary"
            disabled={locked}
            onClick={() => perform(() => run({ project: flow }))}
          >
            {busy ? <Loader className="spin" /> : <Play fill="currentColor" />}
            {busy
              ? "运行中"
              : selection.files.length
                ? "运行审查 (" + selection.files.length + ")"
                : "运行工作流"}
          </button>
        )}
      </header>
      <div className="workspace">
        <section>
          <Library
            flow={flow}
            locked={locked}
            add={editor.add}
            insert={editor.insert}
            replace={editor.load}
            arrange={editor.arrange}
          />
          <ReactFlow<CardNode>
            className={editor.overview ? "overview" : undefined}
            onMove={(_, viewport) => editor.setOverview(viewport.zoom < 0.75)}
            onDragOver={(event) => {
              if (locked || !event.dataTransfer.types.includes(dragType))
                return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }}
            onDrop={(event) => {
              const role = event.dataTransfer.getData(dragType);
              if (locked || !Object.hasOwn(nodePresets, role)) return;
              event.preventDefault();
              const { x, y } = screenToFlowPosition({
                x: event.clientX,
                y: event.clientY,
              });
              editor.add(role as Role, {
                x: x - 125,
                y:
                  y -
                  (role === "static" || role === "tool" || role === "approval"
                    ? 40
                    : 56),
              });
            }}
            nodes={nodes.map((n) => ({
              ...n,
              data: {
                ...n.data,
                picker,
                active: n.id === active,
                status:
                  matchesCanvas && (busy || tab === "result")
                    ? nodeStatus(events, n.id, busy)
                    : undefined,
              },
            }))}
            edges={edges.map((e) => {
              const source = positions.get(e.source),
                target = positions.get(e.target);
              // For a short parallel branch keep the descent in its column
              // and only turn towards the join just above the target.
              const long = source && target && target.y - source.y > 280;
              return {
                ...e,
                ...(long
                  ? {
                      type: "smoothstep",
                      pathOptions: {
                        stepPosition: 1,
                        offset: 24,
                        borderRadius: 12,
                      },
                    }
                  : {}),
                className: e.sourceHandle
                  ? "branch-" + e.sourceHandle
                  : undefined,
                animated: busy && matchesCanvas,
              };
            })}
            nodeTypes={nodeTypes}
            onNodesChange={editor.onNodesChange}
            onEdgesChange={editor.onEdgesChange}
            nodesDraggable={!locked}
            nodesConnectable={!locked}
            onBeforeDelete={async ({ nodes: removed }) =>
              removed.length < nodes.length
            }
            deleteKeyCode={locked || menu ? null : ["Backspace", "Delete"]}
            onNodeContextMenu={(e, n) => {
              e.preventDefault();
              editor.openMenu(n.id, e.clientX, e.clientY);
            }}
            onNodeDragStop={(_, n) => editor.focus(n.id)}
            onNodeClick={(_, n) =>
              busy ? editor.select(n.id) : editor.focus(n.id)
            }
            onNodeDoubleClick={(_, n) =>
              void fitView({
                nodes: [{ id: n.id }],
                maxZoom: 1.1,
                duration: 220,
              })
            }
            onConnectStart={() => say("")}
            onClickConnectStart={() => say("")}
            isValidConnection={(c) => !connectionIssue(edges, c)}
            onConnectEnd={editor.explainConnection}
            onClickConnectEnd={editor.explainConnection}
            onConnect={editor.connect}
            fitView
            fitViewOptions={fitOptions}
            minZoom={fitOptions.minZoom}
            maxZoom={1.6}
          >
            <Background gap={20} size={1.1} color="#cbd1df" />
            <Controls showInteractive={false} fitViewOptions={fitOptions} />
            {nodes.length > 10 && (
              <MiniMap<CardNode>
                pannable
                zoomable
                ariaLabel="画布导航"
                nodeColor={(n) =>
                  n.id === active
                    ? "#5146dc"
                    : n.data.step.role === "condition"
                      ? "#a38de5"
                      : "#b4c3e2"
                }
                nodeBorderRadius={9}
                maskColor="rgba(65,76,112,.14)"
                style={{ width: 142, height: 96 }}
              />
            )}
          </ReactFlow>
          <div className="hint">
            <ArrowDown size={14} />{" "}
            {nodes.length > 10
              ? nodes.length + " 个节点 · 双击聚焦 · 右键替换或删除"
              : "拖动圆点连线 · 右键节点替换或删除"}
          </div>
        </section>
        <aside>
          <div className="tabs">
            <button
              className={tab === "config" ? "selected" : ""}
              onClick={() => setTab("config")}
            >
              <SlidersHorizontal />
              配置
            </button>
            <button
              className={tab === "result" ? "selected" : ""}
              onClick={() => setTab("result")}
            >
              <ListChecks />
              运行结果
            </button>
          </div>
          <div className="panel">
            <div className="line">
              <h3>{tab === "config" ? "工作流需求" : "本次运行快照"}</h3>
              <span className="pill">
                {mode === "loading"
                  ? "连接中"
                  : mixed
                    ? "混合模式"
                    : assigned.length
                      ? "模型模式"
                      : "演示模式"}
              </span>
            </div>
            {tab === "config" ? (
              <>
                <ProjectStart
                  flow={flow}
                  catalog={catalog}
                  defaultMode={mode}
                  locked={locked || !!subscription}
                  hasFiles={!!selection.files.length}
                  apply={(next, start) => {
                    editor.load(
                      next,
                      start ? undefined : "已生成全栈画布，可继续修改节点",
                    );
                    if (start) void perform(() => run({ project: next }));
                  }}
                />
                <textarea
                  aria-label="工作流需求"
                  disabled={locked}
                  rows={4}
                  value={task}
                  onChange={(e) => editor.setTask(e.target.value)}
                />
                <p>
                  {!hasModelSteps(flow)
                    ? "仅执行本地操作，不调用模型。"
                    : assigned.length
                      ? assigned.length +
                        " 个节点会向模型发送需求、提示词、共享上下文及所选上游输出。反馈修改会额外调用模型。" +
                        (mixed ? "其余节点使用本地演示。" : "")
                      : selection.files.length
                        ? "本地规则检查，不会调用外部模型。"
                        : "本地固定样例，不会调用外部模型。"}
                </p>
                <BudgetSettings
                  value={execution ?? {}}
                  locked={locked}
                  change={(patch) =>
                    editor.setExecution((current) => ({ ...current, ...patch }))
                  }
                />
                <ExecutionPanel
                  eligible={
                    selection.files.length
                      ? 0
                      : assigned.filter(splitRole).length
                  }
                  value={execution}
                  defaultMs={catalog.defaultCallMs}
                  locked={locked}
                  update={editor.setExecution}
                />
                <details className="shared-notes">
                  <summary>
                    共享上下文{context ? " · 已设置" : " · 可选"}
                  </summary>
                  <textarea
                    aria-label="共享上下文"
                    rows={4}
                    disabled={locked}
                    placeholder="填写接口约定、业务规则或验收标准。请勿填写密钥。"
                    value={context ?? ""}
                    onChange={(e) => editor.setContext(e.target.value)}
                  />
                  <p>所有模型角色均可读取，随草稿和运行记录保存。</p>
                </details>
                <RepositoryPicker
                  selection={selection}
                  onChange={repository.onChange}
                  locked={locked}
                  report={say}
                  onReading={repository.onReading}
                />
                <hr />
                {current ? (
                  <>
                    <div className="line">
                      <h3>节点设置</h3>
                      <button
                        disabled={locked || nodes.length === 1}
                        title="删除节点"
                        aria-label="删除节点"
                        onClick={editor.removeCurrent}
                      >
                        <Trash2 />
                      </button>
                    </div>
                    <label>
                      节点名称
                      <input
                        disabled={locked}
                        value={current.label}
                        onChange={(e) => edit({ label: e.target.value })}
                      />
                    </label>
                    {current.role === "toolPlan" && (
                      <>
                        <label className="tool-mode">
                          请求来源
                          <select
                            disabled={locked}
                            value={
                              current.script !== undefined ? "manual" : "agent"
                            }
                            onChange={(e) =>
                              edit({
                                script:
                                  e.target.value === "manual"
                                    ? sampleScript
                                    : undefined,
                                modelId: undefined,
                                maxOutputTokens: undefined,
                              })
                            }
                          >
                            <option value="agent">
                              模型选择工具 / 本地演示
                            </option>
                            <option value="manual">手写 JavaScript</option>
                          </select>
                        </label>
                        <p>
                          连接「工具请求 → 人工审批 →
                          执行工具」。模型需支持函数调用，可选择文本统计、JSON
                          校验或同步脚本。未配置时使用示例脚本。
                        </p>
                      </>
                    )}
                    {current.role === "tool" ? (
                      <p>
                        仅接受已审批的工具请求。脚本在独立的 QuickJS
                        环境运行，不能访问文件、终端或网络，结果会传给下游。
                      </p>
                    ) : current.role === "toolPlan" &&
                      current.script !== undefined ? (
                      <label>
                        沙箱脚本
                        <textarea
                          className="script-editor"
                          disabled={locked}
                          spellCheck={false}
                          maxLength={8000}
                          rows={9}
                          value={current.script}
                          onChange={(e) => edit({ script: e.target.value })}
                        />
                        <p>
                          使用 input.task、input.context 和 input.upstream。用
                          return 返回 JSON 可表示的值。执行上限 250 ms，输出限 8
                          KiB。
                        </p>
                      </label>
                    ) : current.role === "approval" ? (
                      <>
                        <label>
                          审批说明
                          <textarea
                            rows={4}
                            disabled={locked}
                            value={current.prompt}
                            onChange={(e) => edit({ prompt: e.target.value })}
                          />
                        </label>
                        <p>
                          执行到这里会保存并暂停。通过后沿原记录继续，拒绝则结束本次运行。此节点不调用模型。
                        </p>
                      </>
                    ) : current.role === "static" ? (
                      <p>
                        只读解析所选 JS/TS 文件，最多列出 8
                        条带行号的候选。将下方圆点连接到审查节点，让模型核实、解释并补充。演示模式只展示本地规则结果。
                      </p>
                    ) : (
                      <>
                        <div className="model-field">
                          <div className="line">
                            <span>节点模型</span>
                            <button
                              disabled={locked}
                              onClick={() => models.open()}
                            >
                              管理模型
                            </button>
                          </div>
                          <ModelPicker step={current} options={picker} />
                          {flow.steps.some(
                            (s) =>
                              modelRole(s) && s.modelId !== current.modelId,
                          ) && (
                            <button
                              className="apply-model"
                              disabled={locked}
                              onClick={() => {
                                editor.assignModel(current.modelId);
                                say(
                                  "已应用到全部角色节点。点击保存可保留选择。",
                                );
                              }}
                            >
                              应用到全部角色节点
                            </button>
                          )}
                        </div>
                        <NodeLimit
                          step={current}
                          catalog={catalog}
                          locked={locked}
                          change={(maxOutputTokens) =>
                            edit({ maxOutputTokens })
                          }
                        />
                        <label>
                          角色提示词
                          <textarea
                            rows={5}
                            disabled={locked}
                            value={current.prompt}
                            onChange={(e) => edit({ prompt: e.target.value })}
                          />
                        </label>
                        {current.role !== "toolPlan" && (
                          <OutputSettings
                            step={current}
                            flow={flow}
                            locked={locked}
                            update={edit}
                          />
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <p>在画布中选择一个节点进行配置。</p>
                )}
              </>
            ) : events.length || busy || subscription ? (
              <>
                {subscription && (
                  <p role="status" className="connection">
                    {session.cancelling
                      ? "已请求取消，等待服务确认"
                      : session.reconnecting
                        ? "连接中断，正在补回进度…"
                        : busy
                          ? "运行中 · 关闭页面后任务仍会继续"
                          : "连接已断开，任务可能仍在运行"}
                  </p>
                )}
                {(session.resumed !== null || !matchesCanvas) && (
                  <p className="resume-context">
                    {session.resumed !== null
                      ? "按历史快照续跑 · 复用 " + session.resumed + " 个节点"
                      : "本次运行需求"}
                    <br />
                    {snapshot.task}
                    {!matchesCanvas && (
                      <>
                        <br />
                        当前画布与快照不同，进度仅在此处显示。
                      </>
                    )}
                  </p>
                )}
                {rejected(events) && (
                  <p className="verdict fail">
                    存在未通过的验收，请查看分支结果。
                  </p>
                )}
                {events.some((e) => e.textFallback) && (
                  <p className="verdict">
                    有节点已降级为文本，请核对原文及下游结论。
                  </p>
                )}
                {waiting && (
                  <ApprovalPanel
                    key={waiting.id + waiting.checkpoint!.attempt}
                    run={waiting}
                    locked={locked}
                    submit={(decision) =>
                      perform(() => run({ prior: waiting, decision }))
                    }
                  />
                )}
                {declined(events) && (
                  <p className="verdict fail">审批已拒绝，后续任务未执行。</p>
                )}
                {session.lastMetrics && (
                  <Usage metrics={session.lastMetrics} flow={snapshot} />
                )}
                {session.savedRunId && !busy && (
                  <ProjectExport
                    flow={snapshot}
                    events={events}
                    runId={session.savedRunId}
                  />
                )}
                {results(
                  snapshot,
                  events,
                  busy,
                  session.savedRunId,
                  mode,
                  session.lastMetrics,
                )}
                {!busy && events.at(-1)?.type === "error" && (
                  <p>
                    {events.at(-1)?.text}
                    {events.at(-1)?.code !== "truncated" &&
                      "。可在「历史」中查看续跑选项。"}
                  </p>
                )}
              </>
            ) : (
              <p>点击「运行工作流」查看各个节点的输出。</p>
            )}
          </div>
        </aside>
      </div>
      {settings && (
        <ModelSettings
          catalog={catalog}
          steps={flow.steps}
          target={flow.steps.find((s) => s.id === settings.nodeId)}
          close={models.close}
          onChange={(next, id) => models.update(next, editor.chooseModel, id)}
        />
      )}
      {menu && current && menu.id === current.id && !locked && (
        <NodeMenu
          point={menu}
          node={current}
          flow={flow}
          close={editor.closeMenu}
          remove={editor.removeCurrent}
          apply={editor.replaceNode}
        />
      )}
      {notice && editor.canUndo(notice) ? (
        <div className="toast edit-toast">
          {notice}
          <button onClick={editor.restore}>撤销</button>
          <button aria-label="关闭提示" onClick={() => say("")}>
            <X />
          </button>
        </div>
      ) : (
        notice && (
          <button className="toast" onClick={() => say("")}>
            {notice}
            <X />
          </button>
        )
      )}
      {history && (
        <div className="mask" onClick={pages.close}>
          <article
            key={history.cursors.length}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="line">
              <h3>运行历史 · 第 {history.cursors.length + 1} 页</h3>
              <button onClick={pages.close}>
                <X />
                关闭
              </button>
            </div>
            {!history.runs.length && <p>还没有运行记录。</p>}
            {history.runs.map((r) => (
              <details key={r.id}>
                <summary>
                  {r.flow.task}
                  {rejected(r.events) && (
                    <span className="pill">验收未通过</span>
                  )}
                  {canResume(r) && <span className="pill">可续跑</span>}
                  {pendingApproval(r) && <span className="pill">待审批</span>}
                  {declined(r.events) && <span className="pill">已拒绝</span>}
                  <small>
                    {new Date(r.created).toLocaleString()} · {r.mode}
                  </small>
                </summary>
                {r.events.at(-1)?.type === "error" && (
                  <p>{r.events.at(-1)?.text}</p>
                )}
                {pendingApproval(r) && (
                  <ApprovalPanel
                    run={r}
                    locked={locked || paging}
                    submit={(decision) =>
                      perform(() => run({ prior: r, decision }))
                    }
                  />
                )}
                <Versions
                  run={r}
                  locked={locked || paging}
                  fork={(seq) => perform(() => run({ prior: r, forkAt: seq }))}
                />
                {canResume(r) && (
                  <div className="resume-context">
                    <p>
                      按原工作流继续，复用{" "}
                      {
                        new Set(
                          r.events
                            .filter((e) => e.type === "done")
                            .map((e) => e.id),
                        ).size
                      }{" "}
                      / {r.flow.steps.length}{" "}
                      个节点的已保存结果。当前画布保持不变。
                    </p>
                    {r.checkpoint?.files && (
                      <p>
                        需勾选原版本文件 ·{" "}
                        {r.checkpoint.files.map((f) => f.path).join("、")}
                      </p>
                    )}
                    {defaultModeChanged(r, mode) ? (
                      <p>请先恢复原运行模式。</p>
                    ) : (
                      <ResumeButton
                        key={r.id + "-" + r.checkpoint?.attempt}
                        run={r}
                        catalog={catalog}
                        canvas={flow}
                        locked={locked || paging}
                        submit={(override) =>
                          perform(() =>
                            run({ prior: r, outputOverride: override }),
                          )
                        }
                      />
                    )}
                  </div>
                )}
                {r.checkpoint && r.checkpoint.attempt > 1 && (
                  <p>第 {r.checkpoint.attempt} 次执行 · 指标包含历次尝试</p>
                )}
                {r.metrics && <Usage metrics={r.metrics} flow={r.flow} />}
                <ProjectExport flow={r.flow} events={r.events} runId={r.id} />
                {results(
                  r.flow,
                  currentEvents(r.events),
                  false,
                  r.id,
                  r.defaultMode ?? r.mode,
                  r.metrics,
                )}
              </details>
            ))}
            {(history.cursors.length > 0 || history.next) && (
              <div className="line pagination">
                <button
                  disabled={paging || !history.cursors.length}
                  onClick={() => perform(pages.previous)}
                >
                  上一页
                </button>
                <button
                  disabled={paging || !history.next}
                  onClick={() => perform(pages.next)}
                >
                  下一页
                </button>
              </div>
            )}
          </article>
        </div>
      )}
      {benchmarkOpen && (
        <BenchmarkCenter close={() => setBenchmarkOpen(false)} />
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <ReactFlowProvider>
    <AuthGate />
  </ReactFlowProvider>,
);
