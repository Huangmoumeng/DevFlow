import { planSchema, type Plan } from "../shared/execution.ts";
import type { RunEvent, Step } from "../shared/flow.ts";
import type { ModelMetrics, NodeMetric } from "../shared/metrics.ts";
import type { Agent } from "./engine.ts";
import type { AgentContext } from "./runtime.ts";
import { classifyFailure, ExecutionFailure } from "./failures.ts";

export type SplitContext =
  | { phase: "plan"; limit: number }
  | { phase: "part"; tasks: Plan["tasks"]; index: number; completed: string[] };

export function splitInstruction(split?: SplitContext) {
  if (!split) return "";
  if (split.phase === "plan")
    return (
      "\n当前只制定拆分计划，不输出代码。按当前角色和本轮需求划分不重叠、可单独验收的交付项，公共依赖排在前面。简单需求只列一项，复杂需求合并为最多" +
      split.limit +
      '项。只返回 JSON {"tasks":[{"title":"标题","scope":"目标、边界与验收条件"}]}。标题唯一且不超过80字，scope 不超过600字，不添加字段或外部操作。'
    );
  return (
    "\n当前只交付 context.split.tasks 数组的第 " +
    (split.index + 1) +
    " 项。其他项只作背景，沿用 completed 中已有的接口和组件，不重复生成。第一行用“摘要：”开头，在400字内写清交付、关键接口字段、异常处理和未覆盖项，供下游验收。换行后给出该项的具体方案或关键实现。"
  );
}

function parsePlan(
  text: string,
  limit: number,
  metrics: ModelMetrics,
  id: string,
) {
  metrics.jsonCompliant = false;
  try {
    const plan = planSchema.parse(
      JSON.parse(
        text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"),
      ),
    );
    if (plan.tasks.length > limit) throw Error();
    metrics.jsonCompliant = true;
    return plan;
  } catch {
    throw new ExecutionFailure("invalid_plan", id);
  }
}

// The full text lives in the split event. Avoid copying long code blocks into
// each sibling, condition, revision and descendant prompt.
function brief(text: string) {
  const summary =
    text.trim().match(/^摘要[：:]\s*([^\r\n]+)/)?.[1] ?? text.trim();
  return summary.length <= 500 ? summary : summary.slice(0, 500) + "…（节选）";
}

export async function executeSplit({
  step,
  task,
  upstream,
  context,
  limit,
  agent,
  history,
  signal,
  emit,
  onMetric,
}: {
  step: Step;
  task: string;
  upstream: Record<string, string>;
  context: AgentContext;
  limit: number;
  agent: Agent;
  history: readonly RunEvent[];
  signal: AbortSignal;
  emit: (event: RunEvent) => void;
  onMetric?: (metric: NodeMetric) => void;
}): Promise<RunEvent> {
  const identity = {
    id: step.id,
    ...(context.round > 1 ? { round: context.round } : {}),
  };
  const prior = history.filter(
    (e) =>
      e.type === "split" &&
      e.id === step.id &&
      (e.round ?? 1) === context.round,
  );
  async function call<T>(
    split: SplitContext,
    parse: (text: string, m: ModelMetrics) => T,
  ): Promise<T> {
    signal.throwIfAborted();
    const started = performance.now();
    const measured: ModelMetrics = {
      requests: 0,
      splitStage: split.phase,
      partNumber: split.phase === "part" ? split.index + 1 : undefined,
    };
    let outcome: NodeMetric["outcome"] = "error";
    try {
      const output = await agent(step, task, upstream, signal, measured, {
        ...context,
        split,
      });
      signal.throwIfAborted();
      if (typeof output !== "string" || !output.trim())
        throw new ExecutionFailure("empty_response", step.id);
      const value = parse(output, measured);
      outcome = "done";
      return value;
    } catch (error) {
      throw classifyFailure(error, signal, step.id);
    } finally {
      onMetric?.({
        ...measured,
        nodeId: step.id,
        round: identity.round,
        durationMs: performance.now() - started,
        outcome,
      });
    }
  }
  const savedPlan = prior.find((e) => e.split?.phase === "plan")?.split;
  let plan: Plan;
  if (savedPlan?.phase === "plan") plan = savedPlan.plan;
  else {
    plan = await call({ phase: "plan", limit }, (text, m) =>
      parsePlan(text, limit, m, step.id),
    );
    emit({ type: "split", ...identity, split: { phase: "plan", plan } });
  }
  const completed: string[] = [];
  for (const [index, item] of plan.tasks.entries()) {
    signal.throwIfAborted();
    const saved = prior.find(
      (e) => e.split?.phase === "part" && e.split.index === index,
    )?.split;
    let output: string;
    if (saved?.phase === "part") output = saved.output;
    else {
      output = await call(
        { phase: "part", tasks: plan.tasks, index, completed: [...completed] },
        (text) => text,
      );
      emit({
        type: "split",
        ...identity,
        split: { phase: "part", index, output },
      });
    }
    completed.push(index + 1 + ". " + item.title + " — " + brief(output));
  }
  signal.throwIfAborted();
  const done: RunEvent = {
    type: "done",
    ...identity,
    text:
      "分项交付摘要（完整实现见子任务，未验证部分需另行核对）\n" +
      completed.join("\n"),
  };
  emit(done);
  return done;
}
