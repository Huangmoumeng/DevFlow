import { RepositoryPicker, CitationView, emptySelection } from "./repository";
import { PatchButton } from "./patch";
import { NodeMenu } from "./node-menu";
import { deleteStep } from "../shared/replace";
import { layoutFlow } from "../shared/layout";
import { sampleScript, toolNames } from "../shared/tools";
import { ApprovalPanel, Versions } from "./approval";
import { OutputSettings, RoundResults } from "./feedback";
import { Library, icons, dragType } from "./library";
import {
  createStep,
  insertTemplate,
  nodePresets,
  type Role,
} from "../shared/templates";
import { ModelPicker, ModelSettings, type ModelPickerProps } from "./models";
import { NodeLimit, ResumeButton } from "./output-limit";
import { BudgetSettings } from "./budget-settings";
import { ExecutionPanel } from "./execution-settings";
import { ProjectStart } from "./project";
import { ProjectExport } from "./project-export";
import { BenchmarkCenter } from "./benchmark-center";
import type { Catalog } from "../shared/models";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  ReactFlowProvider,
  type Node,
  type NodeProps,
  type OnConnectEnd,
  type Edge,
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
  persistedProgress,
  splitRole,
  reusable,
  rejected,
  canResume,
  modelRole,
  pendingApproval,
  declined,
  type Approval,
  type OutputOverride,
  attemptStart,
  currentEvents,
  nodeStatus,
  example,
  hasModelSteps,
  usesModel,
  defaultModeChanged,
  validateGraph,
  type Flow,
  type Step,
  type RunEvent,
  type Run,
  type Subscription,
} from "../shared/flow";
import {
  getDraft,
  logout,
  getModels,
  getHistory,
  saveDraft,
  runFlow,
  resumeFlow,
  forkFlow,
  getRun,
  watchRun,
  cancelRun,
  type StreamHooks,
} from "./api";

const watchKey = "devflow.watch";
function rememberWatch(id?: string) {
  try {
    if (id) sessionStorage.setItem(watchKey, id);
    else sessionStorage.removeItem(watchKey);
  } catch {
    // Browser storage is optional. Active runs can be discovered on refresh.
  }
}

const statusLabels = {
  waiting: "等待",
  start: "执行中",
  done: "已完成",
  interrupted: "已中断",
  skipped: "未执行",
  paused: "待审批",
  declined: "已拒绝",
};
type HistoryPage = Awaited<ReturnType<typeof getHistory>> & {
  cursors: string[];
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
type CardNode = Node<
  {
    step: Step;
    status?: ReturnType<typeof nodeStatus>;
    active?: boolean;
    picker?: ModelPickerProps;
  },
  "agent"
>;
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
const fitOptions = {
  padding: { top: 78, bottom: 55, x: 34 },
  minZoom: 0.025,
  maxZoom: 1.1,
};
const asNodes = (f: Flow): CardNode[] =>
  f.steps.map((step) => ({
    id: step.id,
    position: step.position,
    type: "agent",
    data: { step },
  }));
const asEdges = (f: Flow): Edge[] =>
  f.links.map(({ source, target, branch }) => ({
    source,
    target,
    sourceHandle: branch,
    id: source + "-" + target,
  }));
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
  const [nodes, setNodes, onNodesChange] = useNodesState(asNodes(example));
  const [edges, setEdges, onEdgesChange] = useEdgesState(asEdges(example));
  const [selection, setSelection] = useState(emptySelection);
  const [reading, setReading] = useState(false);
  const [task, setTask] = useState(example.task);
  const [context, setContext] = useState("");
  const [execution, setExecution] = useState<Flow["execution"]>();
  const [active, select] = useState("n1");
  const [overview, setOverview] = useState(false);
  const [mode, setMode] = useState("loading");
  const [catalog, setCatalog] = useState<Catalog>({ models: [] });
  const [settings, setSettings] = useState<{ nodeId?: string }>();
  const [busy, setBusy] = useState(false);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [waiting, setWaiting] = useState<Run | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [snapshot, setSnapshot] = useState(example);
  const [savedRunId, setSavedRunId] = useState<string>();
  const [lastMetrics, setLastMetrics] = useState<Run["metrics"]>();
  const [resumed, setResumed] = useState<number | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [notice, say] = useState("");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const [undo, setUndo] = useState<{
    flow: Flow;
    id: string;
    message: string;
    after: string;
  }>();
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [benchmarkOpen, setBenchmarkOpen] = useState(false);
  const [paging, setPaging] = useState(false);
  const [tab, setTab] = useState<"config" | "result">("config");
  const { fitView, screenToFlowPosition } = useReactFlow();
  const current = nodes.find((n) => n.id === active)?.data.step;
  const flow: Flow = {
    task,
    context: context || undefined,
    execution,
    steps: nodes.map((n) => ({ ...n.data.step, position: n.position })),
    links: edges.map(({ source, target, sourceHandle }) => ({
      source,
      target,
      branch:
        sourceHandle === "pass" || sourceHandle === "fail"
          ? sourceHandle
          : undefined,
    })),
  };
  const locked = busy || reading || mode === "loading" || !!settings;
  const displayed =
    tab === "result" && (busy || events.length) ? snapshot : flow;
  const assigned = displayed.steps.filter((s) => usesModel(s, mode));
  const mixed =
    !!assigned.length &&
    displayed.steps.some((s) => modelRole(s) && !usesModel(s, mode));
  const picker: ModelPickerProps = {
    catalog,
    defaultMode: mode,
    locked,
    choose: (id, modelId) => {
      select(id);
      setTab("config");
      assignModel(modelId, id);
    },
    add: (nodeId) => setSettings({ nodeId }),
  };
  function assignModel(modelId?: string, id?: string) {
    setNodes((ns) =>
      ns.map((n) =>
        !modelRole(n.data.step) || (id && n.id !== id)
          ? n
          : { ...n, data: { step: { ...n.data.step, modelId } } },
      ),
    );
  }
  const fit = () => setTimeout(() => void fitView(fitOptions), 60);
  function load(f: Flow) {
    say("");
    setWaiting(null);
    setSavedRunId(undefined);
    setResumed(null);
    setNodes(asNodes(f));
    setEdges(asEdges(f));
    setTask(f.task);
    setContext(f.context ?? "");
    setExecution(f.execution);
    select(f.steps[0].id);
    setEvents([]);
    setTab("config");
    fit();
  }
  useEffect(() => {
    Promise.all([getDraft(), getModels()])
      .then(async ([data, models]) => {
        setCatalog(models);
        load(data.flow);
        let task: Run | null;
        try {
          task = await getRun();
          if (!task) {
            let previous: string | null = null;
            try {
              previous = sessionStorage.getItem(watchKey);
            } catch {
              /* optional */
            }
            if (previous) task = await getRun(previous);
          }
        } finally {
          setMode(data.mode);
        }
        if (task) return attach(task);
      })
      .catch((e) =>
        say(
          e instanceof TypeError
            ? "无法连接后端，请确认 API 已启动后刷新"
            : e.message,
        ),
      );
  }, []);
  const explainConnection: OnConnectEnd = (
    _,
    { fromHandle, toHandle, isValid },
  ) => {
    if (
      isValid ||
      !fromHandle ||
      !toHandle ||
      fromHandle.type === toHandle.type
    )
      return;
    const [source, target] =
      fromHandle.type === "source"
        ? [fromHandle, toHandle]
        : [toHandle, fromHandle];
    const issue = connectionIssue(edges, {
      source: source.nodeId,
      target: target.nodeId,
    });
    if (issue) say(issue);
  };
  function edit(fields: Partial<Step>) {
    setNodes((ns) =>
      ns.map((n) =>
        n.id !== active
          ? n
          : { ...n, data: { step: { ...n.data.step, ...fields } } },
      ),
    );
  }
  function signature(f: Flow) {
    // Server validation and the canvas may serialize the same fields in different orders.
    return JSON.stringify(f, (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    );
  }
  function changeCanvas(next: Flow, id: string, message: string) {
    setUndo({ flow, id: active, message, after: signature(next) });
    setMenu(undefined);
    setNodes(asNodes(next));
    setEdges(asEdges(next));
    select(id);
    setTab("config");
    say(message);
    fit();
  }
  function removeCurrent() {
    if (locked || nodes.length <= 1) return;
    const next = deleteStep(flow, active);
    changeCanvas(next, next.steps[0].id, "已删除节点和相关连线");
  }
  function arrange() {
    const next = layoutFlow(flow);
    if (signature(next) === signature(flow)) return fit();
    changeCanvas(next, active, "已按依赖关系重新布局");
  }
  function insert(block: Flow) {
    const next = insertTemplate(flow, block);
    setNodes(asNodes(next));
    setEdges(asEdges(next));
    select(next.steps[flow.steps.length].id);
    setTab("config");
    say(
      "已插入 " +
        block.steps.length +
        " 个节点，内部连线已保留。可自行连接到原流程。",
    );
    fit();
  }
  function add(role: Role, drop?: Step["position"]) {
    if (locked) return;
    const local = role === "static";
    if (local && flow.steps.some((s) => s.role === "static"))
      return say("画布已有静态检查节点");
    const target =
      flow.steps.find((s) => s.role === "review") ?? current ?? flow.steps[0];
    const position = local
      ? {
          x: Math.max(...nodes.map((n) => n.position.x)) + 310,
          y: target.position.y - 175,
        }
      : {
          x: 180,
          y: Math.max(0, ...nodes.map((n) => n.position.y)) + 185,
        };
    const step = createStep(role, drop ?? position);
    const { id } = step;
    setNodes((ns) => [...ns, ...asNodes({ steps: [step], links: [], task })]);
    if (local) {
      setEdges((es) =>
        addEdge(
          { source: id, target: target.id, id: id + "-" + target.id },
          es,
        ),
      );
      say("静态检查已连接到「" + target.label + "」");
    }
    select(id);
    setTab("config");
    if (!drop) fit();
  }
  async function perform(action: () => Promise<void>) {
    say("");
    try {
      await action();
    } catch (e) {
      say((e as Error).message);
    }
  }
  async function showPage(cursors: string[]) {
    setPaging(true);
    try {
      const page = await getHistory(cursors.at(-1));
      setHistory((current) =>
        current === history ? { ...page, cursors } : current,
      );
    } finally {
      setPaging(false);
    }
  }
  async function run(
    prior?: Run,
    decision?: Approval,
    forkAt?: number,
    outputOverride?: OutputOverride,
    project?: Flow,
  ) {
    const target = prior?.flow ?? project ?? flow;
    validateGraph(target);
    if (prior && decision?.choice === "reject") {
      return observe(
        target,
        prior.events.filter(persistedProgress),
        true,
        (emit, hooks) =>
          resumeFlow(
            prior.id,
            prior.checkpoint!.attempt,
            emit,
            undefined,
            hooks,
            prior.checkpoint!.index!.revision,
            { ...decision, nodeId: pendingApproval(prior)!.id },
          ),
      );
    }
    const selected =
      forkAt && prior?.checkpoint?.index?.sourceHash && !prior.checkpoint.files
        ? selection.files
        : prior
          ? (prior.checkpoint?.files ?? []).map(({ path, digest }) => {
              const file = selection.files.find(
                (f) => f.path === path && f.digest === digest,
              );
              if (!file) throw Error("请先在配置中重新勾选原版本文件 " + path);
              return file;
            })
          : selection.files;
    const files = selected.map(({ path, text }) => ({ path, text }));
    if (!files.length && target.steps.some((s) => s.role === "static"))
      throw Error("静态检查需要先选择审查文件");
    const destinations = target.steps
      .filter((step) => usesModel(step, mode))
      .map((step) => {
        if (!step.modelId) return catalog.defaultModel ?? "环境模型";
        const profile = catalog.models.find((p) => p.id === step.modelId);
        if (!profile) {
          if (prior && reusable(target, step.id, prior.events))
            return "已完成节点（复用）";
          throw Error("「" + step.label + "」的模型已删除，请重新选择");
        }
        return (
          profile.name +
          " · " +
          profile.model +
          " · " +
          new URL(profile.baseUrl).host
        );
      });
    const review = files.length
      ? { files, allowModel: destinations.length > 0 }
      : undefined;
    if (
      review?.allowModel &&
      !confirm(
        "本次运行的普通审查角色会向模型发送以下文件全文。结构化节点和条件节点只接收任务、上下文和上游数据，可能包含代码片段。静态检查在本地运行。模型输出将保存到本地历史。请确认有权分享并已检查敏感信息。\n\n" +
          [...new Set(destinations)].join("\n") +
          "\n\n" +
          files.map((f) => f.path).join("\n"),
      )
    )
      return;
    if (prior && forkAt) {
      return observe(target, [], false, (emit, hooks) =>
        forkFlow(
          prior.id,
          prior.checkpoint!.index!.revision,
          forkAt,
          emit,
          review,
          hooks,
        ),
      );
    }
    const reused = prior?.events.filter(persistedProgress) ?? [];
    return observe(target, reused, prior !== undefined, (emit, hooks) =>
      prior
        ? resumeFlow(
            prior.id,
            prior.checkpoint!.attempt,
            emit,
            review,
            hooks,
            prior.checkpoint!.index?.revision,
            decision
              ? { ...decision, nodeId: pendingApproval(prior)!.id }
              : undefined,
            outputOverride,
          )
        : runFlow(target, emit, review, hooks),
    );
  }
  async function reconnect(id: string) {
    setBusy(true);
    try {
      const task = await getRun(id);
      if (task) await attach(task);
    } finally {
      setBusy(false);
    }
  }
  function attach(task: Run) {
    const attempt = task.checkpoint?.attempt ?? 1;
    // Seed earlier committed nodes and subtask details. GET replays this attempt.
    const reused = task.events
      .slice(0, attemptStart(task.events, attempt))
      .filter(persistedProgress);
    const sub = { runId: task.id, attempt };
    setSubscription(sub);
    return observe(task.flow, reused, attempt > 1, (emit, hooks) =>
      watchRun(sub, emit, hooks),
    );
  }
  async function observe(
    target: Flow,
    reused: RunEvent[],
    resume: boolean,
    connect: (emit: (e: RunEvent) => void, hooks: StreamHooks) => Promise<void>,
  ) {
    setHistory(null);
    setSavedRunId(undefined);
    setResumed(
      resume
        ? new Set(reused.filter((e) => e.type === "done").map((e) => e.id)).size
        : null,
    );
    setSnapshot(target);
    setLastMetrics(undefined);
    setBusy(true);
    setReconnecting(false);
    setCancelling(false);
    setTab("result");
    setEvents(reused);
    let failedReview = rejected(reused);
    let paused = false,
      denied = false;
    function emit(e: RunEvent) {
      if (e.type === "pause") paused = true;
      if (e.approval?.choice === "reject") denied = true;
      if (e.branch === "fail") failedReview = true;
      setEvents((prev) => [...prev, e]);
      if (e.type === "finish") say("执行已完成 · 正在保存运行记录");
    }
    let observedId: string | undefined;
    let executionFailed = false;
    try {
      await connect(emit, {
        onConnection(sub, retrying) {
          setWaiting(null);
          observedId = sub.runId;
          setSubscription(sub);
          setReconnecting(retrying);
          rememberWatch(sub.runId);
        },
        onTerminal(failureStage) {
          executionFailed = failureStage === "execution";
          setSubscription(null);
          if (!paused) rememberWatch();
        },
      });
      setSavedRunId(observedId);
      if (observedId && !paused) {
        const finished = await getRun(observedId).catch(() => null);
        setLastMetrics(finished?.metrics);
      }
      if (paused && observedId) {
        const saved = await getRun(observedId);
        setLastMetrics(saved?.metrics);
        if (saved && pendingApproval(saved)) {
          setWaiting(saved);
          say("已暂停并保存 · 可在历史中审批");
        } else say("该审批已更新，请查看历史");
        return;
      }
      say(
        denied
          ? "审批已拒绝 · 运行已结束"
          : failedReview
            ? "验收未通过 · 已执行未通过分支并保存"
            : resume
              ? "续跑完成 · 已更新原记录"
              : "运行完成 · 结果已存入历史",
      );
    } finally {
      // A persisted execution failure still incurred cost, possibly on
      // multiple parallel branches. Never show a stale record on save failure.
      if (executionFailed && observedId) {
        const failed = await getRun(observedId).catch(() => null);
        if (failed?.events.at(-1)?.type === "error")
          setLastMetrics(failed.metrics);
      }
      setBusy(false);
      setReconnecting(false);
      setCancelling(false);
    }
  }
  async function cancel() {
    if (!subscription) return;
    setCancelling(true);
    try {
      await cancelRun(subscription);
    } catch (error) {
      setCancelling(false);
      throw error;
    }
  }
  function results(
    f: Flow,
    list: RunEvent[],
    running = false,
    runId = savedRunId,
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
  const matchesCanvas = signature(snapshot) === signature(flow);
  const positions = new Map(nodes.map((n) => [n.id, n.position]));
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
          onClick={() => setSettings({})}
        >
          <Settings2 />
          <span>模型设置</span>
        </button>
        <button
          disabled={locked || paging}
          onClick={() => perform(() => showPage([]))}
        >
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
            disabled={cancelling}
            onClick={() => perform(cancel)}
          >
            {cancelling ? <Loader className="spin" /> : <CircleStop />}
            {cancelling ? "正在取消" : "取消运行"}
          </button>
        ) : !busy && subscription ? (
          <button
            className="primary"
            disabled={locked}
            onClick={() => perform(() => reconnect(subscription.runId))}
          >
            <RotateCcw />
            重新连接
          </button>
        ) : (
          <button
            className="primary"
            disabled={locked}
            onClick={() => perform(run)}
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
            add={add}
            insert={insert}
            replace={load}
            arrange={arrange}
          />
          <ReactFlow<CardNode>
            className={overview ? "overview" : undefined}
            onMove={(_, viewport) => setOverview(viewport.zoom < 0.75)}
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
              add(role as Role, {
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
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            nodesDraggable={!locked}
            nodesConnectable={!locked}
            onBeforeDelete={async ({ nodes: removed }) =>
              removed.length < nodes.length
            }
            deleteKeyCode={locked || menu ? null : ["Backspace", "Delete"]}
            onNodeContextMenu={(e, n) => {
              e.preventDefault();
              if (locked) return;
              select(n.id);
              setTab("config");
              setNodes((ns) =>
                ns.map((x) => ({ ...x, selected: x.id === n.id })),
              );
              setMenu({ id: n.id, x: e.clientX, y: e.clientY });
            }}
            onNodeDragStop={(_, n) => {
              select(n.id);
              setTab("config");
            }}
            onNodeClick={(_, n) => {
              select(n.id);
              if (!busy) setTab("config");
            }}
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
            onConnectEnd={explainConnection}
            onClickConnectEnd={explainConnection}
            onConnect={(c) =>
              setEdges((es) => (connectionIssue(es, c) ? es : addEdge(c, es)))
            }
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
                    load(next);
                    if (start) {
                      setUndo(undefined);
                      void perform(() =>
                        run(undefined, undefined, undefined, undefined, next),
                      );
                    } else {
                      const message = "已生成全栈画布，可继续修改节点";
                      setUndo({
                        flow,
                        id: active,
                        message,
                        after: signature(next),
                      });
                      say(message);
                    }
                  }}
                />
                <textarea
                  aria-label="工作流需求"
                  disabled={locked}
                  rows={4}
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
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
                    setExecution((current) => ({ ...current, ...patch }))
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
                  update={setExecution}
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
                    value={context}
                    onChange={(e) => setContext(e.target.value)}
                  />
                  <p>所有模型角色均可读取，随草稿和运行记录保存。</p>
                </details>
                <RepositoryPicker
                  selection={selection}
                  onChange={setSelection}
                  locked={locked}
                  report={say}
                  onReading={setReading}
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
                        onClick={removeCurrent}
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
                              onClick={() => setSettings({})}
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
                                assignModel(current.modelId);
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
                    {cancelling
                      ? "已请求取消，等待服务确认"
                      : reconnecting
                        ? "连接中断，正在补回进度…"
                        : busy
                          ? "运行中 · 关闭页面后任务仍会继续"
                          : "连接已断开，任务可能仍在运行"}
                  </p>
                )}
                {(resumed !== null || !matchesCanvas) && (
                  <p className="resume-context">
                    {resumed !== null
                      ? "按历史快照续跑 · 复用 " + resumed + " 个节点"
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
                    submit={(decision) => perform(() => run(waiting, decision))}
                  />
                )}
                {declined(events) && (
                  <p className="verdict fail">审批已拒绝，后续任务未执行。</p>
                )}
                {lastMetrics && <Usage metrics={lastMetrics} flow={snapshot} />}
                {savedRunId && !busy && (
                  <ProjectExport
                    flow={snapshot}
                    events={events}
                    runId={savedRunId}
                  />
                )}
                {results(snapshot, events, busy, savedRunId, mode, lastMetrics)}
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
          close={() => setSettings(undefined)}
          onChange={(next, id) => {
            setCatalog(next);
            if (id && settings.nodeId) {
              picker.choose(settings.nodeId, id);
              setSettings(undefined);
            }
          }}
        />
      )}
      {menu && current && menu.id === current.id && !locked && (
        <NodeMenu
          point={menu}
          node={current}
          flow={flow}
          close={() => setMenu(undefined)}
          remove={removeCurrent}
          apply={(next, id, name) =>
            changeCanvas(next, id, "已替换为「" + name + "」")
          }
        />
      )}
      {notice &&
      undo &&
      undo.message === notice &&
      undo.after === signature(flow) &&
      !locked ? (
        <div className="toast edit-toast">
          {notice}
          <button
            onClick={() => {
              load(undo.flow);
              select(undo.id);
              setUndo(undefined);
            }}
          >
            撤销
          </button>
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
        <div className="mask" onClick={() => setHistory(null)}>
          <article
            key={history.cursors.length}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="line">
              <h3>运行历史 · 第 {history.cursors.length + 1} 页</h3>
              <button onClick={() => setHistory(null)}>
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
                    submit={(decision) => perform(() => run(r, decision))}
                  />
                )}
                <Versions
                  run={r}
                  locked={locked || paging}
                  fork={(seq) => perform(() => run(r, undefined, seq))}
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
                          perform(() => run(r, undefined, undefined, override))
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
                  onClick={() =>
                    perform(() => showPage(history.cursors.slice(0, -1)))
                  }
                >
                  上一页
                </button>
                <button
                  disabled={paging || !history.next}
                  onClick={() =>
                    perform(() => showPage([...history.cursors, history.next!]))
                  }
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
