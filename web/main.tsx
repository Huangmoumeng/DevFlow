import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlowProvider } from "@xyflow/react";
import {
  CircleStop,
  Workflow,
  Play,
  Save,
  History,
  Loader,
  X,
  RotateCcw,
  Settings2,
  ChevronRight,
  BarChart3,
} from "lucide-react";
import { validateGraph } from "../shared/flow";
import { getDraft, logout, getModels, saveDraft } from "./api";
import { useRepositorySelection } from "./repository";
import { NodeMenu } from "./node-menu";
import { ModelSettings } from "./models";
import { BenchmarkCenter } from "./benchmark-center";
import { useWorkflowEditor, signature } from "./studio/use-workflow-editor";
import { useHistory } from "./studio/use-history";
import { useStudioModels } from "./studio/use-studio-models";
import { useRunSession, findWatchedRun } from "./studio/use-run-session";
import type { RunRequest } from "./studio/run-request";
// Preserve the cascade of the feature styles imported by these views.
import { RunPanel } from "./studio/run-panel";
import { WorkflowCanvas } from "./studio/workflow-canvas";
import { StudioSidebar, type StudioTab } from "./studio/sidebar";
import { HistoryDialog } from "./studio/history-dialog";
import "@xyflow/react/dist/style.css";
import "./style.css";
import "./models.css";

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
  const [tab, setTab] = useState<StudioTab>("config");

  const repository = useRepositorySelection();
  const { selection } = repository;
  const models = useStudioModels();
  const { mode, catalog, settings } = models;
  const pages = useHistory();
  const { paging } = pages;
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
  const { busy, subscription, events, snapshot } = session;
  const locked = busy || repository.reading || mode === "loading" || !!settings;
  const editor = useWorkflowEditor({
    locked,
    say,
    configure: () => setTab("config"),
    resetRun: session.reset,
  });
  const { flow, current, menu } = editor;
  const picker = models.pickerFor(locked, editor.chooseModel);
  const snapshotKey = useMemo(() => signature(snapshot), [snapshot]);
  const matchesCanvas = snapshotKey === editor.fingerprint;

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

  function run(request: RunRequest) {
    return perform(() => session.run(request));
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
            onClick={() => run({ project: flow })}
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
        <WorkflowCanvas
          editor={editor}
          picker={picker}
          busy={busy}
          progress={
            matchesCanvas && (busy || tab === "result") ? events : undefined
          }
          clearNotice={() => say("")}
        />
        <StudioSidebar
          tab={tab}
          setTab={setTab}
          editor={editor}
          picker={picker}
          repository={repository}
          openModels={() => models.open()}
          hasSubscription={!!subscription}
          resultFlow={busy || events.length ? snapshot : undefined}
          startProject={(project) => run({ project })}
          say={say}
        >
          <RunPanel
            session={session}
            matchesCanvas={matchesCanvas}
            mode={mode}
            catalog={catalog}
            files={selection.files}
            locked={locked}
            run={run}
          />
        </StudioSidebar>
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
      <HistoryDialog
        pages={pages}
        flow={flow}
        mode={mode}
        catalog={catalog}
        files={selection.files}
        locked={locked}
        run={run}
        perform={perform}
      />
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
