import type { z } from "zod";
import {
  canResume,
  defaultModeChanged,
  executionMode,
  failedModelStep,
  forkPrefix,
  pendingApproval,
  reusable,
  usesModel,
  validateGraph,
  type Flow,
  type Run,
  type RunEvent,
  type resumeSchema,
  type approvalSchema,
  type forkSchema,
} from "../shared/flow.ts";
import { reviewSchema } from "../shared/repository.ts";
import { indexSources, type Repository } from "./repository.ts";
import { compatible, manifestHash } from "./checkpoints.ts";
import { callHash } from "./tools.ts";
import { supportsThinkingSwitch } from "../shared/tokens.ts";
import type { openStore } from "./store.ts";

export type RunContext = {
  store: ReturnType<typeof openStore>;
  env: NodeJS.ProcessEnv;
  mode: "model" | "demo";
  verificationAvailable: boolean;
  primaryOwnerId?: string;
};
type Resume = z.infer<typeof resumeSchema>;
type Approval = z.infer<typeof approvalSchema>;
export type PreparedRun = {
  run: Run;
  repository?: Repository;
  rejected?: boolean;
};

// Only intentional, client-safe validation messages may cross the HTTP boundary.
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export const missingModel = "节点引用的模型已删除，请重新选择模型后运行";

export function checkGraph(flow: Flow) {
  try {
    validateGraph(flow);
  } catch (e) {
    throw new RequestError(400, (e as Error).message);
  }
}

export function checkProfiles(
  { store }: RunContext,
  userId: string | undefined,
  flow: Flow,
  completed: RunEvent[] = [],
) {
  const available = new Set(store.models.all(userId).map((p) => p.id));
  if (
    flow.steps.some(
      (s) =>
        s.modelId &&
        !available.has(s.modelId) &&
        !reusable(flow, s.id, completed),
    )
  )
    throw new RequestError(409, missingModel);
}

export function prepareNew(
  ctx: RunContext,
  userId: string | undefined,
  flow: Flow,
  rawReview: unknown,
): PreparedRun {
  const { mode, verificationAvailable } = ctx;
  checkGraph(flow);
  if (flow.execution?.verifyProject && !verificationAvailable)
    throw new RequestError(409, "服务端尚未启用隔离验证，请先安装验证环境。");
  const parsed = reviewSchema.optional().safeParse(rawReview);
  if (!parsed.success)
    throw new RequestError(400, "请检查审查文件的路径、内容、大小及数量");
  const review = parsed.data;
  if (!review && flow.steps.some((s) => s.role === "static"))
    throw new RequestError(400, "静态检查需要先选择审查文件");
  checkProfiles(ctx, userId, flow);
  if (
    flow.steps.some((s) => usesModel(s, mode)) &&
    review &&
    !review.allowModel
  )
    throw new RequestError(403, "未确认向模型发送选中文件，请刷新后重新确认");
  const repository = review ? indexSources(review.files) : undefined;
  const run: Run = {
    id: crypto.randomUUID(),
    created: Date.now(),
    ownerId: userId ?? "local",
    flow,
    mode: executionMode(flow, mode),
    defaultMode: flow.steps.some((s) => s.modelId) ? mode : undefined,
    events: [],
    checkpoint: {
      attempt: 1,
      files: repository?.map(({ path, digest }) => ({ path, digest })),
    },
  };
  return { run, repository };
}

export function prepareFork(
  ctx: RunContext,
  userId: string | undefined,
  original: Run,
  input: z.infer<typeof forkSchema>,
): PreparedRun {
  const { mode } = ctx;
  const { revision, seq, review } = input;
  const index = original.checkpoint?.index;
  const events = forkPrefix(original, seq);
  if (!events || !index || index.revision !== revision || !compatible(original))
    throw new RequestError(
      409,
      "版本已更新或不可复用，请选择首次人工审批前的节点结果",
    );
  if (defaultModeChanged(original, mode))
    throw new RequestError(409, "请恢复原运行模式后再从该版本运行");
  checkProfiles(ctx, userId, original.flow, events);
  const repository = review && indexSources(review.files);
  const files = repository?.map(({ path, digest }) => ({ path, digest }));
  if (manifestHash(files) !== index.sourceHash)
    throw new RequestError(409, "请按原顺序选择相同版本的审查文件");
  if (
    review &&
    !review.allowModel &&
    original.flow.steps.some((s) => usesModel(s, mode))
  )
    throw new RequestError(403, "请重新确认向模型发送审查文件");
  const run: Run = {
    id: crypto.randomUUID(),
    created: Date.now(),
    ownerId: userId ?? "local",
    flow: original.flow,
    mode: original.mode,
    defaultMode: original.defaultMode,
    events,
    checkpoint: { attempt: 1, base: { runId: original.id, seq }, files },
  };
  return { run, repository };
}

function checkOverride(
  { store, env, primaryOwnerId }: RunContext,
  run: Run,
  override: NonNullable<Resume["outputOverride"]>,
  attempt?: number,
  revision?: number,
) {
  if (!attempt || (run.checkpoint?.index && revision === undefined))
    throw new RequestError(400, "调整上限时请提供当前执行次数和检查点版本");
  const failed = failedModelStep(run);
  if (failed?.id !== override.nodeId)
    throw new RequestError(409, "只能调整本次失败的模型节点");
  if (override.disableThinking) {
    const model = failed.modelId
      ? store.models
          .all(run.ownerId ?? primaryOwnerId)
          .find((p) => p.id === failed.modelId)?.model
      : env.OPENAI_MODEL;
    if (!supportsThinkingSwitch(model))
      throw new RequestError(400, "当前模型不支持 DeepSeek 思考模式开关");
  }
  if (
    override.conciseFrontend &&
    (failed.role !== "web" || failed.format || run.checkpoint?.files?.length)
  )
    throw new RequestError(400, "仅普通前端开发节点可以精简输出");
}

function appendDecision(run: Run, decision: Approval) {
  const { nodeId, choice, comment } = decision;
  if (
    decision.contract &&
    !run.flow.links.some(
      (l) =>
        l.target === nodeId &&
        run.events.some((e) => e.id === l.source && e.contract && !e.approval),
    )
  )
    throw new RequestError(400, "只能在共享接口契约的直接审批节点修订契约");
  const source = run.flow.links.find((l) => l.target === nodeId)?.source;
  const call = run.events.findLast(
    (e) => e.id === source && e.type === "done",
  )?.call;
  run.events.push({
    type: "done",
    id: nodeId,
    ...(decision.contract ? { contract: decision.contract } : {}),
    approval: {
      choice,
      comment,
      at: Date.now(),
      callHash: call ? callHash(call) : undefined,
    },
    text:
      (choice === "approve" ? "审批通过" : "审批拒绝") +
      (comment ? " · " + comment : ""),
  });
}

export function prepareResume(
  ctx: RunContext,
  userId: string | undefined,
  original: Run,
  input: Resume | Approval,
): PreparedRun {
  const { mode } = ctx;
  const { attempt, review, revision } = input;
  const decision = "choice" in input ? input : undefined;
  // A rejected command must not mutate the previous attempt's replay buffer.
  const run: Run = {
    ...original,
    events: [...original.events],
    checkpoint: original.checkpoint && { ...original.checkpoint },
  };
  const pending = pendingApproval(run);
  if (
    (decision ? pending?.id !== decision.nodeId : !canResume(run)) ||
    !run.checkpoint ||
    (revision !== undefined && revision !== run.checkpoint.index?.revision) ||
    (attempt !== undefined && attempt !== run.checkpoint.attempt)
  )
    throw new RequestError(409, "记录已更新或无法续跑，请刷新历史");
  if (!compatible(run))
    throw new RequestError(
      409,
      "检查点版本与运行快照不一致，已阻止复用，请重新运行",
    );
  const override = "outputOverride" in input ? input.outputOverride : undefined;
  if (override) checkOverride(ctx, run, override, attempt, revision);
  if (decision) appendDecision(run, decision);
  if (decision?.choice === "reject") {
    // A rejection needs neither source files nor a working model.
    run.checkpoint.attempt++;
    delete run.checkpoint.files;
    run.events.push({ type: "finish" });
    return { run, rejected: true };
  }
  if (defaultModeChanged(run, mode))
    throw new RequestError(409, "请恢复原运行模式后续跑");
  checkProfiles(ctx, userId, run.flow, run.events);
  const repository = review && indexSources(review.files);
  const files = run.checkpoint.files;
  if (
    files?.length !== repository?.length ||
    files?.some(
      ({ path, digest }, i) =>
        path !== repository?.[i].path || digest !== repository[i].digest,
    )
  )
    throw new RequestError(409, "请重新选择与原审查路径、内容和顺序一致的文件");
  if (
    run.flow.steps.some((s) => usesModel(s, mode)) &&
    review &&
    !review.allowModel
  )
    throw new RequestError(403, "请重新确认向模型发送审查文件");
  run.checkpoint.attempt++;
  if (override)
    run.checkpoint.outputOverrides = [
      ...(run.checkpoint.outputOverrides ?? []),
      { ...override, attempt: run.checkpoint.attempt },
    ];
  return { run, repository };
}
