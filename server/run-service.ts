import { usesModel, type Run } from "../shared/flow.ts";
import type { PatchRequest } from "../shared/patch.ts";
import { RunStream } from "./streams.ts";
import { proposePatch } from "./patch.ts";
import type { ownerMetrics, AttemptResult } from "./observability.ts";
import {
  RequestError,
  missingModel,
  type RunContext,
  type PreparedRun,
} from "./run-commands.ts";
import { executeRun } from "./run-execution.ts";

export type RunService = ReturnType<typeof createRunService>;

export function createRunService(ctx: RunContext) {
  const { store, env, primaryOwnerId } = ctx;
  let active: { stream: RunStream; controller: AbortController } | undefined;
  let unsaved: RunStream | undefined;
  let closing = false;
  let suggesting = false;
  function owns(run: Run, userId: string | undefined) {
    // Anonymous installations share the local store, otherwise legacy runs belong to the migration owner.
    return (
      primaryOwnerId === undefined || (run.ownerId ?? primaryOwnerId) === userId
    );
  }
  function current(userId: string | undefined) {
    return active && owns(active.stream.run, userId) ? active.stream.run : null;
  }
  function get(
    id: string,
    userId: string | undefined,
    missing = "运行记录不存在",
  ) {
    const run =
      active?.stream.run.id === id
        ? active.stream.run
        : unsaved?.run.id === id
          ? unsaved.run
          : store.loadRun(id);
    if (!run || !owns(run, userId)) throw new RequestError(404, missing);
    return run;
  }
  function events(id: string, userId: string | undefined, attempt?: number) {
    const run = get(id, userId);
    const latest = run.checkpoint?.attempt ?? 1;
    if (attempt && attempt > latest)
      throw new RequestError(404, "指定的执行次数不存在");
    return (
      [active?.stream, unsaved].find(
        (s) => s?.run === run && s.attempt === (attempt ?? latest),
      ) ?? new RunStream(run, attempt)
    );
  }
  function cancel(id: string, userId: string | undefined, attempt?: number) {
    get(id, userId);
    if (
      !active ||
      active.stream.run.id !== id ||
      (attempt !== undefined && attempt !== active.stream.attempt)
    )
      throw new RequestError(409, "本次执行已结束，请查看运行历史");
    active.controller.abort();
  }

  async function patch(run: Run, input: PatchRequest, signal: AbortSignal) {
    const step = run.flow.steps.find((s) => s.id === input.nodeId);
    if (!step) throw new RequestError(404, "未找到对应的审查节点");
    const outbound =
      input.kind === "suggest" && usesModel(step, run.defaultMode ?? run.mode);
    if (outbound && suggesting)
      throw new RequestError(409, "已有补丁建议在生成，请稍后再试");
    if (outbound) suggesting = true;
    try {
      const config =
        outbound && step.modelId
          ? store.models.resolveModel(
              step.modelId,
              env,
              run.ownerId ?? primaryOwnerId,
            )
          : env;
      if (!config) throw new RequestError(409, missingModel);
      return await proposePatch(run, input, config, signal);
    } finally {
      if (outbound) suggesting = false;
    }
  }

  // Admission, preparation and subscription are synchronous up to the first execution await.
  async function submit(
    metrics: ReturnType<typeof ownerMetrics>,
    prepare: () => PreparedRun,
    subscribe: (stream: RunStream) => void,
  ) {
    if (active) {
      metrics.busy();
      throw new RequestError(409, "已有工作流在运行");
    }
    const { run, repository, rejected } = prepare();
    const finish = metrics.begin(run);
    let result: AttemptResult = rejected
      ? "persistence_failed"
      : "checkpoint_failed";
    try {
      if (rejected) store.saveRun(run);
      else store.checkpoint(run);
      // Keep a failed save replayable until its replacement has actually committed.
      if (unsaved?.run.id === run.id) unsaved = undefined;
      const stream = new RunStream(run);
      if (rejected) {
        result = "rejected";
        subscribe(stream);
        return;
      }
      result = "execution_failed";
      const controller = new AbortController();
      active = { stream, controller };
      subscribe(stream);
      // Disconnecting removes a listener. Only explicit cancellation ends execution.
      result = await executeRun(ctx, stream, controller, repository);
      if (result === "persistence_failed") unsaved = stream;
    } finally {
      active = undefined;
      finish(result);
      if (closing) store.close();
    }
  }
  return {
    current,
    get,
    events,
    cancel,
    patch,
    submit,
    modelsLocked: () => !!active || suggesting,
    close() {
      closing = true;
      if (active) active.controller.abort();
      else store.close();
    },
  };
}
