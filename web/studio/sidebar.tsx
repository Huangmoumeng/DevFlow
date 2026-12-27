import type { ReactNode } from "react";
import { ListChecks, SlidersHorizontal } from "lucide-react";
import { hasModelSteps, splitRole, type Flow } from "../../shared/flow";
import { RepositoryPicker, type useRepositorySelection } from "../repository";
import { BudgetSettings } from "../budget-settings";
import { ExecutionPanel } from "../execution-settings";
import { ProjectStart } from "../project";
import type { ModelPickerProps } from "../models";
import { modelUsage } from "./use-studio-models";
import type { useWorkflowEditor } from "./use-workflow-editor";
import { NodeSettings } from "./node-settings";

export type StudioTab = "config" | "result";
type SidebarProps = {
  tab: StudioTab;
  setTab: (tab: StudioTab) => void;
  editor: Pick<
    ReturnType<typeof useWorkflowEditor>,
    | "flow"
    | "current"
    | "edit"
    | "assignModel"
    | "removeCurrent"
    | "setTask"
    | "setContext"
    | "setExecution"
    | "load"
  >;
  picker: ModelPickerProps;
  openModels: () => void;
  repository: ReturnType<typeof useRepositorySelection>;
  hasSubscription: boolean;
  startProject: (flow: Flow) => void;
  say: (message: string) => void;
  resultFlow?: Flow;
  children: ReactNode;
};

export function StudioSidebar({
  tab,
  setTab,
  editor,
  picker,
  openModels,
  repository,
  hasSubscription,
  startProject,
  say,
  resultFlow,
  children,
}: SidebarProps) {
  const { flow } = editor;
  const { task, context, execution } = flow;
  const { locked, catalog, defaultMode: mode } = picker;
  const { selection } = repository;
  const displayed = tab === "result" && resultFlow ? resultFlow : flow;
  const { assigned, mixed } = modelUsage(displayed, mode);
  return (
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
              locked={locked || hasSubscription}
              hasFiles={!!selection.files.length}
              apply={(next, start) => {
                editor.load(
                  next,
                  start ? undefined : "已生成全栈画布，可继续修改节点",
                );
                if (start) startProject(next);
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
                selection.files.length ? 0 : assigned.filter(splitRole).length
              }
              value={execution}
              defaultMs={catalog.defaultCallMs}
              locked={locked}
              update={editor.setExecution}
            />
            <details className="shared-notes">
              <summary>共享上下文{context ? " · 已设置" : " · 可选"}</summary>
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
            <NodeSettings
              editor={editor}
              picker={picker}
              openModels={openModels}
              say={say}
            />
          </>
        ) : (
          children
        )}
      </div>
    </aside>
  );
}
