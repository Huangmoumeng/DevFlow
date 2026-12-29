import { citationSchema, manifestSchema, reviewSchema } from "./repository.ts";
import { runMetricsSchema } from "./metrics.ts";
import { z } from "zod";
import { verificationSchema } from "./verification.ts";
import { contractSchema } from "./contract.ts";
import { tokenLimitSchema } from "./tokens.ts";
import {
  costBudgetSchema,
  executionSettingsSchema,
  splitEventSchema,
} from "./execution.ts";
import { toolCallSchema, toolReceiptSchema } from "./tools.ts";

export const nodeIdSchema = z.string().regex(/^n[a-z0-9-]{1,50}$/);
const id = nodeIdSchema;
export const decisionSchema = z
  .object({
    passed: z.boolean(),
    feedback: z.string().trim().min(1),
    targets: z.array(id).optional(),
    parts: z.array(z.number().int().positive()).optional(),
  })
  .strict()
  .refine((d) => !d.passed || (!d.targets?.length && !d.parts?.length));
export const artifactSchema = z
  .object({
    summary: z.string().trim().min(1),
    items: z.array(z.string().trim().min(1)).min(1),
  })
  .strict();
export type Decision = z.infer<typeof decisionSchema>;
export type Artifact = z.infer<typeof artifactSchema>;
export const branchSchema = z.enum(["pass", "fail"]);
// Budget for extra split outputs at a decision, not a limit on generated content.
export const defaultReviewChars = 48000;
const snippetLocation = z.object({
  nodeId: id,
  round: z.number().int().positive(),
  part: z.number().int().positive(),
  line: z.number().int().positive(),
});
const reviewCoverageSchema = z
  .object({
    audit: z.literal(true).optional(),
    syntax: z
      .object({
        checked: z.number().int().positive(),
        issues: z.array(
          snippetLocation.extend({
            kind: z.enum(["syntax", "jsx_tag", "unparsed"]),
          }),
        ),
        contractDrift: z
          .array(
            snippetLocation.extend({
              name: z.string(),
              kind: z.enum(["union", "container"]),
            }),
          )
          .optional(),
        contractDifferences: z
          .array(
            z.object({
              name: z.string(),
              kind: z.enum(["union", "container"]),
              left: snippetLocation,
              right: snippetLocation,
            }),
          )
          .optional(),
      })
      .optional(),
    parts: z.number().int().positive(),
    full: z.number().int().nonnegative(),
    excerpts: z.number().int().nonnegative(),
    chars: z.number().int().nonnegative(),
    withheld: z.number().int().nonnegative(),
  })
  .refine((c) => c.full + c.excerpts + c.withheld <= c.parts);
export type ReviewCoverage = z.infer<typeof reviewCoverageSchema>;
export const flowSchema = z.object({
  task: z.string().trim().min(1),
  context: z.string().optional(),
  execution: executionSettingsSchema.optional(),
  steps: z
    .array(
      z.object({
        id,
        role: z.enum([
          "plan",
          "web",
          "api",
          "review",
          "test",
          "docs",
          "custom",
          "static",
          "condition",
          "approval",
          "toolPlan",
          "tool",
        ]),
        script: z
          .string()
          .min(1)
          .max(8000)
          .refine((s) => !!s.trim())
          .optional(),
        maxRevisions: z.number().int().min(0).max(3).optional(),
        reviewChars: z.number().int().nonnegative().optional(),
        split: z.boolean().optional(),
        format: z.enum(["artifact", "contract", "files"]).optional(),
        includeAncestors: z.boolean().optional(),
        modelId: z.uuid().optional(),
        maxOutputTokens: tokenLimitSchema.optional(),
        label: z.string().trim().min(1),
        prompt: z.string().trim().min(1),
        position: z.object({ x: z.number(), y: z.number() }),
      }),
    )
    .min(1),
  links: z.array(
    z.object({ source: id, target: id, branch: branchSchema.optional() }),
  ),
});
export type Flow = z.infer<typeof flowSchema>;
export type Step = Flow["steps"][number];
export const staticStep: Step = {
  id: "n-static",
  role: "static",
  label: "静态检查",
  prompt: "在本地解析 JS/TS，输出带行号的候选问题。",
  position: { x: 0, y: 0 },
};

export function modelRole(step: Step) {
  return (
    step.role !== "static" &&
    step.role !== "approval" &&
    step.role !== "tool" &&
    !(step.role === "toolPlan" && step.script !== undefined)
  );
}
export function hasModelSteps(flow: Flow) {
  return flow.steps.some(modelRole);
}

export function executionMode(flow: Flow, defaultMode: "demo" | "model") {
  return flow.steps.some((s) => s.modelId) ? "model" : defaultMode;
}

export function usesModel(step: Step, defaultMode: string) {
  return modelRole(step) && (!!step.modelId || defaultMode === "model");
}
export function canSplit(step: Step) {
  return (
    !step.format &&
    ["web", "api", "custom", "plan", "test", "docs", "review"].includes(
      step.role,
    )
  );
}
export function splitRole(step: Step) {
  return (
    canSplit(step) &&
    (step.split ?? (step.role === "web" || step.role === "api"))
  );
}
export function defaultModeChanged(run: Run, current: string) {
  return (
    (run.defaultMode ?? run.mode) !== current &&
    run.flow.steps.some((s) => modelRole(s) && !s.modelId)
  );
}
const approvalFields = z.object({
  choice: z.enum(["approve", "reject"]),
  comment: z.string().trim(),
});
export type Approval = z.infer<typeof approvalFields> & {
  contract?: z.infer<typeof contractSchema>;
};
export const runEventSchema = z
  .object({
    type: z.enum([
      "start",
      "verified",
      "repair",
      "split",
      "done",
      "skip",
      "pause",
      "error",
      "finish",
    ]),
    split: splitEventSchema.optional(),
    repair: z.number().int().min(1).max(2).optional(),
    extracted: z.boolean().optional(),
    textFallback: z.boolean().optional(),
    approval: approvalFields
      .extend({
        at: z.number().int().nonnegative(),
        callHash: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      })
      .optional(),
    round: z.number().int().min(1).max(4).optional(),
    decision: decisionSchema.optional(),
    verification: verificationSchema.optional(),
    reviewCoverage: reviewCoverageSchema.optional(),
    artifact: artifactSchema.optional(),
    contract: contractSchema.optional(),
    call: toolCallSchema.optional(),
    receipt: toolReceiptSchema.optional(),
    branch: branchSchema.optional(),
    id: id.optional(),
    text: z.string().optional(),
    code: z.string().optional(),
    nodeId: id.optional(),
    citations: z.array(citationSchema).min(1).max(8).optional(),
  })
  .refine((event) => {
    if (event.split && event.type !== "split") return false;
    if (event.type === "verified")
      return !!event.id && !!event.verification && !event.decision;
    if (event.verification && (event.type !== "done" || !event.decision))
      return false;
    if (
      event.contract &&
      (event.type !== "done" ||
        event.artifact ||
        event.decision ||
        event.textFallback ||
        event.approval?.choice === "reject")
    )
      return false;
    if (
      event.reviewCoverage &&
      (event.type !== "done" ||
        (event.reviewCoverage.audit
          ? !!event.decision || !!event.branch
          : !event.decision))
    )
      return false;
    if (event.repair && event.type !== "repair") return false;
    if (
      event.textFallback &&
      (event.type !== "done" ||
        event.artifact ||
        event.decision ||
        event.call ||
        event.branch)
    )
      return false;
    if (event.citations && event.type !== "done") return false;
    if (event.approval && event.type !== "done") return false;
    if (event.type === "repair")
      return !!event.id && !!event.text && !!event.repair;
    if (event.type === "split") return !!event.id && !!event.split;
    if (event.type === "pause") return !!event.id;
    if (event.type === "start" || event.type === "skip") return !!event.id;
    if (event.type === "done") return !!event.id && !!event.text;
    if (event.type === "error") return !event.id && !!event.text;
    return !event.id;
  });
export type RunEvent = z.infer<typeof runEventSchema>;

// Final acknowledgements travel over SSE only. History stores execution events.
const terminalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("saved"), runId: z.uuid() }),
  z.object({ type: z.literal("paused"), runId: z.uuid() }),
  z.object({
    type: z.literal("failed"),
    runId: z.uuid(),
    stage: z.enum(["execution", "persistence"]),
    text: z.string().min(1),
  }),
]);
export type RunTerminal = z.infer<typeof terminalSchema>;
export const streamSchema = z.union([runEventSchema, terminalSchema]);
export type RunStreamEvent = z.infer<typeof streamSchema>;

export const attemptSchema = z.number().int().positive();
export const cancelSchema = z
  .object({ attempt: attemptSchema.optional() })
  .strict();
export const cancellingSchema = z.object({ cancelling: z.literal(true) });
export const subscriptionSchema = z.object({
  runId: z.uuid(),
  attempt: attemptSchema,
});
export type Subscription = z.infer<typeof subscriptionSchema>;
export const frameSchema = subscriptionSchema.extend({
  seq: z.number().int().positive(),
});

// The SSE id also travels in the JSON payload for fetch-based subscribers.
export function parseFrame(block: string) {
  const match = /^id: (\d+)\ndata: (.+)$/.exec(block);
  if (!match) throw Error("事件格式错误");
  const raw: unknown = JSON.parse(match[2]);
  const meta = frameSchema.parse(raw);
  if (String(meta.seq) !== match[1]) throw Error("事件序号不一致");
  return { ...meta, event: streamSchema.parse(raw) };
}

const mode = z.enum(["demo", "model"]);
export const validFlowSchema = flowSchema.refine((flow) => {
  try {
    validateGraph(flow);
    return true;
  } catch {
    return false;
  }
});
export const draftSchema = z.object({ flow: validFlowSchema, mode });
const outputOverrideSchema = z
  .object({
    nodeId: id,
    maxOutputTokens: tokenLimitSchema,
    disableThinking: z.boolean().optional(),
    conciseFrontend: z.boolean().optional(),
  })
  .strict();
export type OutputOverride = z.infer<typeof outputOverrideSchema>;
export const resumeSchema = z
  .object({
    outputOverride: outputOverrideSchema.optional(),
    attempt: attemptSchema.optional(),
    revision: z.number().int().nonnegative().optional(),
    review: reviewSchema.optional(),
  })
  .strict();
export const approvalSchema = approvalFields
  .extend({
    contract: contractSchema.optional(),
    nodeId: id,
    attempt: attemptSchema,
    revision: z.number().int().positive(),
    review: reviewSchema.optional(),
  })
  .strict()
  .refine((x) => x.choice !== "reject" || (!!x.comment && !x.contract));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const forkSchema = z
  .object({
    revision: z.number().int().positive(),
    seq: z.number().int().positive(),
    review: reviewSchema.optional(),
  })
  .strict();
const checkpointIndex = z.object({
  version: z.literal(2),
  revision: z.number().int().nonnegative(),
  snapshotHash: digest,
  sourceHash: digest.optional(),
  logHash: digest,
  entries: z.array(
    z.object({
      nodeId: id,
      round: z.number().int().positive(),
      attempt: attemptSchema,
      seq: z.number().int().positive(),
      inputHash: digest,
      outputHash: digest,
    }),
  ),
});
export type CheckpointIndex = z.infer<typeof checkpointIndex>;

export const progressSchema = z
  .object({
    id: z.uuid(),
    created: z.number().int().nonnegative(),
    ownerId: z.string().trim().min(1).max(128).optional(),
    flow: validFlowSchema,
    mode,
    defaultMode: mode.optional(),
    events: z.array(runEventSchema),
    metrics: runMetricsSchema.optional(),
    checkpoint: z
      .object({
        attempt: attemptSchema,
        files: manifestSchema.optional(),
        index: checkpointIndex.optional(),
        outputOverrides: z
          .array(outputOverrideSchema.extend({ attempt: attemptSchema }))
          .optional(),
        base: z
          .object({ runId: z.uuid(), seq: z.number().int().positive() })
          .optional(),
      })
      .optional(),
  })
  .refine((run) => {
    const ids = new Set(run.flow.steps.map((step) => step.id));
    return run.events.every(
      (e) => (!e.id || ids.has(e.id)) && (!e.nodeId || ids.has(e.nodeId)),
    );
  });
export const runSchema = progressSchema.refine((run) => {
  const last = run.events.at(-1)?.type;
  return (
    last === "finish" ||
    last === "error" ||
    (last === "pause" &&
      !!run.checkpoint?.index &&
      run.flow.steps.some(
        (s) => s.id === run.events.at(-1)?.id && s.role === "approval",
      ))
  );
});
export type Run = z.infer<typeof runSchema>;
export const snapshotSchema = z.object({ run: progressSchema.nullable() });
/** Each pause and each error closes one subscription attempt. */
export function attemptStart(events: RunEvent[], attempt: number) {
  if (attempt === 1) return 0;
  let current = 1;
  for (const [i, event] of events.entries()) {
    if (
      (event.type === "error" || event.type === "pause") &&
      ++current === attempt
    )
      return i + 1;
  }
  throw Error("执行次数与记录不一致");
}
export function canResume(run: Run) {
  return !!run.checkpoint && run.events.at(-1)?.type === "error";
}
export function failedModelStep(run: Run) {
  const error = run.events.at(-1);
  if (error?.type !== "error" || !error.nodeId) return;
  return run.flow.steps.find(
    (step) =>
      step.id === error.nodeId && usesModel(step, run.defaultMode ?? run.mode),
  );
}
export function resumedOutput(
  run: Run,
  nodeId: string,
  attempt = run.checkpoint?.attempt ?? 1,
) {
  return run.checkpoint?.outputOverrides?.findLast(
    (entry) => entry.nodeId === nodeId && entry.attempt <= attempt,
  );
}
export function pendingApproval(run: Run) {
  const last = run.events.at(-1);
  if (last?.type !== "pause" || !run.checkpoint?.index) return;
  return run.flow.steps.find((s) => s.id === last.id && s.role === "approval");
}
export function declined(events: RunEvent[]) {
  return events.some((e) => e.approval?.choice === "reject");
}
// A fork is a new execution and never inherits a person's authorization.
export function forkPrefix(run: Run, seq: number) {
  const version = run.checkpoint?.index?.entries.find((v) => v.seq === seq);
  if (!version) return;
  const end = seq - version.attempt;
  const prefix = run.events.slice(0, end + 1);
  if (prefix.at(-1)?.type !== "done" || prefix.some((e) => e.approval)) return;
  // Carry details only for complete nodes. A fork must not pick up partial siblings.
  const finished = new Set(
    prefix.filter(committed).map((e) => e.id + ":" + (e.round ?? 1)),
  );
  return prefix.filter(
    (e) =>
      committed(e) ||
      (e.type === "split" && finished.has(e.id + ":" + (e.round ?? 1))),
  );
}

// Keep the full log for audit, but hide stale starts from earlier attempts.
export function currentEvents(events: RunEvent[]) {
  const previous = events.findLastIndex(
    (e, i) =>
      (e.type === "error" || e.type === "pause") && i < events.length - 1,
  );
  return events.filter((e, i) => i > previous || persistedProgress(e));
}
// A durable subtask is reusable, but cannot satisfy an outgoing graph edge.
export function persistedProgress(e: RunEvent) {
  return committed(e) || e.type === "split";
}
export function committed(e: RunEvent) {
  return e.type === "done" || e.type === "skip";
}
// Earlier drafts of a pending feedback loop may still be called again.
export function reusable(flow: Flow, id: string, events: RunEvent[]) {
  if (!events.some((e) => e.id === id && committed(e))) return false;
  return !flow.steps.some(
    (gate) =>
      gate.maxRevisions &&
      (gate.id === id ||
        flow.links.some(
          (edge) => edge.source === id && edge.target === gate.id,
        )) &&
      !events.some((e) => e.id === gate.id && (e.branch || e.type === "skip")),
  );
}
export function rejected(events: RunEvent[]) {
  return events.some((e) => e.branch === "fail");
}
export const pageSize = 10;
export const historySchema = z.array(runSchema).max(pageSize);
export const cursorSchema = z.uuid();
export const errorSchema = z.object({ error: z.string().min(1) });
export const savedSchema = z.object({ saved: z.literal(true) });

export const example: Flow = {
  task: "为团队看板添加任务评论功能，支持回复、删除和权限校验。",
  steps: [
    {
      id: "n1",
      role: "plan",
      label: "需求分析",
      prompt:
        "根据当前工作流需求和共享约束，归纳用户目标、核心路径和可验证的验收条件。区分必做项、可延后项及待确认假设，合并重复项，不写实现代码。",
      position: { x: 180, y: 0 },
    },
    {
      id: "n2",
      role: "web",
      label: "前端开发",
      prompt:
        "只负责前端。依据当前需求、上游契约和反馈，按指定技术栈设计页面与交互，未指定时使用 React 和 TypeScript。先覆盖核心路径和异常状态，只展示关键组件及接口调用片段。相似页面复用同一模式，略去脚手架、重复样式和后端实现。列出尚未覆盖的要求。",
      position: { x: 0, y: 175 },
    },
    {
      id: "n3",
      role: "api",
      label: "后端开发",
      prompt:
        "只负责后端。依据当前需求和上游契约，按指定技术栈给出接口输入输出、错误处理和适用的权限及数据库约束。用一个关键请求示范服务端实现，其余接口用简表描述，略去脚手架和前端代码。列出尚未覆盖的要求。",
      position: { x: 360, y: 175 },
    },
    {
      id: "n4",
      role: "review",
      label: "交叉审查",
      prompt:
        "依据当前需求对照上游最新方案，优先核对接口、数据流和异常路径。按影响列出具体冲突、缺漏和验证办法，注明未通过的分支。无需重写代码或复述整份方案。",
      position: { x: 180, y: 350 },
    },
  ],
  links: [
    ["n1", "n2"],
    ["n1", "n3"],
    ["n2", "n4"],
    ["n3", "n4"],
  ].map(([source, target]) => ({ source, target })),
};

// Longest-path ranks, also usable by the editor on partially wired drafts.
export function graphLayers(flow: Flow) {
  const children = new Map(flow.steps.map((s) => [s.id, [] as string[]]));
  const pending = new Map(flow.steps.map((s) => [s.id, 0]));
  for (const { source, target } of flow.links) {
    if (!children.has(source) || !pending.has(target))
      throw Error("连线指向不存在的节点");
    children.get(source)!.push(target);
    pending.set(target, pending.get(target)! + 1);
  }
  const layers: string[][] = [];
  let ready = flow.steps
    .filter((s) => pending.get(s.id) === 0)
    .map((s) => s.id);
  let visited = 0;
  while (ready.length) {
    layers.push(ready);
    visited += ready.length;
    const next: string[] = [];
    for (const id of ready)
      for (const child of children.get(id)!) {
        const count = pending.get(child)! - 1;
        pending.set(child, count);
        if (!count) next.push(child);
      }
    ready = next;
  }
  if (visited !== flow.steps.length) throw Error("检测到循环连线，请移除回路");
  return layers;
}

export function validateGraph(flow: Flow) {
  const parts = flow.execution?.splitLimit;
  const handoff = flow.execution?.handoffChars;
  if (handoff !== undefined && (!Number.isSafeInteger(handoff) || handoff < 0))
    throw Error("子任务正文预算应为非负整数或留空");
  if (parts !== undefined && (!Number.isSafeInteger(parts) || parts < 2))
    throw Error("拆分数量上限必须是至少为 2 的整数");
  if (
    !costBudgetSchema.optional().safeParse(flow.execution?.costBudget).success
  )
    throw Error("请检查工作流费用上限和单价");
  if (!executionSettingsSchema.optional().safeParse(flow.execution).success)
    throw Error("请检查通用要求和超时设置，时长应为范围内的正整数或留空");
  const checks = flow.steps.filter((step) => step.role === "static");
  if (checks.some((step) => step.modelId)) throw Error("静态检查不使用模型");
  if (checks.length > 1) throw Error("最多添加一个静态检查节点");
  if (checks.length && flow.links.some((link) => link.target === checks[0].id))
    throw Error("静态检查只读取所选文件，不能连接上游节点");
  const ids = new Set(flow.steps.map((s) => s.id));
  if (ids.size !== flow.steps.length) throw Error("节点编号重复");
  const parents = new Map(flow.steps.map((s) => [s.id, [] as string[]]));
  const steps = new Map(flow.steps.map((s) => [s.id, s]));
  for (const { source, target, branch } of flow.links) {
    if (!ids.has(source) || !ids.has(target))
      throw Error("连线指向不存在的节点");
    const list = parents.get(target)!;
    if (list.includes(source)) throw Error("连线重复");
    if ((steps.get(source)?.role === "condition") !== !!branch)
      throw Error("只有条件节点的出口需要指定通过或未通过");
    list.push(source);
  }
  if (flow.steps.filter((s) => s.format === "contract").length > 1)
    throw Error("每个工作流只能有一份共享接口契约");
  const writers = flow.steps.filter((s) => s.format === "files");
  if (flow.execution?.verifyProject) {
    const gates = flow.steps.filter(
      (s) =>
        s.role === "condition" &&
        writers.every((w) => parents.get(s.id)?.includes(w.id)),
    );
    const approval = flow.steps.find(
      (s) =>
        s.role === "approval" &&
        writers.every((w) => parents.get(w.id)?.includes(s.id)),
    );
    if (
      writers.length !== 2 ||
      !approval ||
      gates.length !== 1 ||
      parents.get(gates[0].id)?.length !== 2 ||
      writers.some((w) => parents.get(w.id)?.length !== 1)
    )
      throw Error(
        "隔离验证需要前后端文件节点共用人工审批，并直接连接同一个联调验收节点",
      );
  }
  if (writers.length) {
    const root = flow.steps.find((s) => s.format === "contract");
    if (
      !root ||
      writers.length !== 2 ||
      !["web", "api"].every((role) => writers.some((w) => w.role === role))
    )
      throw Error("项目文件模式需要一个共享契约、一个前端和一个后端文件节点");
    for (const writer of writers) {
      const upstream = new Set(parents.get(writer.id));
      for (const id of upstream)
        for (const parent of parents.get(id) ?? []) upstream.add(parent);
      if (!upstream.has(root.id))
        throw Error("项目文件节点必须连接到共享契约下游");
    }
  }
  for (const step of flow.steps) {
    if (
      step.format === "contract" &&
      (step.role !== "plan" || parents.get(step.id)!.length)
    )
      throw Error("共享接口契约需要使用起点需求分析节点");
    if (step.split !== undefined && !canSplit(step))
      throw Error("仅普通文本角色能单独设置任务拆分");
    if (
      step.maxOutputTokens !== undefined &&
      (!modelRole(step) ||
        !tokenLimitSchema.safeParse(step.maxOutputTokens).success)
    )
      throw Error("只有模型节点可配置最大输出 Token，请填写正整数或留空");
    if (step.script !== undefined && step.role !== "toolPlan")
      throw Error("脚本仅可配置在工具请求节点");
    if (
      (step.role === "tool" || step.role === "toolPlan") &&
      (step.format ||
        step.includeAncestors ||
        (!modelRole(step) && step.modelId))
    )
      throw Error("工具参数或模型配置无效");
    if (step.role === "tool") {
      const before = parents.get(step.id)!;
      const request = parents.get(before[0]);
      if (
        before.length !== 1 ||
        steps.get(before[0])?.role !== "approval" ||
        request?.length !== 1 ||
        steps.get(request[0])?.role !== "toolPlan" ||
        flow.links.filter((l) => l.source === before[0]).length !== 1
      )
        throw Error(
          "执行工具需要依次连接「工具请求 → 人工审批 → 执行工具」，审批出口必须独占",
        );
    }
    if (
      step.role === "approval" &&
      (step.modelId || step.format || step.includeAncestors)
    )
      throw Error("人工审批只能由用户确认，不使用模型或输出格式");
    if (step.format && (step.role === "condition" || step.role === "static"))
      throw Error("条件与静态检查节点使用固定输出格式");
    if (
      step.reviewChars !== undefined &&
      ((step.role !== "condition" &&
        (step.role !== "review" || step.format || step.split)) ||
        !Number.isSafeInteger(step.reviewChars) ||
        step.reviewChars < 0)
    )
      throw Error(
        "只有条件节点和未拆分的普通审查节点可设置验收正文预算，请填写非负整数或留空",
      );
    if (step.role !== "condition") {
      if (step.maxRevisions !== undefined)
        throw Error("只有条件节点可配置修改次数");
      continue;
    }
    const incoming = parents.get(step.id)!;
    const limit = step.maxRevisions ?? 0;
    if (!Number.isInteger(limit) || limit < 0 || limit > 3)
      throw Error("退回修改次数必须是 0 至 3 的整数");
    if (!incoming.length) throw Error("请先连接条件节点的上游");
    const outlets = new Set(
      flow.links.filter((e) => e.source === step.id).map((e) => e.branch),
    );
    if (outlets.size !== 2) throw Error("请分别连接条件节点的通过和未通过出口");
    if (step.maxRevisions) {
      for (const source of incoming) {
        const parent = steps.get(source)!;
        if (
          parent.role === "static" ||
          parent.role === "condition" ||
          parent.role === "approval" ||
          parent.role === "tool" ||
          parent.role === "toolPlan" ||
          flow.links.some((e) => e.source === source && e.target !== step.id)
        )
          throw Error("启用反馈时，直接上游必须是只连接到此条件的普通角色节点");
      }
    }
  }
  graphLayers(flow);
  return parents;
}

// A new source → target closes a cycle exactly when target already reaches source.
export function connectionIssue(
  links: Flow["links"],
  candidate: Flow["links"][number],
) {
  return connectionValidator(links)(candidate);
}

// Reuse the adjacency index while the user drags a connector across handles.
export function connectionValidator(links: Flow["links"]) {
  const outgoing = new Map<string, Set<string>>();
  for (const { source, target } of links) {
    if (!outgoing.has(source)) outgoing.set(source, new Set());
    outgoing.get(source)!.add(target);
  }
  return ({ source, target }: Flow["links"][number]) => {
    if (source === target) return "不能将节点连接到自身";
    if (outgoing.get(source)?.has(target)) return "连线重复";
    const pending = [target];
    const seen = new Set<string>();
    while (pending.length) {
      const node = pending.pop()!;
      if (node === source) return "连线会形成循环，已取消";
      if (seen.has(node)) continue;
      seen.add(node);
      for (const next of outgoing.get(node) ?? []) pending.push(next);
    }
  };
}

export function nodeStatus(
  events: RunEvent[],
  nodeId: string,
  running: boolean,
) {
  const last = events.findLast((e) => e.id === nodeId);
  if (last?.type === "pause") return "paused";
  if (last?.approval?.choice === "reject") return "declined";
  if (last?.type === "done") return "done";
  if (last?.type === "skip") return "skipped";
  const stopped =
    events.at(-1)?.type === "error" || (!running && events.length > 0);
  if (
    last?.type === "start" ||
    last?.type === "verified" ||
    last?.type === "split" ||
    last?.type === "repair"
  )
    return stopped ? "interrupted" : "start";
  return stopped && events.at(-1)?.type !== "pause" ? "skipped" : "waiting";
}
