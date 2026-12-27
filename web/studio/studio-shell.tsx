import { lazy, Suspense, useEffect, useMemo, useState } from "react";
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
import { validateGraph } from "../../shared/flow";
import { getDraft, logout, getModels, saveDraft } from "../api";
import { useRepositorySelection } from "../repository";
import { useWorkflowEditor, signature } from "./use-workflow-editor";
import { useHistory } from "./use-history";
import { useStudioModels } from "./use-studio-models";
import { useRunSession, findWatchedRun } from "./use-run-session";
import type { RunRequest } from "./run-request";
import { WorkflowCanvas } from "./workflow-canvas";
import { StudioSidebar, type StudioTab } from "./sidebar";
import "@xyflow/react/dist/style.css";
import "../models.css";

const LazyRunPanel = lazy(() =>
  import("./run-panel").then(({ RunPanel }) => ({ default: RunPanel })),
);
const LazyHistoryDialog = lazy(() =>
  import("./history-dialog").then(({ HistoryDialog }) => ({
    default: HistoryDialog,
  })),
);
const LazyBenchmarkCenter = lazy(() =>
  import("../benchmark-center").then(({ BenchmarkCenter }) => ({
    default: BenchmarkCenter,
  })),
);
const LazyModelSettings = lazy(() =>
  import("../model-settings").then(({ ModelSettings }) => ({
    default: ModelSettings,
  })),
);
const LazyNodeMenu = lazy(() =>
  import("../node-menu").then(({ NodeMenu }) => ({ default: NodeMenu })),
);

function StudioWorkspace() {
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
          {(tab === "result" || busy || events.length > 0) && (
            <Suspense fallback={<p>正在加载运行结果…</p>}>
              <LazyRunPanel
                session={session}
                matchesCanvas={matchesCanvas}
                mode={mode}
                catalog={catalog}
                files={selection.files}
                locked={locked}
                run={run}
              />
            </Suspense>
          )}
        </StudioSidebar>
      </div>
      {settings && (
        <Suspense fallback={null}>
          <LazyModelSettings
            catalog={catalog}
            steps={flow.steps}
            target={flow.steps.find((s) => s.id === settings.nodeId)}
            close={models.close}
            onChange={(next, id) => models.update(next, editor.chooseModel, id)}
          />
        </Suspense>
      )}
      {menu && current && menu.id === current.id && !locked && (
        <Suspense fallback={null}>
          <LazyNodeMenu
            point={menu}
            node={current}
            flow={flow}
            close={editor.closeMenu}
            remove={editor.removeCurrent}
            apply={editor.replaceNode}
          />
        </Suspense>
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
      {pages.page && (
        <Suspense fallback={<p className="toast">正在加载运行历史…</p>}>
          <LazyHistoryDialog
            pages={pages}
            flow={flow}
            mode={mode}
            catalog={catalog}
            files={selection.files}
            locked={locked}
            run={run}
            perform={perform}
          />
        </Suspense>
      )}
      {benchmarkOpen && (
        <Suspense fallback={<p className="toast">正在加载评测中心…</p>}>
          <LazyBenchmarkCenter close={() => setBenchmarkOpen(false)} />
        </Suspense>
      )}
    </main>
  );
}

export function Studio() {
  return (
    <ReactFlowProvider>
      <Suspense fallback={<p className="auth-panel">正在加载工作台…</p>}>
        <StudioWorkspace />
      </Suspense>
    </ReactFlowProvider>
  );
}
