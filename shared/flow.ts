import { z } from "zod";

const id = z.string().regex(/^n[a-z0-9-]{1,50}$/);
export const flowSchema = z.object({
  task: z.string().trim().min(1).max(4000),
  steps: z
    .array(
      z.object({
        id,
        role: z.enum(["plan", "web", "api", "review", "custom"]),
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
export type RunEvent = {
  type: "start" | "done" | "error" | "finish";
  id?: string;
  text?: string;
  code?: string;
  nodeId?: string;
};
// Final acknowledgements travel over SSE only. History stores execution events.
export type RunTerminal =
  | { type: "saved"; runId: string }
  | {
      type: "failed";
      runId: string;
      stage: "execution" | "persistence";
      text: string;
    };
export type RunStreamEvent = RunEvent | RunTerminal;

export type Run = {
  id: string;
  created: number;
  flow: Flow;
  mode: string;
  events: RunEvent[];
};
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
