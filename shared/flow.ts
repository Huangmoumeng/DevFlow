import { citationSchema, manifestSchema, reviewSchema } from "./repository.ts";
import { runMetricsSchema } from "./metrics.ts";
import { z } from "zod";

export const nodeIdSchema = z.string().regex(/^n[a-z0-9-]{1,50}$/);
const id = nodeIdSchema;
export const flowSchema = z.object({
  task: z.string().trim().min(1).max(4000),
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
        ]),
        modelId: z.uuid().optional(),
        label: z.string().trim().min(1).max(32),
        prompt: z.string().trim().min(1).max(3000),
        position: z.object({ x: z.number(), y: z.number() }),
      }),
    )
    .min(1)
    .max(12),
  links: z.array(z.object({ source: id, target: id })).max(66),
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

export function hasModelSteps(flow: Flow) {
  return flow.steps.some((step) => step.role !== "static");
}

export function executionMode(flow: Flow, defaultMode: "demo" | "model") {
  return flow.steps.some((s) => s.modelId) ? "model" : defaultMode;
}

export function usesModel(step: Step, defaultMode: string) {
  return step.role !== "static" && (!!step.modelId || defaultMode === "model");
}
export function defaultModeChanged(run: Run, current: string) {
  return (
    (run.defaultMode ?? run.mode) !== current &&
    run.flow.steps.some((s) => s.role !== "static" && !s.modelId)
  );
}
export const runEventSchema = z
  .object({
    type: z.enum(["start", "done", "error", "finish"]),
    id: id.optional(),
    text: z.string().optional(),
    code: z.string().optional(),
    nodeId: id.optional(),
    citations: z.array(citationSchema).min(1).max(8).optional(),
  })
  .refine((event) => {
    if (event.citations && event.type !== "done") return false;
    if (event.type === "start") return !!event.id;
    if (event.type === "done") return !!event.id && !!event.text;
    if (event.type === "error") return !event.id && !!event.text;
    return !event.id;
  });
export type RunEvent = z.infer<typeof runEventSchema>;

// Final acknowledgements travel over SSE only. History stores execution events.
const terminalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("saved"), runId: z.uuid() }),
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
export const resumeSchema = z
  .object({
    attempt: attemptSchema.optional(),
    review: reviewSchema.optional(),
  })
  .strict();

export const progressSchema = z
  .object({
    id: z.uuid(),
    created: z.number().int().nonnegative(),
    flow: validFlowSchema,
    mode,
    defaultMode: mode.optional(),
    events: z.array(runEventSchema),
    metrics: runMetricsSchema.optional(),
    checkpoint: z
      .object({
        attempt: attemptSchema,
        files: manifestSchema.optional(),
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
  return last === "finish" || last === "error";
});
export type Run = z.infer<typeof runSchema>;
export const snapshotSchema = z.object({ run: progressSchema.nullable() });
/** The next manual attempt begins after the preceding error. */
export function attemptStart(events: RunEvent[], attempt: number) {
  if (attempt === 1) return 0;
  let current = 1;
  for (const [i, event] of events.entries()) {
    if (event.type === "error" && ++current === attempt) return i + 1;
  }
  throw Error("执行次数与记录不一致");
}
export function canResume(run: Run) {
  return !!run.checkpoint && run.events.at(-1)?.type === "error";
}

// Keep the full log for audit, but hide stale starts from earlier attempts.
export function currentEvents(events: RunEvent[]) {
  const previous = events.findLastIndex(
    (e, i) => e.type === "error" && i < events.length - 1,
  );
  return events.filter((e, i) => i > previous || e.type === "done");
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
      prompt: "提炼需求，列出可验证的验收条件和边界情况。",
      position: { x: 180, y: 0 },
    },
    {
      id: "n2",
      role: "web",
      label: "前端开发",
      prompt: "基于上游需求，给出 React 组件设计和关键 TypeScript 代码。",
      position: { x: 0, y: 175 },
    },
    {
      id: "n3",
      role: "api",
      label: "后端开发",
      prompt: "设计接口、数据库约束和服务端实现，列出权限规则。",
      position: { x: 360, y: 175 },
    },
    {
      id: "n4",
      role: "review",
      label: "交叉审查",
      prompt: "交叉核对前后端方案，指出接口差异、风险和需要补充的测试。",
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

export function validateGraph(flow: Flow) {
  const checks = flow.steps.filter((step) => step.role === "static");
  if (checks.some((step) => step.modelId)) throw Error("静态检查不使用模型");
  if (checks.length > 1) throw Error("最多添加一个静态检查节点");
  if (checks.length && flow.links.some((link) => link.target === checks[0].id))
    throw Error("静态检查只读取所选文件，不能连接上游节点");
  const ids = new Set(flow.steps.map((s) => s.id));
  if (ids.size !== flow.steps.length) throw Error("节点编号重复");
  const parents = new Map(flow.steps.map((s) => [s.id, [] as string[]]));
  for (const { source, target } of flow.links) {
    if (!ids.has(source) || !ids.has(target))
      throw Error("连线指向不存在的节点");
    const list = parents.get(target)!;
    if (list.includes(source)) throw Error("连线重复");
    list.push(source);
  }
  const seen = new Set<string>();
  while (seen.size < ids.size) {
    const ready = flow.steps.filter(
      (s) => !seen.has(s.id) && parents.get(s.id)!.every((p) => seen.has(p)),
    );
    if (!ready.length) throw Error("检测到循环连线，请移除回路");
    ready.forEach((s) => seen.add(s.id));
  }
  return parents;
}

// A new source → target closes a cycle exactly when target already reaches source.
export function connectionIssue(
  links: Flow["links"],
  { source, target }: Flow["links"][number],
) {
  if (source === target) return "不能将节点连接到自身";
  if (links.some((link) => link.source === source && link.target === target))
    return "连线重复";
  const pending = [target];
  const seen = new Set<string>();
  while (pending.length) {
    const node = pending.pop()!;
    if (node === source) return "连线会形成循环，已取消";
    if (seen.has(node)) continue;
    seen.add(node);
    for (const link of links)
      if (link.source === node) pending.push(link.target);
  }
}

export function nodeStatus(
  events: RunEvent[],
  nodeId: string,
  running: boolean,
) {
  const last = events.findLast((e) => e.id === nodeId);
  if (last?.type === "done") return "done";
  const stopped =
    events.at(-1)?.type === "error" || (!running && events.length > 0);
  if (last?.type === "start") return stopped ? "interrupted" : "start";
  return stopped ? "skipped" : "waiting";
}
