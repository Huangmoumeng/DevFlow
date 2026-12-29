import {
  currentEvents,
  declined,
  modelRole,
  nodeStatus,
  usesModel,
  type Flow,
  type Run,
  type RunEvent,
} from "../../shared/flow";
import type { Catalog } from "../../shared/models";
import { toolNames } from "../../shared/tools";
import { CitationView, type SelectedFile } from "../repository";
import { PatchButton } from "../patch";
import { ProjectExport } from "../project-export";
import { RoundResults } from "../round-results";
import { statusLabels } from "./status-labels";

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

type ResultProps = {
  flow: Flow;
  events: RunEvent[];
  metrics?: Run["metrics"];
  runId?: string;
  mode: string;
  catalog: Catalog;
  files: SelectedFile[];
  running?: boolean;
};

export function RunResults({
  flow,
  events,
  metrics,
  runId,
  mode,
  catalog,
  files,
  running = false,
}: ResultProps) {
  // Exports use the complete log. History can also contain starts and errors
  // from older attempts that must not determine the displayed node status.
  const list = running ? events : currentEvents(events);
  const canPatch = list.at(-1)?.type === "finish" && !declined(list);
  return (
    <>
      {metrics && <Usage metrics={metrics} flow={flow} />}
      {runId && !running && (
        <ProjectExport flow={flow} events={events} runId={runId} />
      )}
      {flow.steps.map((step) => {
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
            data-result-node={step.id}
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
                  flow.execution?.verifyProject &&
                  step.role === "condition" &&
                  e?.type === "start" &&
                  " · 正在隔离验证"}
                {running &&
                  e?.type === "verified" &&
                  " · 隔离检查结束，正在验收"}
              </small>
              {modelRole(step) && (
                <small className="result-model">
                  {metrics?.nodes.findLast((n) => n.nodeId === step.id)
                    ?.model ??
                    (step.modelId
                      ? (catalog.models.find((p) => p.id === step.modelId)
                          ?.model ?? "配置已删除")
                      : mode === "model"
                        ? "环境模型"
                        : "本地演示")}
                </small>
              )}
            </summary>
            <NodeUsage metrics={metrics} nodeId={step.id} />
            {e?.receipt && (
              <p className="tool-audit">
                {toolNames[e.receipt.name]} · {Math.round(e.receipt.durationMs)}{" "}
                ms · {e.receipt.bytes} B · 请求{" "}
                {e.receipt.callHash.slice(0, 10)}
              </p>
            )}
            <RoundResults
              flow={flow}
              events={list.filter((item) => item.id === step.id)}
            />
            {e?.citations?.map((citation, i) => (
              <div className="finding" key={i}>
                <CitationView citation={citation} files={files} />
                {runId && canPatch && (
                  <PatchButton
                    runId={runId}
                    model={usesModel(step, mode)}
                    node={step}
                    index={i}
                    citation={citation}
                    source={files.find(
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
      })}
    </>
  );
}

function NodeUsage({
  metrics,
  nodeId,
}: {
  metrics?: Run["metrics"];
  nodeId: string;
}) {
  return metrics?.nodes
    .filter((n) => n.nodeId === nodeId && n.maxOutputTokens)
    .map((n, i) => (
      <small key={i}>
        第 {i + 1} 次调用 · {n.repair && "格式修复 " + n.repair + " · "}
        {n.splitStage === "plan"
          ? "制定计划 · "
          : n.partNumber
            ? "子任务 " + n.partNumber + " · "
            : ""}
        {n.outcome === "done" ? "完成" : n.truncated ? "输出截断" : "失败"} ·{" "}
        {(n.durationMs / 1000).toFixed(1)} 秒 ·{" "}
        {n.usage && "输入 " + n.usage.input + " · "}
        {n.cachedInputTokens !== undefined &&
          "缓存命中 " + n.cachedInputTokens + " · "}
        {n.usage ? "实际输出 " + n.usage.output : "用量未报告"} / 上限{" "}
        {n.maxOutputTokens} Token
        {n.reasoningTokens !== undefined && " · 其中推理 " + n.reasoningTokens}
        {n.thinkingDisabled && " · 已请求关闭思考"}
        {n.thinkingEffort && " · 思考强度 " + n.thinkingEffort}
        {n.truncationRetry && (n.requests ? " · 截断重试" : " · 重试未发送")}
        {n.budgetCny !== undefined && " · 预算占用 ¥" + n.budgetCny.toFixed(5)}
        {n.formatMode === "schema" && " · 已请求 JSON Schema"}
        {n.formatMode === "unsupported" && " · 接口不支持 Schema，已用提示词"}
        {n.formatMode === "prompt" && " · 提示词约束"}
        {n.formatIssue && " · " + n.formatIssue}
      </small>
    ));
}
