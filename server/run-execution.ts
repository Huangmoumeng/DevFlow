import {
  persistedProgress,
  resumedOutput,
  usesModel,
  type Run,
  type RunEvent,
  type RunTerminal,
} from "../shared/flow.ts";
import { acknowledgement, type RunStream } from "./streams.ts";
import type { Repository } from "./repository.ts";
import type { RunContext } from "./run-commands.ts";
import type { AttemptResult } from "./observability.ts";
import { classifyFailure, ExecutionFailure } from "./failures.ts";
import { summarizeMetrics, type NodeMetric } from "../shared/metrics.ts";
import { demoAgent, execute, modelAgent, type Agent } from "./engine.ts";
import { callTimeoutMs } from "../shared/execution.ts";
import { executionClock } from "./execution-clock.ts";
import { verifyProject } from "./verification.ts";
import { workflowBudget, type Reserve } from "./budget.ts";

function dispatchAgent(
  { store, env, mode, primaryOwnerId }: RunContext,
  run: Run,
  repository: Repository | undefined,
  reserve: Reserve | undefined,
  onRetry: () => void,
  inFlight: Map<string, () => NodeMetric>,
): Agent {
  const local = demoAgent(repository);
  const staticId = run.flow.steps.find((s) => s.role === "static")?.id;
  const agents = new Map<string, ReturnType<typeof modelAgent>>();
  return (step, task, upstream, signal, measured, context) => {
    if (!usesModel(step, mode))
      return local(step, task, upstream, signal, measured, context);
    const override = resumedOutput(run, step.id);
    // A retry can use different generation options than a sibling on the same model.
    const key = JSON.stringify([
      step.modelId,
      override?.disableThinking,
      override?.conciseFrontend,
    ]);
    let agent = agents.get(key);
    if (!agent) {
      const config = step.modelId
        ? store.models.resolveModel(
            step.modelId,
            env,
            run.ownerId ?? primaryOwnerId,
          )
        : env;
      if (!config) throw new ExecutionFailure("execution_failed", step.id);
      agent = modelAgent(config, repository, staticId, {
        ...run.flow.execution,
        ...override,
        ...(override ? { dynamicTokens: false } : {}),
        reserve,
        onRetry,
      });
      agents.set(key, agent);
    }
    if (measured) {
      const started = performance.now();
      inFlight.set(step.id, () => ({
        ...measured,
        nodeId: step.id,
        round:
          context && (context.round > 1 || step.role === "condition")
            ? context.round
            : undefined,
        durationMs: performance.now() - started,
        outcome: "error",
      }));
    }
    return agent(
      override ? { ...step, maxOutputTokens: override.maxOutputTokens } : step,
      task,
      upstream,
      signal,
      measured,
      context,
    );
  };
}

function failureEvent(
  run: Run,
  offset: number,
  metrics: NodeMetric[],
  failure: ExecutionFailure,
) {
  // A graph-wide cancellation may arrive before the node promise rejects.
  const pending = run.events
    .slice(offset)
    .filter(
      (e) =>
        e.type === "start" &&
        !run.events.some(
          (done) =>
            done.type === "done" && done.id === e.id && done.round === e.round,
        ),
    );
  const nodeId =
    failure.nodeId ?? (pending.length === 1 ? pending[0].id : undefined);
  let executionError = failure.message;
  if (failure.code === "truncated") {
    const metric = metrics.findLast(
      (n) => n.nodeId === nodeId && n.outcome === "error",
    );
    const label = run.flow.steps.find((s) => s.id === nodeId)?.label;
    if (metric?.maxOutputTokens) {
      const usage = metric.usage
        ? `已输出 ${metric.usage.output} Token${metric.reasoningTokens === undefined ? "" : "（其中推理 " + metric.reasoningTokens + "）"}`
        : "服务商未报告输出用量";
      executionError = `「${label}」触发输出长度上限，${usage}，本次请求上限 ${metric.maxOutputTokens} Token。可在历史中调整上限后续跑。`;
    }
  }
  console.error(
    JSON.stringify({
      level: failure.code === "cancelled" ? "info" : "error",
      event: "run.execution_failed",
      runId: run.id,
      nodeId: nodeId ?? null,
      activeNodeIds:
        !nodeId && pending.length ? pending.map((e) => e.id) : undefined,
      code: failure.code,
      mode: run.mode,
    }),
  );
  return {
    type: "error" as const,
    code: failure.code,
    nodeId,
    text: executionError,
  };
}

function saveResult(
  store: RunContext["store"],
  run: Run,
  executionError?: string,
): RunTerminal {
  try {
    store.saveRun(run);
    return acknowledgement(run);
  } catch (error) {
    const sqlite = error as NodeJS.ErrnoException & { errcode?: number };
    console.error(
      JSON.stringify({
        level: "error",
        event: "run.save_failed",
        runId: run.id,
        code: sqlite.code ?? "UNKNOWN",
        sqliteCode: sqlite.errcode,
      }),
    );
    return {
      type: "failed",
      runId: run.id,
      stage: "persistence",
      text: executionError
        ? executionError + "；运行记录也未能保存"
        : "执行已完成，但运行记录保存失败，请保留当前结果",
    };
  }
}

export async function executeRun(
  ctx: RunContext,
  stream: RunStream,
  controller: AbortController,
  repository?: Repository,
): Promise<AttemptResult> {
  const { store, env, mode, verificationAvailable } = ctx;
  const { run } = stream;
  const offset = run.events.length;
  const began = performance.now();
  const priorMs = run.metrics?.durationMs ?? 0;
  const metrics: NodeMetric[] = [...(run.metrics?.nodes ?? [])];
  // A graph error can close the run before a cancelled sibling's promise
  // settles. Snapshot only requests already dispatched; never infer usage.
  const inFlight = new Map<string, () => NodeMetric>();
  const rates = run.flow.execution?.costBudget;
  const measure = () =>
    summarizeMetrics(
      rates
        ? [
            ...metrics,
            ...Array.from(inFlight.values(), (snapshot) => snapshot()).filter(
              (m) => m.requests || m.priorTruncation,
            ),
          ]
        : metrics,
      priorMs + performance.now() - began,
    );
  let collecting = true;
  const callMs = callTimeoutMs(env.OPENAI_TIMEOUT_MS, run.flow.execution);
  const clock = executionClock(
    controller,
    callMs,
    run.flow.execution?.runMinutes,
  );
  function emit(event: RunEvent) {
    if (!collecting) return;
    run.events.push(event);
    if (
      event.type === "start" ||
      event.type === "verified" ||
      event.type === "repair" ||
      persistedProgress(event)
    ) {
      run.metrics = measure();
      try {
        // Commit each sibling independently before a done frame or downstream work.
        store.checkpoint(run);
        if (
          persistedProgress(event) ||
          event.type === "repair" ||
          event.type === "verified"
        )
          clock.progress();
      } catch {
        run.events.pop();
        throw new ExecutionFailure("checkpoint_failed", event.id);
      }
    }
    stream.publish(event);
  }
  let failureResult: ReturnType<typeof failureEvent> | undefined;
  try {
    const reserve =
      rates &&
      workflowBudget(rates, run.metrics?.budgetCny, () => {
        if (!collecting || controller.signal.aborted)
          throw new ExecutionFailure("cancelled");
        run.metrics = measure();
        store.checkpoint(run);
      });
    await execute(
      run.flow,
      dispatchAgent(ctx, run, repository, reserve, clock.progress, inFlight),
      emit,
      controller.signal,
      (metric) => {
        inFlight.delete(metric.nodeId);
        if (collecting) metrics.push(metric);
      },
      run.events.slice(0, offset),
      (step) => !repository && usesModel(step, mode),
      verificationAvailable ? verifyProject : undefined,
    );
  } catch (error) {
    const failure = clock.cause
      ? new ExecutionFailure(clock.cause)
      : classifyFailure(error, controller.signal);
    controller.abort();
    failureResult = failureEvent(run, offset, metrics, failure);
    emit(failureResult);
  } finally {
    collecting = false;
    clock.stop();
    for (const snapshot of inFlight.values()) {
      const metric = snapshot();
      if (metric.requests || metric.priorTruncation) metrics.push(metric);
    }
    inFlight.clear();
  }
  run.metrics = measure();
  if (run.events.at(-1)?.type === "finish" && run.checkpoint)
    delete run.checkpoint.files;

  const terminal = saveResult(store, run, failureResult?.text);
  stream.finish(terminal);
  if (terminal.type !== "failed") return terminal.type;
  return terminal.stage === "persistence"
    ? "persistence_failed"
    : (failureResult?.code ?? "execution_failed");
}
