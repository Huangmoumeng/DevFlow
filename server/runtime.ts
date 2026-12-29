import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import {
  validateGraph,
  splitRole,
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

import { generateStructured } from "./structured.ts";
import { evidenceIndex, type Evidence } from "./evidence.ts";
import { inspectSnippets } from "./snippets.ts";
import type { Contract } from "../shared/contract.ts";
import { projectContents } from "../shared/project-files.ts";
import {
  checkRole,
  checkSummary,
  type Verification,
} from "../shared/verification.ts";
import type { Verifier } from "./verification.ts";

export type AgentContext = {
  verification?: Verification;
  projectFiles?: boolean;
  auditOutlines?: string[];
  contract?: Contract;
  partCount?: number;
  snippetChecks?: ReturnType<typeof inspectSnippets>;
  evidence?: Evidence[];
  repair?: { issue: string; previous: string };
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

function repairFingerprint(event: RunEvent) {
  const decision = event.decision;
  if (!decision || decision.passed) return;
  const checks =
    event.verification?.checks
      .filter((check) => check.error)
      .map((check) => [check.stage, check.error])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) ?? [];
  return JSON.stringify({
    checks,
    targets: [...(decision.targets ?? [])].sort(),
    parts: [...(decision.parts ?? [])].sort((a, b) => a - b),
    feedback: checks.length ? undefined : decision.feedback.trim(),
  });
}
type Outputs = Record<string, RunEvent>;
const state = Annotation.Root({
  results: Annotation<Outputs>({
    reducer: (a, b) => ({ ...a, ...b }),
    default: () => ({}),
  }),
});

function toolOutput(step: Step, text: string, metrics: ModelMetrics) {
  if (step.role !== "toolPlan") return {};
  metrics.jsonCompliant = false;
  try {
    const call = toolCallSchema.parse(JSON.parse(text));
    metrics.jsonCompliant = true;
    return { call, text: JSON.stringify(call, null, 2) };
  } catch {
    throw new ExecutionFailure("invalid_tool", step.id);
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
  modelWork: (step: Step) => boolean = () => false,
  verify?: Verifier,
  revisionScope: "targeted" | "full" = "targeted",
) {
  const parents = validateGraph(flow);
  const evidence = evidenceIndex(history);
  // A length or cost stop should not discard an already paid, in-flight sibling.
  // Let that call checkpoint, but never start a new part or descendant.
  let draining: ExecutionFailure | undefined;
  const beforeCall = () => {
    if (draining) throw draining;
  };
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
    requested?: number[],
  ): Promise<RunEvent> {
    signal.throwIfAborted();
    beforeCall();
    const cached = cache.get(key(step.id, round));
    if (cached) return cached;
    const { skip, ids } = inputsFor(flow, step, results);
    if (skip) {
      const event = { type: "skip", id: step.id } as const;
      emit(event);
      return event;
    }
    const context: AgentContext = {
      ...(flow.steps.some((s) => s.format === "files")
        ? { projectFiles: true }
        : {}),
      round,
      shared: flow.context || undefined,
      feedback,
      previous: results[step.id]?.text,
    };
    if (step.role === "condition") {
      context.candidates = Object.fromEntries(
        ids.map((id) => [id, steps.get(id)!.label]),
      );
    }
    if (
      step.includeAncestors ||
      flow.steps.some((s) => s.format === "contract")
    ) {
      const visible = new Set(ids);
      for (const id of visible) {
        for (const parent of inputsFor(flow, steps.get(id)!, results).ids)
          visible.add(parent);
      }
      const contracts = [...visible]
        .map((id) => results[id])
        .filter((e) => e.contract);
      context.contract = (contracts.find((e) => e.approval) ?? contracts[0])
        ?.contract;
      if (step.includeAncestors)
        context.ancestors = Object.fromEntries(
          [...visible].map((id) => {
            const e = results[id];
            return [
              id,
              {
                label: steps.get(id)!.label,
                output:
                  e.contract && !e.approval
                    ? "见 context.contract"
                    : (e.artifact ?? e.decision ?? e.text!),
              },
            ];
          }),
        );
    }
    const review =
      (step.role === "condition" ||
        (step.role === "review" && step.reviewChars !== undefined)) &&
      modelWork(step)
        ? evidence.select(
            step,
            (step.role === "review" && context.ancestors
              ? Object.keys(context.ancestors)
              : ids
            ).map((id) => steps.get(id)!),
            results,
            [
              flow.task,
              flow.context,
              flow.execution?.instructions,
              step.prompt,
              feedback,
            ]
              .filter(Boolean)
              .join("\n"),
          )
        : undefined;
    if (review) {
      context.evidence = review.evidence;
      // When every implementation is present, ancillary pass-branch tests
      // and docs need only an index for a contract-focused cross review.
      if (
        step.role === "review" &&
        context.contract &&
        review.coverage.full === review.coverage.parts
      ) {
        const outlines = ids.filter(
          (id) =>
            ["test", "docs"].includes(steps.get(id)!.role) &&
            flow.links.some(
              (link) =>
                link.target === id &&
                link.branch === "pass" &&
                results[link.source]?.branch === "pass",
            ),
        );
        if (outlines.length) context.auditOutlines = outlines;
      }
      if (
        step.role === "condition" &&
        ids.length === 1 &&
        round <= (step.maxRevisions ?? 0)
      ) {
        const plan = evidence.planFor(ids[0], results[ids[0]].round ?? 1);
        if (
          plan &&
          plan.tasks.length > 1 &&
          plan.tasks.every((t) => t.dependsOn !== undefined) &&
          review.coverage.full === plan.tasks.length
        )
          context.partCount = plan.tasks.length;
      }
      const checks = inspectSnippets(review.evidence, context.contract);
      if (checks) {
        context.snippetChecks = checks;
        review.coverage.syntax = checks;
      }
    }
    const upstream = Object.fromEntries(
      ids.map((id) => [
        id,
        results[id].contract && !results[id].approval
          ? "见 context.contract"
          : results[id].text!,
      ]),
    );
    const identity = {
      id: step.id,
      ...(round > 1 || step.role === "condition" ? { round } : {}),
    };
    emit({ type: "start", ...identity });
    if (
      flow.execution?.verifyProject &&
      step.role === "condition" &&
      ids.length === 2 &&
      ids.every((id) => steps.get(id)?.format === "files")
    ) {
      if (
        !verify ||
        !context.contract ||
        results[parents.get(ids[0])![0]]?.approval?.choice !== "approve"
      )
        throw new ExecutionFailure("verification_unavailable", step.id);
      try {
        const files = projectContents(
          flow,
          Object.values(results),
          context.contract,
        );
        const verification = await verify(files, signal);
        signal.throwIfAborted();
        emit({ type: "verified", ...identity, verification });
        const failed = verification.checks.filter((c) => c.error);
        if (failed.length) {
          const targets = ids.filter((id) =>
            failed.some((c) => checkRole(c.stage) === steps.get(id)?.role),
          );
          const decision = {
            passed: false,
            feedback: checkSummary(verification),
            targets,
          };
          const event: RunEvent = {
            type: "done",
            ...identity,
            verification,
            decision,
            text: JSON.stringify(decision),
            branch: round > (step.maxRevisions ?? 0) ? "fail" : undefined,
          };
          emit(event);
          return event;
        }
        context.verification = verification;
      } catch (e) {
        throw classifyFailure(e, signal, step.id);
      }
    }
    const limit = flow.execution?.splitLimit;
    if (limit && splitRole(step) && modelWork(step))
      return executeSplit({
        beforeCall,
        requested,
        previousPlan: feedback
          ? evidence.planFor(step.id, results[step.id]?.round ?? 1)
          : undefined,
        previousParts: feedback
          ? evidence.partsFor(step.id, results[step.id]?.round ?? 1)
          : [],
        step,
        task: flow.task,
        upstream,
        context,
        limit,
        settings: flow.execution ?? {},
        agent,
        history,
        signal,
        emit: (event) => {
          emit(event);
          evidence.record(event);
        },
        onMetric,
      });
    if (step.format || step.role === "condition") {
      const output = await generateStructured({
        beforeCall,
        step,
        task: flow.task,
        upstream,
        context,
        agent,
        signal,
        emit,
        onMetric,
        settings: modelWork(step) ? (flow.execution ?? {}) : { repairLimit: 0 },
      });
      signal.throwIfAborted();
      const done = { type: "done" as const, ...identity };
      let event: RunEvent;
      if (output.kind === "decision") {
        const decision = output.decision;
        const branch = decision.passed
          ? "pass"
          : round > (step.maxRevisions ?? 0)
            ? "fail"
            : undefined;
        event = {
          ...done,
          decision,
          ...(context.verification
            ? { verification: context.verification }
            : {}),
          ...(review ? { reviewCoverage: review.coverage } : {}),
          branch,
          text: JSON.stringify(decision),
          extracted: output.extracted,
        };
      } else if (output.kind === "files") {
        event = {
          ...done,
          text: JSON.stringify(output.bundle),
          extracted: output.extracted,
        };
      } else if (output.kind === "contract") {
        event = {
          ...done,
          contract: output.contract,
          text: JSON.stringify(output.contract),
          extracted: output.extracted,
        };
      } else if (output.kind === "artifact") {
        event = {
          ...done,
          artifact: output.artifact,
          text: JSON.stringify(output.artifact),
          extracted: output.extracted,
        };
      } else if (output.kind === "text") {
        event = { ...done, textFallback: true, text: output.text };
      } else throw new ExecutionFailure("invalid_output", step.id);
      emit(event);
      return event;
    }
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
        ...(review
          ? { reviewCoverage: { ...review.coverage, audit: true as const } }
          : {}),
        ...toolOutput(step, result.text, measured),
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
    if (waiting || draining) return { results: {} };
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
    const repairFingerprints = new Set<string>();
    const initialFingerprint = repairFingerprint(decision);
    if (initialFingerprint) repairFingerprints.add(initialFingerprint);
    for (
      let i = 1;
      i <= (step.maxRevisions ?? 0) && decision.decision?.passed === false;
      i++
    ) {
      const { feedback, targets } = decision.decision;
      const active = inputsFor(flow, step, results).ids;
      // The full-rework benchmark keeps the original diagnosis but revisits both writers.
      const targeted = revisionScope === "targeted";
      for (const id of targeted && targets?.length ? targets : active) {
        const localErrors = decision.verification?.checks.filter(
          (c) => c.error && checkRole(c.stage) === steps.get(id)?.role,
        );
        changes[id] = await invoke(
          steps.get(id)!,
          { ...results, ...changes },
          i + 1,
          localErrors?.length && decision.verification
            ? checkSummary({ ...decision.verification, checks: localErrors })
            : feedback,
          targeted ? decision.decision.parts : undefined,
        );
      }
      decision = await invoke(
        step,
        { ...results, ...changes, [step.id]: decision },
        i + 1,
        feedback,
      );
      const fingerprint = repairFingerprint(decision);
      if (fingerprint && repairFingerprints.has(fingerprint))
        throw new ExecutionFailure("repair_loop", step.id);
      if (fingerprint) repairFingerprints.add(fingerprint);
    }
    return { results: { ...changes, [step.id]: decision } };
  }
  const graph = new StateGraph(state);
  const nodes = Object.fromEntries(
    flow.steps.map((step) => [
      step.id,
      async ({ results }: typeof state.State) => {
        try {
          return await runStep(step, results);
        } catch (error) {
          if (draining && error === draining) return { results: {} };
          if (
            error instanceof ExecutionFailure &&
            error.code === "budget_exceeded"
          ) {
            draining ??= error;
            return { results: {} };
          }
          if (
            error instanceof ExecutionFailure &&
            error.code === "truncated" &&
            flow.execution?.splitLimit &&
            error.nodeId &&
            steps.has(error.nodeId) &&
            (splitRole(steps.get(error.nodeId)!) ||
              steps.get(error.nodeId)!.role === "condition")
          ) {
            draining ??= error;
            return { results: {} };
          }
          throw error;
        }
      },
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
  if (draining) throw draining;
  emit(
    waiting
      ? { type: "pause", id: waiting.id, text: waiting.prompt }
      : { type: "finish" },
  );
}
