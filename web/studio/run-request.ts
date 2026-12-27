import {
  pendingApproval,
  persistedProgress,
  reusable,
  usesModel,
  validateGraph,
  type Flow,
  type Run,
  type RunEvent,
  type Approval,
  type OutputOverride,
  type Subscription,
} from "../../shared/flow";
import type { Catalog } from "../../shared/models";
import type { Selection } from "../repository";
import { forkFlow, resumeFlow, runFlow, type StreamHooks } from "../api";

export type RunInputs = {
  selection: Selection;
  mode: string;
  catalog: Catalog;
};
export type RunRequest =
  | { project: Flow }
  | {
      prior: Run;
      decision?: Approval;
      forkAt?: number;
      outputOverride?: OutputOverride;
    };

export type Observation = {
  snapshot: Flow;
  reused: RunEvent[];
  resume: boolean;
  subscription?: Subscription;
  connect: (
    emit: (event: RunEvent) => void,
    hooks: StreamHooks,
  ) => Promise<void>;
};

// Checkpoint files must still match the originals before sending any review.
function prepareReview(
  { selection, mode, catalog }: RunInputs,
  target: Flow,
  prior?: Run,
  forkAt?: number,
) {
  const selected =
    forkAt && prior?.checkpoint?.index?.sourceHash && !prior.checkpoint.files
      ? selection.files
      : prior
        ? (prior.checkpoint?.files ?? []).map(({ path, digest }) => {
            const file = selection.files.find(
              (f) => f.path === path && f.digest === digest,
            );
            if (!file) throw Error("请先在配置中重新勾选原版本文件 " + path);
            return file;
          })
        : selection.files;
  const files = selected.map(({ path, text }) => ({ path, text }));
  if (!files.length && target.steps.some((s) => s.role === "static"))
    throw Error("静态检查需要先选择审查文件");
  const destinations = target.steps
    .filter((step) => usesModel(step, mode))
    .map((step) => {
      if (!step.modelId) return catalog.defaultModel ?? "环境模型";
      const profile = catalog.models.find((p) => p.id === step.modelId);
      if (!profile) {
        if (prior && reusable(target, step.id, prior.events))
          return "已完成节点（复用）";
        throw Error("「" + step.label + "」的模型已删除，请重新选择");
      }
      return (
        profile.name +
        " · " +
        profile.model +
        " · " +
        new URL(profile.baseUrl).host
      );
    });
  const review = files.length
    ? { files, allowModel: destinations.length > 0 }
    : undefined;
  if (
    review?.allowModel &&
    !confirm(
      "本次运行的普通审查角色会向模型发送以下文件全文。结构化节点和条件节点只接收任务、上下文和上游数据，可能包含代码片段。静态检查在本地运行。模型输出将保存到本地历史。请确认有权分享并已检查敏感信息。\n\n" +
        [...new Set(destinations)].join("\n") +
        "\n\n" +
        files.map((f) => f.path).join("\n"),
    )
  )
    return null;
  return review;
}

export function prepareRun(
  inputs: RunInputs,
  request: RunRequest,
): Observation | undefined {
  const priorOptions = "prior" in request ? request : undefined;
  const prior = priorOptions?.prior;
  const { decision, forkAt, outputOverride } = priorOptions ?? {};
  const target = "project" in request ? request.project : request.prior.flow;
  validateGraph(target);
  // Rejecting a pending approval requires neither files nor a model.
  const review =
    decision?.choice === "reject"
      ? undefined
      : prepareReview(inputs, target, prior, forkAt);
  if (review === null) return;
  if (prior && forkAt) {
    return {
      snapshot: target,
      reused: [],
      resume: false,
      connect: (emit, hooks) =>
        forkFlow(
          prior.id,
          prior.checkpoint!.index!.revision,
          forkAt,
          emit,
          review,
          hooks,
        ),
    };
  }
  return {
    snapshot: target,
    reused: prior?.events.filter(persistedProgress) ?? [],
    resume: !!prior,
    connect: (emit, hooks) =>
      prior
        ? resumeFlow(
            prior.id,
            prior.checkpoint!.attempt,
            emit,
            review,
            hooks,
            prior.checkpoint!.index?.revision,
            decision
              ? { ...decision, nodeId: pendingApproval(prior)!.id }
              : undefined,
            outputOverride,
          )
        : runFlow(target, emit, review, hooks),
  };
}
