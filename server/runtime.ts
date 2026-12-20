import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import {
  validateGraph,
  splitRole,
  decisionSchema,
  artifactSchema,
  committed,
  type Flow,
  type Step,
  type RunEvent,
  type Artifact,
  type Decision,
} from "../shared/flow.ts";
import { classifyFailure, ExecutionFailure } from "./failures.ts";
import type { ModelMetrics, NodeMetric } from "../shared/metrics.ts";
import type { Agent } from "./engine.ts";
import { toolCallSchema } from "../shared/tools.ts";
import { invokeTool } from "./tools.ts";
import { executeSplit, type SplitContext } from "./split.ts";

export type AgentContext = {
  split?: SplitContext;
  shared?: string;
  ancestors?: Record<
    string,
    { label: string; output: string | Artifact | Decision }
  >;
  round: number;
  previous?: string;
  feedback?: string;
  candidates?: Record<string, string>;
};
type Outputs = Record<string, RunEvent>;
const state = Annotation.Root({
  results: Annotation<Outputs>({
    reducer: (a, b) => ({ ...a, ...b }),
    default: () => ({}),
  }),
});

// Validate the entire response before publishing or acting on a model decision.
function structured(
  step: Step,
  text: string,
  context: AgentContext,
  metrics: ModelMetrics,
) {
  if (step.role === "toolPlan") {
    metrics.jsonCompliant = false;
    try {
      const call = toolCallSchema.parse(JSON.parse(text));
      metrics.jsonCompliant = true;
      return { call, text: JSON.stringify(call, null, 2) };
    } catch {
      throw new ExecutionFailure("invalid_tool", step.id);
    }
  }
  if (step.role !== "condition" && !step.format) return {};
  metrics.jsonCompliant = false;
  try {
    const value: unknown = JSON.parse(
      text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"),
    );
    if (step.role !== "condition") {
      const artifact = artifactSchema.parse(value);
      metrics.jsonCompliant = true;
      return { artifact, text: JSON.stringify(artifact) };
    }
    const decision = decisionSchema.parse(value);
    const targets = decision.targets ?? [];
    if (
      new Set(targets).size !== targets.length ||
      targets.some((id) => !Object.hasOwn(context.candidates ?? {}, id))
    )
      throw Error();
    metrics.jsonCompliant = true;
    const branch = decision.passed
      ? ("pass" as const)
      : context.round > (step.maxRevisions ?? 0)
        ? ("fail" as const)
        : undefined;
    return { decision, branch, text: JSON.stringify(decision) };
  } catch {
    throw new ExecutionFailure("invalid_output", step.id);
  }
}

// A skipped task still reaches the LangGraph barrier. Only active paths
// contribute data to a join, including when two arms have different lengths.
function inputsFor(flow: Flow, step: Step, results: Outputs) {
  const incoming = flow.links.filter((e) => e.target === step.id);
  const active = incoming.filter((e) => {
    const result = results[e.source];
    return result?.type === "done" && (!e.branch || e.branch === result.branch);
  });
  const blocked =
    incoming.some((e) => e.branch) && !active.some((e) => e.branch);
  return {
    skip: blocked || (!!incoming.length && !active.length),
    ids: active.map((e) => e.source),
  };
}

export async function execute(
  flow: Flow,
  agent: Agent,
  emit: (event: RunEvent) => void,
  signal: AbortSignal,
  onMetric?: (metric: NodeMetric) => void,
  history: readonly RunEvent[] = [],
  canSplit: (step: Step) => boolean = () => false,
) {
  const parents = validateGraph(flow);
  let waiting: Step | undefined;
  const steps = new Map(flow.steps.map((s) => [s.id, s]));
  async function tool(step: Step, results: Outputs) {
    const gate = parents.get(step.id)![0];
    const proposal = parents.get(gate)![0];
    const approval = results[gate]?.approval;
    const call = results[proposal]?.call;
    if (approval?.choice !== "approve" || !call)
      throw new ExecutionFailure("tool_approval", step.id);
    const ids = inputsFor(flow, steps.get(proposal)!, results).ids;
    const upstream = Object.fromEntries(
      ids.map((id) => [id, results[id].text!]),
    );
    return invokeTool(
      call,
      { task: flow.task, context: flow.context ?? "", upstream },
      approval.callHash,
      signal,
    );
  }
  const key = (id: string, round = 1) => id + ":" + round;
  const cache = new Map(
    history.filter(committed).map((e) => [key(e.id!, e.round), e]),
  );
  async function invoke(
    step: Step,
    results: Outputs,
    round = 1,
    feedback?: string,
  ): Promise<RunEvent> {
    signal.throwIfAborted();
    const cached = cache.get(key(step.id, round));
    if (cached) return cached;
    const { skip, ids } = inputsFor(flow, step, results);
    if (skip) {
      const event = { type: "skip", id: step.id } as const;
      emit(event);
      return event;
    }
    const context: AgentContext = {
      round,
      shared: flow.context || undefined,
      feedback,
      previous: results[step.id]?.text,
    };
    if (step.role === "condition")
      context.candidates = Object.fromEntries(
        ids.map((id) => [id, steps.get(id)!.label]),
      );
    if (step.includeAncestors) {
      const visible = new Set(ids);
      for (const id of visible) {
        for (const parent of inputsFor(flow, steps.get(id)!, results).ids)
          visible.add(parent);
      }
      context.ancestors = Object.fromEntries(
        [...visible].map((id) => {
          const e = results[id];
          return [
            id,
            {
              label: steps.get(id)!.label,
              output: e.artifact ?? e.decision ?? e.text!,
            },
          ];
        }),
      );
    }
    const upstream = Object.fromEntries(
      ids.map((id) => [id, results[id].text!]),
    );
    const identity = {
      id: step.id,
      ...(round > 1 || step.role === "condition" ? { round } : {}),
    };
    emit({ type: "start", ...identity });
    const limit = flow.execution?.splitLimit;
    if (limit && splitRole(step) && canSplit(step))
      return executeSplit({
        step,
        task: flow.task,
        upstream,
        context,
        limit,
        agent,
        history,
        signal,
        emit,
        onMetric,
      });
    const began = performance.now();
    const measured: ModelMetrics = { requests: 0 };
    let event: RunEvent;
    try {
      const output =
        step.role === "tool"
          ? await tool(step, results)
          : step.role === "toolPlan" && step.script !== undefined
            ? JSON.stringify({ name: "run_javascript", code: step.script })
            : await agent(step, flow.task, upstream, signal, measured, context);
      signal.throwIfAborted();
      const result = typeof output === "string" ? { text: output } : output;
      event = {
        type: "done",
        ...identity,
        ...result,
        ...structured(step, result.text, context, measured),
      };
    } catch (error) {
      onMetric?.({
        ...measured,
        nodeId: step.id,
        round: identity.round,
        durationMs: performance.now() - began,
        outcome: "error",
      });
      throw classifyFailure(error, signal, step.id);
    }
    onMetric?.({
      ...measured,
      nodeId: step.id,
      round: identity.round,
      durationMs: performance.now() - began,
      outcome: "done",
    });
    emit(event);
    return event;
  }

  async function runStep(step: Step, results: Outputs) {
    // Drain already started siblings. No new task may cross an approval
    // barrier until its human decision has been durably committed.
    if (waiting) return { results: {} };
    if (
      step.role === "approval" &&
      !cache.has(key(step.id)) &&
      !inputsFor(flow, step, results).skip
    ) {
      waiting = step;
      return { results: {} };
    }
    // A review owns its revisable inputs exclusively. Publish their latest
    // versions to other graph tasks only once the bounded loop has settled.
    const changes: Outputs = {};
    let decision = await invoke(step, results);
    for (
      let i = 1;
      i <= (step.maxRevisions ?? 0) && decision.decision?.passed === false;
      i++
    ) {
      const { feedback, targets } = decision.decision;
      const active = inputsFor(flow, step, results).ids;
      for (const id of targets?.length ? targets : active) {
        changes[id] = await invoke(
          steps.get(id)!,
          { ...results, ...changes },
          i + 1,
          feedback,
        );
      }
      decision = await invoke(
        step,
        { ...results, ...changes, [step.id]: decision },
        i + 1,
        feedback,
      );
    }
    return { results: { ...changes, [step.id]: decision } };
  }
  const graph = new StateGraph(state);
  const nodes = Object.fromEntries(
    flow.steps.map((step) => [
      step.id,
      ({ results }: typeof state.State) => runStep(step, results),
    ]),
  );
  const builder = graph.addNode(nodes);
  for (const { id } of flow.steps) {
    const deps = parents.get(id)!;
    builder.addEdge(deps.length ? deps : START, id);
    if (!flow.links.some((e) => e.source === id)) builder.addEdge(id, END);
  }
  await builder
    .compile()
    // Each DAG node consumes at most one superstep. Feedback is bounded
    // inside runStep, independent of LangGraph's default recursion budget.
    .invoke(
      { results: {} },
      { signal, maxConcurrency: 4, recursionLimit: flow.steps.length + 2 },
    );
  signal.throwIfAborted();
  emit(
    waiting
      ? { type: "pause", id: waiting.id, text: waiting.prompt }
      : { type: "finish" },
  );
}
