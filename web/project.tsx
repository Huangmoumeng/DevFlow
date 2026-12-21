import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, Layers3, Sparkles, X } from "lucide-react";
import {
  buildProject,
  configureProject,
  projectModes,
  type ProjectMode,
} from "../shared/project";
import { modelRole, usesModel, type Flow } from "../shared/flow";
import type { Catalog } from "../shared/models";
import "./project.css";
import { BudgetSettings } from "./budget-settings";
import { costBudgetSchema, type ExecutionSettings } from "../shared/execution";

export function ProjectStart({
  flow,
  catalog,
  defaultMode,
  locked,
  hasFiles,
  apply,
}: {
  flow: Flow;
  catalog: Catalog;
  defaultMode: string;
  locked: boolean;
  hasFiles: boolean;
  apply: (flow: Flow, start: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, choose] = useState<ProjectMode>("standard");
  const [verify, setVerify] = useState(true);
  const [task, describe] = useState("");
  const [profile, pick] = useState("");
  const [settings, setSettings] = useState<ExecutionSettings>({});
  const invalidBudget = !costBudgetSchema
    .optional()
    .safeParse(settings.costBudget).success;
  const [error, report] = useState("");
  const preset = projectModes[mode];
  const [previews, setPreviews] = useState<Partial<Record<ProjectMode, Flow>>>(
    {},
  );
  const [choices, setChoices] = useState<
    Partial<Record<ProjectMode, Map<string, string>>>
  >({});
  const overrides = choices[mode] ?? new Map<string, string>();
  const preview = previews[mode];
  const project =
    preview && configureProject(preview, task, profile, overrides);
  const steps = project?.steps.filter(modelRole) ?? [];
  const paid = steps.filter((step) => usesModel(step, defaultMode)).length;
  const defaultName =
    defaultMode === "model" ? (catalog.defaultModel ?? "环境模型") : "本地演示";
  const projectName =
    catalog.models.find((m) => m.id === profile)?.name ?? defaultName;
  const options = (
    <>
      <option value="">{defaultName}</option>
      {catalog.models.map((m) => (
        <option value={m.id} key={m.id}>
          {m.name} · {m.model}
        </option>
      ))}
    </>
  );
  function selectStep(id: string, value: string) {
    const next = new Map(overrides);
    if (value === "inherit") next.delete(id);
    else next.set(id, value);
    setChoices({ ...choices, [mode]: next });
  }
  function switchMode(next: ProjectMode) {
    if (!previews[next])
      setPreviews({ ...previews, [next]: buildProject(next, "") });
    choose(next);
  }
  function open() {
    setSettings({});
    const active = new Set(flow.steps.filter(modelRole).map((s) => s.modelId));
    const current = active.size === 1 ? [...active][0] : undefined;
    pick(
      current && catalog.models.some((m) => m.id === current)
        ? current
        : catalog.models.length === 1 && defaultMode === "demo"
          ? catalog.models[0].id
          : "",
    );
    setPreviews({ [mode]: buildProject(mode, "") });
    setChoices({});
    describe(flow.task);
    report("");
    dialog.current?.showModal();
    requestAnimationFrame(() =>
      dialog.current?.querySelector("textarea")?.select(),
    );
  }
  useEffect(() => {
    if (locked) dialog.current?.close();
  }, [locked]);
  function create(start: boolean) {
    if (!project?.task || locked || hasFiles || invalidBudget) return;
    try {
      dialog.current?.close();
      apply(
        {
          ...project,
          execution: {
            ...project.execution,
            ...settings,
            ...(mode === "files" && catalog.verificationAvailable && verify
              ? { verifyProject: true }
              : {}),
          },
        },
        start,
      );
    } catch {
      report("未能创建项目，请检查需求和模型配置。");
    }
  }
  return (
    <>
      <button
        className="project-start"
        disabled={locked || hasFiles}
        title={hasFiles ? "请先取消选择审查文件" : undefined}
        onClick={open}
      >
        <Sparkles />
        按需求创建全栈项目
        <ArrowRight />
      </button>
      <dialog className="project-dialog" ref={dialog} aria-label="创建全栈项目">
        <div className="project-title">
          <Layers3 size={20} />
          <h2>创建全栈项目</h2>
          <button
            aria-label="关闭项目设置"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        <label>
          你想做什么？
          <textarea
            autoFocus
            value={task}
            rows={4}
            placeholder="例如，开发多租户客服工单系统，支持抢单、留言、重开和超时提醒…"
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        <div className="project-modes" role="group" aria-label="项目模式">
          {(Object.keys(projectModes) as ProjectMode[]).map((key) => (
            <button
              key={key}
              aria-pressed={mode === key}
              aria-label={projectModes[key].label}
              onClick={() => switchMode(key)}
            >
              <strong>
                {projectModes[key].label}
                {key === mode && <Check />}
              </strong>
              <small>{projectModes[key].description}</small>
            </button>
          ))}
        </div>
        <label>
          项目模型
          <select
            aria-label="项目模型"
            value={profile}
            onChange={(e) => pick(e.target.value)}
          >
            {options}
          </select>
        </label>
        <details className="project-models" key={mode}>
          <summary>
            逐节点配置模型{" "}
            <span>
              {overrides.size
                ? `已单独设置 ${overrides.size} / ${steps.length}`
                : "全部跟随项目模型"}
            </span>
          </summary>
          <p>
            可为每一步选择已保存的模型。
            {mode !== "quick" && "人工审批无需模型。"}
            跨模型配置时，部分上游正文仅传摘要。
          </p>
          <div className="project-steps">
            {steps.map((step, i) => (
              <label key={step.id}>
                <span>
                  {i + 1}. {step.label}
                </span>
                <select
                  aria-label={step.label + " · 模型配置"}
                  value={overrides.get(step.id) ?? "inherit"}
                  onChange={(e) => selectStep(step.id, e.target.value)}
                >
                  <option value="inherit">跟随项目 · {projectName}</option>
                  {options}
                </select>
              </label>
            ))}
          </div>
          <button
            disabled={!overrides.size}
            onClick={() => setChoices({ ...choices, [mode]: undefined })}
          >
            全部恢复跟随
          </button>
        </details>
        <BudgetSettings
          value={{ ...project?.execution, ...settings }}
          change={(patch) => setSettings({ ...settings, ...patch })}
        />
        <p>
          单次上限为契约 {preset.contract.toLocaleString()}、前端{" "}
          {preset.development.toLocaleString()}、后端{" "}
          {preset.backend.toLocaleString()}、验收{" "}
          {preset.review.toLocaleString()} Token / 次。
          {preset.parts > 0 && <>每端最多拆 {preset.parts} 项。</>}{" "}
          {paid
            ? `有 ${paid} / ${steps.length} 个节点配置了真实模型，按实际调用计费。`
            : "本地演示不调用模型，可在「模型设置」添加模型。"}
        </p>
        <p>
          将替换当前画布，不自动覆盖已保存的草稿。 共享契约传给所有下游模型。
          {mode !== "quick" && "审批时可修订，确认后继续开发。"}
          {mode === "files"
            ? "导出 React + Express + SQLite 项目源码。演示模式生成固定待办示例。"
            : "交付包括方案和代码片段。"}
        </p>
        {mode === "files" &&
          (catalog.verificationAvailable ? (
            <label>
              <input
                type="checkbox"
                checked={verify}
                onChange={(e) => setVerify(e.target.checked)}
              />{" "}
              自动隔离验证 ·
              审批后执行生成代码，检查类型、构建、启动和首页。失败时只退回对应节点，返工会消耗模型额度。
            </label>
          ) : (
            <p>当前服务未启用隔离验证，仅预览与导出源码。</p>
          ))}
        {error && <p role="alert">{error}</p>}
        <div className="project-actions">
          <button
            disabled={!task.trim() || invalidBudget}
            onClick={() => create(false)}
          >
            生成画布并自定义
          </button>
          <button
            className="primary"
            disabled={!task.trim() || invalidBudget}
            onClick={() => create(true)}
          >
            {paid ? "创建并运行" : "创建并演示"}
            <ArrowRight />
          </button>
        </div>
      </dialog>
    </>
  );
}
